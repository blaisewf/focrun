import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(app, "out");
const options = { cwd: app, stdio: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } };
execFileSync(process.execPath, ["scripts/prepare-assets.mjs"], options);
execFileSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], options);

async function assets(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const result = await Promise.all(entries.map((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? assets(path) : path;
  }));
  return result.flat();
}

const paths = (await assets(out)).filter((path) => path !== join(out, "offline-worker.js")).sort();
const hash = createHash("sha256");
for (const path of paths) {
  hash.update(relative(out, path)).update("\0").update(await readFile(path));
}
const urls = paths.map((path) => path === join(out, "index.html") ? "/" : "/" + relative(out, path).split(sep).join("/"));
const template = await readFile(join(app, "scripts", "offline-worker.js"), "utf8");
const manifest = "const VERSION = " + JSON.stringify(hash.digest("hex").slice(0, 20)) + ";\n"
  + "const ASSETS = " + JSON.stringify(urls) + ";\n";
await writeFile(join(out, "offline-worker.js"), manifest + template);
