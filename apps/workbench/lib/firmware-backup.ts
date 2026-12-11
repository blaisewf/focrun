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
const archiveFormat = "controller-studio-configuration-backup";

function equal(left: ArrayLike<number>, right: ArrayLike<number>) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

export async function captureFirmwareBackup(worker: WorkspaceWorker, read: DeviceRead, signal: AbortSignal,
  source: string, canId: number | null, expected: Identity | null): Promise<FirmwareBackup> {
  async function query(command: ConfigCommand) {
    signal.throwIfAborted();
    const reply = await read(command);
    signal.throwIfAborted();
    return reply;
  }

  const identityReply = await query("firmware_version");
  const identity = await worker.call("identify", { payload: identityReply });
  if (expected && (identity.hardware_name !== expected.hardware_name || identity.hardware_type !== expected.hardware_type
    || identityVersion(identity) !== identityVersion(expected) || !equal(identity.uuid ?? [], expected.uuid ?? []))) {
    throw new Error("The controller identity changed. Reconnect before creating a backup.");
  }
  if (identity.hardware_type !== null && identity.hardware_type !== 0) {
    throw new Error("Firmware preflight backups require a motor controller.");
  }
  const version = identityVersion(identity);
  const captured: { configuration: Snapshot; command: ConfigCommand }[] = [];
  let total = identityReply.byteLength;

  async function snapshot(command: ConfigCommand, kind: ConfigKind, path?: string, schema?: Uint8Array, customIndex?: number) {
    const reply = await query(command);
    const { xml, signature } = await worker.call("decodeBackupConfig", { kind, path, bytes: schema, reply, customIndex });
    total += reply.byteLength + (schema?.byteLength ?? 0) + xml.length * 2;
    if (total > capacity) throw new Error("Controller configurations exceed the 8 MiB backup limit.");
    captured.push({ configuration: { kind, xml, signature, reply, schema, customIndex }, command });
  }

  await snapshot("motor_config", "motor", schemaAsset(version, "motor"));
  await snapshot("application_config", "application", schemaAsset(version, "application"));
  for (let index = 0; index < (identity.custom_configs ?? 0); index += 1) {
    const schema = await readCustomSchema(worker, query, index, signal);
    await snapshot({ custom_config: { index, defaults: false } }, "custom", undefined, schema, index);
  }
  for (const { configuration, command } of captured) {
    if (!equal(configuration.reply, await query(command))) {
      throw new Error("Controller settings changed during backup. Try again after the settings stop changing.");
    }
  }
  if (!equal(identityReply, await query("firmware_version"))) {
    throw new Error("The controller identity changed during backup. Reconnect before retrying.");
  }
  return { created: Date.now(), source, canId, identity, identityReply, configurations: captured.map(({ configuration }) => configuration) };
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
  if (identity.hardware_type !== null && identity.hardware_type !== 0) {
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
