import { createWorkspaceRuntime } from "./workspace-runtime.mjs";

const workspace = createWorkspaceRuntime();
self.onmessage = async ({ data: { id, type, params } }) => {
  try {
    self.postMessage({ id, value: await workspace.call(type, params) });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
