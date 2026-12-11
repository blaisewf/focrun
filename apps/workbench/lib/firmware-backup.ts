import type { DeviceRead } from "@/lib/device-files";
import { readCustomSchema } from "@/lib/read-custom-schema";
import { identityVersion, schemaAsset, type ConfigCommand, type ConfigKind, type Identity, type WorkspaceWorker } from "@/lib/workspace";

type Snapshot = {
  kind: ConfigKind;
  customIndex?: number;
  signature: number;
  xml: string;
  schema?: Uint8Array;
  reply: Uint8Array;
};

export type FirmwareBackup = {
  created: number;
  source: string;
  canId: number | null;
  identity: Identity;
  identityReply: Uint8Array;
  configurations: Snapshot[];
};

const capacity = 8 * 1024 * 1024;
const fleetCapacity = 8 * capacity;
const archiveFormat = "controller-studio-configuration-backup";

function equal(left: ArrayLike<number>, right: ArrayLike<number>) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

function cancellableRead(read: DeviceRead, signal: AbortSignal): DeviceRead {
  return async command => {
    signal.throwIfAborted();
    const reply = await read(command);
    signal.throwIfAborted();
    return reply;
  };
}

type BackupTarget = Pick<FirmwareBackup, "source" | "canId" | "identity" | "identityReply">;

async function identifyTarget(worker: WorkspaceWorker, query: DeviceRead, source: string, canId: number | null,
  expected: Identity | null): Promise<BackupTarget> {
  const identityReply = await query("firmware_version");
  const identity = await worker.call("identify", { payload: identityReply });
  if (expected && (identity.hardware_name !== expected.hardware_name || identity.hardware_type !== expected.hardware_type
    || identityVersion(identity) !== identityVersion(expected) || !equal(identity.uuid ?? [], expected.uuid ?? []))) {
    throw new Error("The controller identity changed. Reconnect before creating a backup.");
  }
  return { source, canId, identity, identityReply };
}

function isMotorController(identity: Identity) {
  return identity.hardware_type === null || identity.hardware_type === 0;
}

function snapshotCommand(kind: ConfigKind, customIndex: number | undefined): ConfigCommand {
  if (kind === "motor") return "motor_config";
  if (kind === "application") return "application_config";
  if (customIndex === undefined) throw new Error("A custom configuration requires a slot number.");
  return { custom_config: { index: customIndex, defaults: false } };
}

async function collectFirmwareBackup(worker: WorkspaceWorker, query: DeviceRead, signal: AbortSignal, target: BackupTarget) {
  const version = identityVersion(target.identity);
  const configurations: Snapshot[] = [];
  let total = target.identityReply.byteLength;

  async function snapshot(kind: ConfigKind, schema?: Uint8Array, customIndex?: number) {
    const reply = await query(snapshotCommand(kind, customIndex));
    const path = kind === "custom" ? undefined : schemaAsset(version, kind);
    const { xml, signature } = await worker.call("decodeBackupConfig", { kind, path, bytes: schema, reply, customIndex });
    total += reply.byteLength + (schema?.byteLength ?? 0) + xml.length * 2;
    if (total > capacity) throw new Error("Controller configurations exceed the 8 MiB backup limit.");
    configurations.push({ kind, xml, signature, reply, schema, customIndex });
  }

  await snapshot("motor");
  await snapshot("application");
  for (let index = 0; index < (target.identity.custom_configs ?? 0); index += 1) {
    const schema = await readCustomSchema(worker, query, index, signal);
    await snapshot("custom", schema, index);
  }
  return { backup: { ...target, created: Date.now(), configurations }, bytes: total };
}

async function verifyFirmwareBackup(backup: FirmwareBackup, query: DeviceRead) {
  for (const { kind, reply, customIndex } of backup.configurations) {
    if (!equal(reply, await query(snapshotCommand(kind, customIndex)))) {
      throw new Error("Controller settings changed during backup. Try again after the settings stop changing.");
    }
  }
  if (!equal(backup.identityReply, await query("firmware_version"))) {
    throw new Error("The controller identity changed during backup. Reconnect before retrying.");
  }
}

