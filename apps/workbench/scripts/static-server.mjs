import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const defaultDirectory = fileURLToPath(new URL("../out/", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".webmanifest": "application/manifest+json", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };

export function serveStaticExport(root = defaultDirectory) {
  const directory = resolve(root);
  const server = createServer(async (request, response) => {
    try {
      let path = resolve(directory, "." + decodeURIComponent(new URL(request.url, "http://localhost").pathname));
      if (path !== directory && !path.startsWith(directory + sep)) throw new Error("invalid path");
      if ((await stat(path)).isDirectory()) path = resolve(path, "index.html");
      response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
      response.end(await readFile(path));
    } catch {
      if (!response.headersSent) response.writeHead(404);
      response.end();
    }
  });
  return new Promise(resolveListening => server.listen(0, "127.0.0.1", () => resolveListening(server)));
}
