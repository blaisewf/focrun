import assert from "node:assert/strict";
import { _android as android } from "playwright";

const app = "dev.controller.workbench";
const serial = process.argv[2];
const simulatorPort = Number(process.argv[3] ?? 65102);
assert.match(serial ?? "", /^emulator-\d+$/, "Pass the emulator serial shown by adb devices.");
assert.ok(Number.isInteger(simulatorPort) && simulatorPort > 0 && simulatorPort <= 65535,
  "Pass the local simulator's TCP port.");

const devices = await android.devices({
  port: Number(process.env.ANDROID_ADB_SERVER_PORT ?? 5037),
  omitDriverInstall: true,
});

try {
  const emulator = devices.find(device => device.serial() === serial);
  assert.ok(emulator, `ADB could not find ${serial}.`);
  await emulator.shell(`am force-stop ${app}`);
  const launch = await emulator.shell(`am start -W -n ${app}/.MainActivity`);
  assert.match(launch.toString(), /^Status: ok\r?$/m);

  const webview = await emulator.webView({ pkg: app });
  const page = await webview.page();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));

  const speed = page.getByRole("region", { name: "Vehicle speed" });
  await speed.locator("[data-reading]").waitFor();
  assert.equal(new URL(page.url()).hostname, "tauri.localhost");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  await page.getByRole("slider", { name: "Virtual throttle" }).press("End");
  const current = page.getByRole("region", { name: "Battery current" });
  await current.locator('[data-reading="25"]').waitFor();

  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect", exact: true });
  await dialog.getByText(/Mobile Bluetooth and USB support/).waitFor();
  await dialog.getByRole("button", { name: "TCP", exact: true }).click();
  // The Android Emulator routes this address to the host's IPv4 loopback.
  await dialog.getByLabel("IP address and port").fill(`10.0.2.2:${simulatorPort}`);
  await dialog.getByRole("button", { name: "Connect for tools" }).click();
  await page.getByText(/Connected to SIM-LOCAL.*for device tools/).waitFor();
  assert.deepEqual(errors, []);
  console.log("Android cold launch, bundled dashboard, virtual throttle and native TCP identity read passed.");
} finally {
  await Promise.all(devices.map(device => device.close()));
}
