import assert from "node:assert/strict";
import { chromium, devices, webkit } from "playwright";

import { serveStaticExport } from "./static-server.mjs";

const server = await serveStaticExport();
const origin = "http://127.0.0.1:" + server.address().port;
const engines = process.argv.includes("--webkit")
  ? [[webkit, devices["iPhone 13"]]]
  : [[chromium, devices["Pixel 7"]], [chromium, devices["iPhone 13"]]];

try {
  for (const [engine, device] of engines) {
    const browser = await engine.launch();
    try {
      await testWebsite(browser, device);
      await testMobileHost(browser, device, device.defaultBrowserType === "webkit" ? "ios" : "android");
    } finally {
      await browser.close();
    }
  }
  console.log("Mobile browser, offline installation assets and mocked Tauri host flows passed.");
} finally {
  await new Promise(resolve => server.close(resolve));
}

async function testWebsite(browser, device) {
  const { defaultBrowserType: _browserType, ...options } = device;
  const context = await browser.newContext(options);
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "serial", { value: undefined });
      Object.defineProperty(navigator, "bluetooth", { value: undefined });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);

    const manifestLink = page.locator("link[rel=manifest]");
    const manifestUrl = await manifestLink.getAttribute("href");
    const manifestResponse = await page.request.get(new URL(manifestUrl, origin).href);
    assert.ok(manifestResponse.ok());
    assert.match(manifestResponse.headers()["content-type"], /^application\/manifest\+json/);
    const manifest = await manifestResponse.json();
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
    for (const icon of manifest.icons) {
      const loaded = await page.evaluate(async src => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return image.naturalWidth + "x" + image.naturalHeight;
      }, icon.src);
      assert.equal(loaded, icon.sizes);
    }

    // Production startup starts cleanly disconnected with no simulation controls
    await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
    await page.getByRole("status").filter({ hasText: "No controller connected" }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const shellCorners = await page.locator(".studio-mobile-header, .studio-mobile-nav, .studio-main").evaluateAll(elements =>
      [...new Set(elements.map(element => getComputedStyle(element).borderRadius))]);
    assert.deepEqual(shellCorners, ["8px"]);
    const quickNav = page.getByRole("navigation", { name: "Quick navigation" });
    await quickNav.getByRole("button", { name: "Config", exact: true }).click();
    await page.getByRole("main", { name: "Configuration", exact: true }).waitFor();
    await quickNav.getByRole("button", { name: "Diag", exact: true }).click();
    await page.getByRole("main", { name: "Diagnostics", exact: true }).waitFor();
    await quickNav.getByRole("button", { name: "Dashboard", exact: true }).click();
    await page.getByRole("main", { name: "Dashboard", exact: true }).waitFor();

    assert.equal(await page.locator('meta[name="mobile-web-app-capable"]').getAttribute("content"), "yes");
    assert.equal(await page.locator('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute("content"), "black-translucent");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Connect controller", exact: true });
    await dialog.getByText(/does not expose Web Serial or Web Bluetooth/).waitFor();
    await dialog.getByRole("button", { name: "WebSocket Bridge", exact: true }).waitFor();
    await dialog.getByLabel("WebSocket bridge URL").waitFor();
    assert.equal(await dialog.evaluate(element => getComputedStyle(element).borderRadius), "8px");
    assert.equal(await dialog.getByRole("button", { name: "Web Serial" }).count(), 0);
    await dialog.getByRole("button", { name: "Close connection panel" }).click();

    for (const name of ["Firmware", "Device files", "App settings", "Dashboard"]) {
      await page.getByRole("button", { name: "Open navigation" }).click();
      const drawer = page.getByRole("dialog", { name: "Studio navigation menu" });
      assert.equal(await drawer.evaluate(element => getComputedStyle(element).borderRadius), "8px");
      await drawer.getByRole("button", { name, exact: true }).click();
      const workspace = page.getByRole("main", { name, exact: true });
      await workspace.waitFor();
      assert.deepEqual(await workspace.evaluate(element => [element === document.activeElement, getComputedStyle(element).outlineStyle]), [true, "none"]);
    }

    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await context.setOffline(true);
    await page.reload();
    await page.getByRole("status").filter({ hasText: "No controller connected" }).waitFor();
    assert.ok(await page.evaluate(async url => (await fetch(url)).ok, manifestUrl));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function testMobileHost(browser, device, host) {
  const { defaultBrowserType: _browserType, ...options } = device;
  const context = await browser.newContext(options);
  try {
    await context.addInitScript(platform => {
      window.isTauri = true;
      window.controllerInvocations = [];
      if (platform === "ios") {
        window.Worker = class {
          constructor() { throw new Error("Custom-scheme workers are unavailable in this test"); }
        };
      }
      window.__TAURI_INTERNALS__ = {
        async invoke(command, args) {
          window.controllerInvocations.push(command);
          if (command === "controller_platform") return platform;
          if (command !== "controller_read" || args.address !== "192.168.1.20:65102"
            || !["firmware_version", "setup_telemetry"].includes(args.command) || args.udp) {
            throw new Error("Unexpected native command");
          }
          const { default: init, Simulator } = await import(new URL("/wasm/controller_wasm.js", location.href).href);
          await init();
          const peer = new Simulator();
          try { return Array.from(peer.request(JSON.stringify(args.command))); }
          finally { peer.free(); }
        },
      };
    }, host);

    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);
    await page.getByRole("status").filter({ hasText: "No controller connected" }).waitFor();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Connect controller", exact: true });
    await dialog.getByRole("button", { name: "TCP Network", exact: true }).click();
    const address = dialog.getByLabel("IP address and port");
    await address.fill("192.168.1.20:65102");
    if (host === "ios") await dialog.getByText(/Allow Local Network access/).waitFor();
    assert.equal(await dialog.getByRole("button", { name: "USB / Serial" }).count(), 0);
    await dialog.getByRole("button", { name: "Connect for tools only" }).click();
    await page.getByText(/Connected to SIM-LOCAL.*for device tools/).waitFor();
    await page.getByRole("region", { name: "Vehicle speed" }).locator("[data-reading]").waitFor();
    const dashboardCorners = await page.locator(".studio-mobile-header, .studio-main, .studio-instrument-panel, .studio-instrument, .studio-ride-details, .studio-segmented label > span, .studio-battery-progress").evaluateAll(elements =>
      [...new Set(elements.map(element => getComputedStyle(element).borderRadius))]);
    assert.deepEqual(dashboardCorners, ["8px"]);
    const commands = await page.evaluate(() => window.controllerInvocations);
    assert.deepEqual(commands.slice(0, 2), ["controller_platform", "controller_read"]);
    assert.ok(commands.slice(2).every(command => command === "controller_read"));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
