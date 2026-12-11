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
  let total = 0;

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
    format: "controller-studio-configuration-backup", version: 1,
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
