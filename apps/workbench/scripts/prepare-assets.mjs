import { execFileSync } from "node:child_process";
import { cp, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(app, "../..");
const target = resolve(app, ".wasm-target");
const output = join(app, "public", "wasm");
await mkdir(output, { recursive: true });
execFileSync("cargo", ["build", "--locked", "--profile", "wasm-release", "--target", "wasm32-unknown-unknown", "--target-dir", target, "-p", "controller-wasm"], { cwd: root, stdio: "inherit" });
try {
  execFileSync(process.env.WASM_BINDGEN ?? "wasm-bindgen", [join(target, "wasm32-unknown-unknown/wasm-release/controller_wasm.wasm"), "--target", "web", "--no-typescript", "--remove-name-section", "--remove-producers-section", "--out-dir", output], { stdio: "inherit" });
} catch (error) {
  if (error.code === "ENOENT") console.error("Install the matching tool with cargo install wasm-bindgen-cli --version 0.2.130 --locked");
  throw error;
}
await cp(join(root, "resources", "schemas"), join(app, "public", "schemas"), { recursive: true });
await cp(join(root, "LICENSE"), join(app, "public", "LICENSE.txt"));
await cp(join(app, "node_modules", "@fontsource-variable", "inter", "LICENSE"), join(app, "public", "Inter-OFL.txt"));

const installIcons = join(app, "public", "install-icons");
const nativeIcons = join(app, "src-tauri", "icons");
await mkdir(installIcons, { recursive: true });
await Promise.all([
  cp(join(nativeIcons, "ios", "AppIcon-60x60@3x.png"), join(installIcons, "studio-180.png")),
  cp(join(nativeIcons, "android", "mipmap-xxxhdpi", "ic_launcher.png"), join(installIcons, "studio-192.png")),
  cp(join(nativeIcons, "icon.png"), join(installIcons, "studio-512.png")),
]);
