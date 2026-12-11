import type { DeviceRead } from "@/lib/device-files";
import type { WorkspaceWorker } from "@/lib/workspace";

export async function readCustomSchema(worker: WorkspaceWorker, read: DeviceRead, index: number, signal?: AbortSignal) {
  const id = await worker.call("startCustomSchema", { index });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const request = await worker.call("nextCustomSchema", { id });
      if (!request) break;
      signal?.throwIfAborted();
      const reply = await read(request);
      signal?.throwIfAborted();
      await worker.call("pushCustomSchema", { id, reply });
    }
    return await worker.call("finishCustomSchema", { id });
  } finally {
    await worker.call("closeCustomSchema", { id }).catch(() => undefined);
  }
}
