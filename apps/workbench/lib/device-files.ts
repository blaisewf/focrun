import type { ConfigCommand, DeviceFileEntry, DeviceFileRequest, WorkspaceWorker } from "@/lib/workspace";

export type DeviceRead = (command: ConfigCommand) => Promise<Uint8Array>;

async function* readReplies(worker: WorkspaceWorker, read: DeviceRead, request: DeviceFileRequest, signal: AbortSignal) {
  const id = await worker.call("startDeviceFiles", request);
  try {
    for (;;) {
      signal.throwIfAborted();
      const command = await worker.call("nextDeviceFiles", { id });
      if (!command) break;
      signal.throwIfAborted();
      const reply = await read(command);
      signal.throwIfAborted();
      yield await worker.call("pushDeviceFiles", { id, reply });
    }
  } finally {
    await worker.call("closeDeviceFiles", { id }).catch(() => undefined);
  }
}

export async function listDeviceFiles(worker: WorkspaceWorker, read: DeviceRead, path: string, signal: AbortSignal) {
  const entries: DeviceFileEntry[] = [];
  for await (const response of readReplies(worker, read, { type: "directory", path }, signal)) {
    if (!Array.isArray(response)) throw new Error("The controller did not return directory entries");
    for (const entry of response) entries.push(entry);
  }
  signal.throwIfAborted();
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || byName.compare(a.name, b.name));
}

export async function downloadDeviceFile(
  worker: WorkspaceWorker, read: DeviceRead, path: string, size: number, signal: AbortSignal,
  onProgress: (completed: number) => void,
) {
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  let completed = 0;
  for await (const response of readReplies(worker, read, { type: "download", path, size }, signal)) {
    if (Array.isArray(response)) throw new Error("The controller did not return file bytes");
    // The Rust receiver has verified the size and chunk offset before allocating.
    bytes ??= new Uint8Array(size);
    bytes.set(response, completed);
    completed += response.byteLength;
    onProgress(completed);
  }
  signal.throwIfAborted();
  if (!bytes || completed !== size) throw new Error("The download ended before the complete file arrived");
  return bytes;
}
