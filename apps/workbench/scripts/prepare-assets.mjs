import { execFileSync } from "node:child_process";
import { cp, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(app, "../..");
const target = resolve(app, ".wasm-target");
const output = join(app, "public", "wasm");
await mkdir(output, { recursive: true });
execFileSync("cargo", ["build", "--locked", "--release", "--target", "wasm32-unknown-unknown", "--target-dir", target, "-p", "controller-wasm"], { cwd: root, stdio: "inherit" });
try {
  execFileSync(process.env.WASM_BINDGEN ?? "wasm-bindgen", [join(target, "wasm32-unknown-unknown/release/controller_wasm.wasm"), "--target", "web", "--no-typescript", "--out-dir", output], { stdio: "inherit" });
} catch (error) {
  if (error.code === "ENOENT") console.error("Install the matching tool with cargo install wasm-bindgen-cli --version 0.2.130 --locked");
  throw error;
}
await cp(join(root, "resources", "schemas"), join(app, "public", "schemas"), { recursive: true });
await cp(join(root, "LICENSE"), join(app, "public", "LICENSE.txt"));
