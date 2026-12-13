import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(app, "out");
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");
const rootUrl = basePath ? basePath + "/" : "/";
const options = { cwd: app, stdio: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } };
execFileSync(process.execPath, ["scripts/prepare-assets.mjs"], options);
execFileSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], options);

if (basePath) {
  const manifestPath = join(out, "manifest.webmanifest");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.id = rootUrl;
  manifest.start_url = rootUrl;
  manifest.scope = rootUrl;
  manifest.icons = (manifest.icons ?? []).map((icon) => ({
    ...icon,
    src: basePath + (icon.src.startsWith("/") ? icon.src : "/" + icon.src),
  }));
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

await writeFile(join(out, ".nojekyll"), "");

async function assets(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const result = await Promise.all(entries.map((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? assets(path) : path;
  }));
  return result.flat();
}

const paths = (await assets(out))
  .filter((path) => path !== join(out, "offline-worker.js") && path !== join(out, ".nojekyll"))
  .sort();
const hash = createHash("sha256");
for (const path of paths) {
  hash.update(relative(out, path)).update("\0").update(await readFile(path));
}
const urls = paths.map((path) => path === join(out, "index.html")
  ? rootUrl
  : basePath + "/" + relative(out, path).split(sep).join("/"));
const template = await readFile(join(app, "scripts", "offline-worker.js"), "utf8");
const manifest = "const VERSION = " + JSON.stringify(hash.digest("hex").slice(0, 20)) + ";\n"
  + "const ROOT = " + JSON.stringify(rootUrl) + ";\n"
  + "const ASSETS = " + JSON.stringify(urls) + ";\n";
await writeFile(join(out, "offline-worker.js"), manifest + template);
