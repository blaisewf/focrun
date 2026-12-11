import type { ConfigCommand, DeviceCodeRequest, DeviceFileEntry, DeviceFileRequest, SimulatedFileMutation, WorkspaceWorker } from "@/lib/workspace";

export type DeviceRead = (command: ConfigCommand) => Promise<Uint8Array>;
export type SimulatedDeviceWrite = (mutation: SimulatedFileMutation) => Promise<void>;

export const SIMULATED_UPLOAD_LIMIT = 16 * 1024 * 1024;
const SD_WRITE_CHUNK = 384;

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

export async function downloadCode(worker: WorkspaceWorker, read: DeviceRead, request: DeviceCodeRequest, signal: AbortSignal,
  onProgress: (completed: number) => void) {
  const chunks: BlobPart[] = [];
  let completed = 0;
  for await (const response of readReplies(worker, read, request, signal)) {
    if (Array.isArray(response)) throw new Error("The controller did not return stored code bytes");
    if (response.byteLength === 0) continue;
    chunks.push(new Uint8Array(response));
    completed += response.byteLength;
    onProgress(completed);
  }
  signal.throwIfAborted();
  return new Blob(chunks, { type: "application/octet-stream" });
}

export async function uploadSimulatedFile(
  worker: WorkspaceWorker, read: DeviceRead, write: SimulatedDeviceWrite, path: string, file: File,
  signal: AbortSignal, onProgress: (completed: number) => void,
) {
  if (file.size > SIMULATED_UPLOAD_LIMIT) throw new Error("Virtual SD uploads are limited to 16 MiB");
  const input = new Uint8Array(await file.arrayBuffer());
  let offset = 0;
  do {
    signal.throwIfAborted();
    const data = input.slice(offset, offset + SD_WRITE_CHUNK);
    await write({ type: "write", path, offset, total: input.length, data });
    offset += data.length;
    if (offset === input.length || offset % (SD_WRITE_CHUNK * 32) === 0) onProgress(offset);
  } while (offset < input.length);

  let verified = 0;
  for await (const response of readReplies(worker, read, { type: "download", path, size: input.length }, signal)) {
    if (Array.isArray(response) || response.some((byte, index) => byte !== input[verified + index])) {
      throw new Error("The uploaded bytes differ from the selected file");
    }
    verified += response.length;
  }
  signal.throwIfAborted();
  if (verified !== input.length) throw new Error("The controller did not return the full upload for verification");
}