export async function captureFirmwareBackup(worker: WorkspaceWorker, read: DeviceRead, signal: AbortSignal,
  source: string, canId: number | null, expected: Identity | null): Promise<FirmwareBackup> {
  const query = cancellableRead(read, signal);
  const target = await identifyTarget(worker, query, source, canId, expected);
  if (!isMotorController(target.identity)) throw new Error("Firmware preflight backups require a motor controller.");
  const { backup } = await collectFirmwareBackup(worker, query, signal, target);
  await verifyFirmwareBackup(backup, query);
  return backup;
}

export async function captureCanBackups(worker: WorkspaceWorker,
  readAt: (command: ConfigCommand, canId: number | null) => Promise<Uint8Array>, signal: AbortSignal,
  source: string, activeNode: number | null, activeIdentity: Identity | null) {
  const reader = (canId: number | null) => cancellableRead(command => readAt(command, canId), signal);
  const scan = async () => worker.call("canScan", { payload: await reader(null)("can_scan") });
  const nodes = await scan();
  if (activeNode !== null && !nodes.includes(activeNode)) throw new Error(`Selected CAN node ${activeNode} did not respond to the scan.`);
  const backups: FirmwareBackup[] = [];
  const uuids = new Set<string>();
  let skipped = 0;
  let total = 0;
  for (const canId of [null, ...nodes]) {
    const query = reader(canId);
    const route = canId === null ? "Direct controller" : `CAN node ${canId}`;
    try {
      const target = await identifyTarget(worker, query, source, canId, canId === activeNode ? activeIdentity : null);
      if (!isMotorController(target.identity)) {
        skipped += 1;
        continue;
      }
      const uuid = target.identity.uuid?.join(",");
      if (uuid && uuids.has(uuid)) throw new Error("Two routes reported the same controller UUID.");
      if (uuid) uuids.add(uuid);
      const { backup, bytes } = await collectFirmwareBackup(worker, query, signal,
        { ...target, source: `${source} · ${target.identity.hardware_name} · ${route}` });
      total += bytes;
      if (total > fleetCapacity) throw new Error("The CAN backup exceeds 64 MiB. Back up individual controllers instead.");
      backups.push(backup);
    } catch (reason) {
      signal.throwIfAborted();
      throw new Error(`${route} · ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }
  if (!backups.length) throw new Error("No motor controllers were found on the CAN connection.");
  for (const backup of backups) {
    try { await verifyFirmwareBackup(backup, reader(backup.canId)); }
    catch (reason) {
      signal.throwIfAborted();
      throw new Error(`${backup.source} · ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }
  if (!equal(nodes, await scan())) throw new Error("The CAN node list changed during backup. Scan again after the bus is stable.");
  return { backups, skipped };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid controller backup record.");
  return value as Record<string, unknown>;
}

function decodeBase64(value: unknown, label: string) {
  if (typeof value !== "string" || !value || value.length > Math.ceil(capacity / 3) * 4) {
    throw new Error(`Invalid ${label} in the controller backup.`);
  }
  try { return Uint8Array.from(atob(value), character => character.charCodeAt(0)); }
  catch { throw new Error(`Invalid ${label} in the controller backup.`); }
}

export async function readFirmwareBackup(worker: WorkspaceWorker, file: File, signal: AbortSignal): Promise<FirmwareBackup> {
  // JSON escaping can expand strings beyond the in-memory snapshot limit.
  if (file.size > capacity * 3 + 1024 * 1024) throw new Error("Controller backup file exceeds 25 MiB.");
  signal.throwIfAborted();
  const contents = await file.text();
  signal.throwIfAborted();
  let parsed: unknown;
  try { parsed = JSON.parse(contents); }
  catch { throw new Error("Controller backup file contains invalid JSON."); }
  const archive = record(parsed);
  if (archive.format !== archiveFormat || archive.version !== 1) throw new Error("Unsupported controller backup format.");

  const created = typeof archive.captured_at === "string" ? Date.parse(archive.captured_at) : NaN;
  const source = archive.source;
  const canId = archive.can_id;
  if (!Number.isFinite(created) || typeof source !== "string" || !source || source.length > 4096
    || (canId !== null && (typeof canId !== "number" || !Number.isInteger(canId) || canId < 0 || canId >= 255))) {
    throw new Error("Controller backup has invalid capture details.");
  }
  const identityReply = decodeBase64(archive.identity_reply_base64, "identity reply");
  const identity = await worker.call("identify", { payload: identityReply });
  const details = record(archive.identity);
  const uuidMatches = identity.uuid === null ? details.uuid === null : Array.isArray(details.uuid) && equal(identity.uuid, details.uuid);
  if (!uuidMatches || details.major !== identity.major || details.minor !== identity.minor
    || details.hardware_name !== identity.hardware_name || details.hardware_type !== identity.hardware_type
    || details.custom_configs !== identity.custom_configs) {
    throw new Error("Controller identity metadata does not match the saved reply.");
  }
  if (!isMotorController(identity)) {
    throw new Error("Configuration archives require a motor controller.");
  }
  const entries = archive.configurations;
  if (!Array.isArray(entries) || entries.length !== 2 + (identity.custom_configs ?? 0)) {
    throw new Error("Controller backup is missing configurations or contains unexpected slots.");
  }

  const configurations: Snapshot[] = [];
  let total = identityReply.byteLength;
  for (const [index, raw] of entries.entries()) {
    signal.throwIfAborted();
    const entry = record(raw);
    const kind = index === 0 ? "motor" : index === 1 ? "application" : "custom";
    const customIndex = kind === "custom" ? index - 2 : undefined;
    if (entry.kind !== kind || entry.slot !== customIndex || typeof entry.xml !== "string"
      || (kind !== "custom" && entry.schema_qz_base64 !== undefined)) {
      throw new Error("Controller backup contains an invalid configuration entry.");
    }
    const schema = kind === "custom" ? decodeBase64(entry.schema_qz_base64, "custom schema") : undefined;
    const reply = decodeBase64(entry.wire_reply_base64, "configuration reply");
    total += reply.byteLength + (schema?.byteLength ?? 0) + entry.xml.length * 2;
    if (total > capacity) throw new Error("Controller configurations exceed the 8 MiB backup limit.");
    const path = kind === "custom" ? undefined : schemaAsset(identityVersion(identity), kind);
    const { xml, signature } = await worker.call("decodeBackupConfig", { kind, path, bytes: schema, reply, customIndex });
    if (xml !== entry.xml || signature !== entry.signature) {
      const label = customIndex === undefined ? kind : `custom slot ${customIndex + 1}`;
      throw new Error(`Saved ${label} XML or schema signature does not match the original configuration reply.`);
    }
    configurations.push({ kind, xml, signature, reply, schema, customIndex });
  }
  signal.throwIfAborted();
  return { created, source, canId, identity, identityReply, configurations };
}

function base64(bytes: Uint8Array) {
  const chunks: string[] = [];
  // Use blocks smaller than the JavaScript argument limit and aligned to three bytes.
  for (let start = 0; start < bytes.length; start += 24_576) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(start, start + 24_576))));
  }
  return chunks.join("");
}

function firmwareBackupJson(backup: FirmwareBackup) {
  return JSON.stringify({
    format: archiveFormat, version: 1,
    captured_at: new Date(backup.created).toISOString(), source: backup.source, can_id: backup.canId,
    identity: backup.identity, identity_reply_base64: base64(backup.identityReply),
    configurations: backup.configurations.map(({ kind, customIndex, signature, xml, reply, schema }) => ({
      kind, slot: customIndex, signature, xml, wire_reply_base64: base64(reply),
      schema_qz_base64: schema && base64(schema),
    })),
  }, null, 2);
}

export function downloadFirmwareBackup(backup: FirmwareBackup) {
  const name = backup.identity.hardware_name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const url = URL.createObjectURL(new Blob([firmwareBackupJson(backup)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${name}-${identityVersion(backup.identity)}.controller-backup.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
