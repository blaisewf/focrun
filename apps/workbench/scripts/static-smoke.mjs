import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright";
import { serveStaticExport } from "./static-server.mjs";

const server = await serveStaticExport();

async function assertInlineHelp(control, text) {
  const linked = await control.evaluate((element) => {
    const control = element.getBoundingClientRect();
    const help = (element.getAttribute("aria-describedby")?.split(" ") ?? [])
      .map(id => document.getElementById(id)).filter(Boolean);
    if (!help.length) return null;
    return {
      text: help.map(part => part.textContent).join(" "),
      visible: help.every(part => part.getBoundingClientRect().height > 0 && getComputedStyle(part).visibility === "visible"),
      below: help.every(part => part.getBoundingClientRect().top + 1 >= control.bottom),
    };
  });
  assert.ok(linked?.visible && linked.below, JSON.stringify(linked));
  assert.match(linked.text, text);
}

async function navigateView(page, name) {
  const direct = name === "New Device Setup"
    ? page.getByRole("complementary", { name: "Studio sidebar" }).getByRole("button", { name, exact: true })
    : page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("button", { name, exact: true });
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.getByRole("dialog", { name: "Studio navigation menu" })
    .getByRole("button", { name, exact: true }).click();
}

async function draftTool(page, name) {
  await page.getByRole("button", { name: "Draft tools", exact: true }).click();
  const popover = page.getByRole("region", { name: "Draft tools", exact: true });
  assert.equal(await popover.evaluate(element => getComputedStyle(element).borderRadius), "8px");
  await popover.getByRole("button", { name, exact: true }).click();
}

async function resetDraft(page) {
  await page.getByRole("button", { name: "Reset draft", exact: true }).click();
  await page.getByRole("dialog", { name: "Reset this draft?" })
    .getByRole("button", { name: "Discard edits", exact: true }).click();
}

let browser;
try {
  browser = await chromium.launch();
  const origin = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    localStorage.setItem("workbench-theme", "light");
    Object.defineProperty(navigator, "languages", { value: ["es-ES"] });
  });
  const errors = [];
  const routes = new Set();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => routes.add(new URL(request.url()).origin));
  await page.goto(origin);
  assert.equal(await page.title(), "Controller Studio");
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  const speed = page.getByRole("region", { name: "Vehicle speed" });
  const amps = page.getByRole("region", { name: "Battery current" });
  const power = page.getByRole("region", { name: "Battery power" });
  const consumption = page.getByRole("region", { name: "Live consumption" });
  const trace = page.locator("figure[aria-label='Current history']");
  await speed.locator('[data-reading="0"]').waitFor();
  await page.getByRole("status").filter({ hasText: "Simulator parked" }).waitFor();
  await page.getByRole("button", { name: "Start automatic demo" }).click();
  await page.getByRole("status").filter({ hasText: /^Live$/ }).waitFor();
  const throttle = page.getByRole("slider", { name: "Virtual throttle" });
  await throttle.press("End");
  await amps.locator('[data-reading="25"]').waitFor();
  await power.locator("[data-reading-power]").waitFor();
  assert.ok(Number(await power.locator("[data-reading-power]").getAttribute("data-reading-power")) > 1000);
  const rideDetails = page.getByRole("region", { name: "Ride details" });
  await rideDetails.getByText("Estimated energy remaining", { exact: true }).waitFor();
  await rideDetails.getByText("412 Wh", { exact: true }).waitFor();
  await consumption.locator("[data-reading]").waitFor();
  await consumption.getByText("Wh/km", { exact: true }).waitFor();
  await trace.locator("svg polyline").waitFor();
  await trace.getByText(/^Last \d+ samples$/).waitFor();
  assert.ok(Number(await speed.locator("[data-reading]").getAttribute("data-reading")) > 25);
  await throttle.press("ArrowLeft");
  await throttle.press("ArrowLeft");
  await amps.locator('[data-reading="24.5"]').waitFor();
  await page.getByRole("radio", { name: "mph" }).press("Space");
  await speed.getByText("mph", { exact: true }).waitFor();
  await throttle.press("Home");
  await speed.locator('[data-reading="0"]').waitFor();
  await page.getByRole("button", { name: "Reset virtual throttle" }).click();
  await page.getByRole("button", { name: "Pause dashboard" }).click();
  const originalSidebar = await page.getByRole("complementary", { name: "Studio sidebar" }).elementHandle();
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await navigateView(page, "App settings");
  await page.getByRole("heading", { name: "App settings", exact: true }).waitFor();
  assert.equal(await page.getByLabel("Speed and distance units").inputValue(), "imperial");
  await page.getByLabel("Dashboard refresh interval").selectOption("500");
  await page.getByLabel("Speed and distance units").selectOption("metric");
  await navigateView(page, "Dashboard");
  await page.getByRole("button", { name: "Resume dashboard" }).waitFor();
  assert.equal(await originalSidebar.evaluate(element => element === document.querySelector(".studio-sidebar")), true);
  assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
  await speed.getByText("km/h", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Resume dashboard" }).click();
  await navigateView(page, "Telemetry");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const telemetryConnect = page.getByRole("dialog", { name: "Connect", exact: true });
  await telemetryConnect.getByRole("button", { name: "Close connection panel" }).click();
  await page.getByRole("heading", { name: "Live telemetry", exact: true }).waitFor();
  await navigateView(page, "New Device Setup");
  const setupDialog = page.getByRole("dialog", { name: "New Device Setup", exact: true });
  await setupDialog.waitFor();
  assert.equal(await setupDialog.locator("[aria-current='step']").getByText("Connection", { exact: true }).count(), 1);
  await setupDialog.getByRole("button", { name: "Choose connection", exact: true }).click();
  const setupConnection = page.getByRole("dialog", { name: "Connect", exact: true });
  await setupConnection.waitFor();
  await page.keyboard.press("Escape");
  await setupConnection.waitFor({ state: "hidden" });
  await setupDialog.waitFor();
  await page.getByRole("button", { name: "Read motor settings" }).click();
  await page.getByLabel("Rolling wheel diameter (mm)").fill("120");
  await page.getByLabel("Motor revolutions per wheel revolution").fill("1");
  await page.getByLabel("Battery cells in series").fill("12");
  await page.getByRole("button", { name: "Continue to measurements" }).click();
  await page.getByRole("button", { name: "Run virtual detection" }).click();
  await page.getByRole("heading", { name: "Review", exact: true }).waitFor();
  await page.getByText("16.4 mΩ", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Open configuration review" }).click();
  await setupDialog.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByRole("button", { name: "Write to simulator" }).click();
  await page.getByText("Virtual controller acknowledged the write and readback matched.").waitFor();
  await page.getByText("No parameter changes.").waitFor();
  await navigateView(page, "Dashboard");
  await page.getByRole("button", { name: "Pause dashboard" }).click();
  await page.getByRole("status").filter({ hasText: "Paused" }).waitFor();
  await navigateView(page, "Configuration");
  await page.getByRole("button", { name: "Review changes 0" }).click();
  const search = page.getByRole("searchbox", { name: "Search parameters" });
  await search.waitFor();
  const sidebar = page.getByRole("complementary", { name: "Studio sidebar" });
  const desktopNav = sidebar.getByRole("navigation", { name: "Workspace navigation" });
  const activeView = desktopNav.getByRole("button", { name: "Configuration", exact: true });
  assert.equal(await activeView.getAttribute("aria-current"), "page");
  assert.deepEqual(await activeView.evaluate(element => [getComputedStyle(element).boxShadow, element.querySelectorAll("svg").length]), ["none", 1]);
  const frame = await page.getByRole("main").boundingBox();
  assert.ok((await sidebar.boundingBox()).x < frame.x && frame.width > 1000);
  await desktopNav.getByRole("button", { name: "Firmware", exact: true }).waitFor();
  await desktopNav.getByRole("button", { name: "Packages", exact: true }).waitFor();
  const firmwareNav = desktopNav.getByRole("button", { name: "Firmware", exact: true });
  await firmwareNav.press("Enter");
  const firmwareMain = page.getByRole("main", { name: "Firmware" });
  await firmwareMain.waitFor();
  assert.deepEqual(await firmwareMain.evaluate(element => [element === document.activeElement, getComputedStyle(element).outlineStyle]), [true, "none"]);
  await firmwareNav.focus();
  assert.equal(await firmwareNav.evaluate(element => getComputedStyle(element).textDecorationLine), "underline");
  await navigateView(page, "Configuration");
  await page.getByRole("navigation", { name: "Parameter groups" }).waitFor();
  assert.equal(await page.locator("head link[rel='icon']").getAttribute("href"), "/app-icon.svg");
  await page.waitForFunction(() => document.querySelector("header img[src='/app-icon.svg']")?.naturalWidth > 0);
  assert.deepEqual(await page.locator(".studio-sidebar .studio-brand").evaluate(image => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const style = getComputedStyle(image);
    return [style.backgroundColor, style.borderRadius, context.getImageData(256, 32, 1, 1).data[3]];
  }), ["rgba(0, 0, 0, 0)", "0px", 0]);
  assert.deepEqual(await page.getByRole("button", { name: "Connect", exact: true }).evaluate(button => {
    const body = getComputedStyle(document.body);
    return [document.documentElement.dataset.theme, body.backgroundColor,
      getComputedStyle(button).backgroundColor, body.fontFamily.includes("Inter Variable")];
  }), ["dark", "rgb(9, 9, 9)", "rgb(255, 255, 255)", true]);
  const motorType = page.getByRole("combobox", { name: "Motor Type", exact: true });
  assert.equal(await motorType.getAttribute("data-slot"), "select");
  assert.ok(await page.locator(".studio-parameter-list > .studio-parameter").first().evaluate(element => {
    const next = element.nextElementSibling;
    return next && next.getBoundingClientRect().top > element.getBoundingClientRect().bottom;
  }));
  const mismatchedCorners = await page.locator(".studio-main, .studio-sidebar, .studio-config-controls, .studio-config-mode, .studio-parameter-groups button, .studio-accordion, .studio-option-note").evaluateAll(elements =>
    elements.filter(element => getComputedStyle(element).borderRadius !== "8px")
      .map(element => element.className || element.textContent.trim()));
  assert.deepEqual(mismatchedCorners, []);
  await assertInlineHelp(motorType, /Field Oriented Control/);
  const otherModes = page.locator("summary").filter({ hasText: "Other option descriptions" }).first();
  await otherModes.click();
  await page.getByText("Trapezoidal commutation mode for PMSM motors.").waitFor();
  await otherModes.click();
  const groups = page.getByRole("navigation", { name: "Parameter groups" });
  await groups.getByRole("button", { name: "FOC", exact: true }).click();
  const sections = page.getByRole("navigation", { name: "FOC parameter sections" });
  const jump = sections.getByRole("button").nth(1);
  const control = await jump.getAttribute("aria-controls");
  await jump.click();
  const openedSection = page.locator("#" + control);
  assert.equal(await openedSection.evaluate(node => node.open && node.querySelector("summary") === document.activeElement), true);
  await groups.getByRole("button", { name: "General", exact: true }).click();
  await search.fill("m_sensor_port_mode");
  const sensor = page.getByRole("combobox", { name: "Sensor Port Mode", exact: true });
  await assertInlineHelp(sensor, /position resolution of 120 degrees/);
  const sensorHelp = page.getByRole("region", { name: "Search results" }).locator("summary")
    .filter({ hasText: "Other option descriptions" });
  await sensorHelp.click();
  await page.getByText("AS5X47U Encoder", { exact: true }).last().waitFor();
  await sensorHelp.click();
  await page.getByText(/This encoder uses RS485/).waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1920, height: 900 });
  const wideWorkspace = await page.getByRole("main").boundingBox();
  const usableWidth = await page.evaluate(() => document.body.clientWidth);
  assert.ok(usableWidth - (wideWorkspace.x + wideWorkspace.width) <= 30);
  assert.ok(wideWorkspace.width > 1440);
  await page.setViewportSize({ width: 1360, height: 900 });
  await search.fill("app_to_use");
  await page.getByRole("button", { name: "Application APP to Use" }).click();
  await assertInlineHelp(page.getByLabel("APP to Use", { exact: true }), /With multiple ESC connected over CAN/);
  await page.locator("summary").filter({ hasText: "Compare available values" }).click();
  await page.getByText("Use a pedal-assist sensor as the input.").waitFor();
  await page.getByRole("button", { name: "Motor", exact: true }).click();
  await search.fill("l_current_max");
  const field = page.getByRole("spinbutton", { name: "Motor Current Max", exact: true });
  const searchResults = page.getByRole("region", { name: "Search results" });
  await assertInlineHelp(searchResults.getByRole("spinbutton", { name: "Motor Current Max", exact: true }),
    /Battery Current Max limits current drawn from the pack separately/);
  await field.fill("37");
  await field.press("Enter");
  await page.getByRole("button", { name: "Review changes 1" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByText("37 A", { exact: true }).waitFor();

  const [download] = await Promise.all([
    page.waitForEvent("download"), draftTool(page, "Export XML"),
  ]);
  assert.match(await readFile(await download.path(), "utf8"), /<l_current_max>37<\/l_current_max>/);

  const exportedToast = page.getByRole("status").filter({ hasText: "Configuration XML exported." });
  await exportedToast.waitFor();
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await exportedToast.waitFor({ state: "hidden" });
  await draftTool(page, "Profiles");
  await page.getByRole("dialog", { name: "Vehicle profiles" }).waitFor();
  await page.getByLabel("New profile name").fill("Bench vehicle");
  await page.getByRole("button", { name: "Save motor draft as profile" }).click();
  await page.getByRole("heading", { name: "Bench vehicle" }).waitFor();
  await page.getByRole("button", { name: "Close profiles" }).click();
  await page.getByRole("button", { name: "Application", exact: true }).click();
  await draftTool(page, "Profiles");
  await page.getByRole("button", { name: "Add application settings" }).click();
  await page.getByRole("button", { name: "Review application settings" }).waitFor();
  await page.getByRole("button", { name: "Review motor settings" }).click();
  await page.getByText("Vehicle profile loaded for review.").waitFor();
  await page.getByText("37 A", { exact: true }).waitFor();

  await page.reload();
  await navigateView(page, "Configuration");
  await page.getByRole("button", { name: "Review changes 1" }).click();
  await page.getByText("37 A", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Reset draft", exact: true }).click();
  await page.getByRole("dialog", { name: "Reset this draft?" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByText("37 A", { exact: true }).waitFor();
  await resetDraft(page);
  await page.getByText("No parameter changes.").waitFor();

  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await assertInlineHelp(page.getByRole("button", { name: "Read configuration", exact: true }), /only reads from the device/);
  await page.getByRole("checkbox", { name: "Forward to virtual CAN node 7" }).check();
  await page.getByRole("button", { name: "Read configuration" }).click();
  await page.getByText("Virtual controller", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Firmware schema").inputValue(), "3.55");
  await search.fill("l_current_max");
  const original = await field.inputValue();
  const edited = original === "37" ? "38" : "37";
  await field.fill(edited);
  await field.press("Enter");
  await page.getByRole("button", { name: "Review changes 1" }).click();
  await page.getByRole("button", { name: "Write to simulator" }).click();
  await page.getByText("Virtual controller acknowledged the write and readback matched.").waitFor();
  await page.getByText("No parameter changes.").waitFor();
  await draftTool(page, "Backups");
  await page.getByRole("dialog", { name: "Local backups" }).waitFor();
  await page.getByRole("dialog", { name: "Local backups" }).getByRole("listitem").filter({ hasText: "Motor · 3.55" })
    .getByRole("button", { name: "Restore as draft" }).click();
  await page.getByText("Backup restored as a draft.").waitFor();
  await page.getByRole("button", { name: "Review changes 1" }).waitFor();
  await resetDraft(page);
  await page.getByLabel("Import XML file").setInputFiles({
    name: "extra.xml", mimeType: "application/xml",
    buffer: Buffer.from("<MCConfiguration><retained_vendor_field>value to preserve</retained_vendor_field></MCConfiguration>"),
  });
  await page.getByText("value to preserve", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Write to simulator" }).isDisabled(), true);
  await resetDraft(page);

  await navigateView(page, "Telemetry");
  const telemetryFooter = page.locator('footer[aria-label="Telemetry controls"]');
  await telemetryFooter.getByRole("button", { name: "Start sampling" }).click();
  await page.getByRole("img", { name: /Electrical speed.*Latest: [0-9]+ eRPM/ }).waitFor();
  await page.getByRole("button", { name: "Pause sampling" }).click();
  await page.getByText("Paused", { exact: true }).waitFor();
  await page.keyboard.press("Control+k");
  await search.waitFor();
  assert.equal(await search.evaluate(element => element === document.activeElement), true);
  await navigateView(page, "Diagnostics");
  for (const [kind, field, value] of [
    ["bms", "Cell 1", /4\.012 V.*Balancing/],
    ["imu", "Roll", /-0\.02 rad/],
    ["stats", "Peak speed", /8\.25 m\/s/],
    ["gnss", "Longitude", /-122\.4194 °/],
    ["ppm", "Last pulse width", /1\.475 ms/],
    ["nunchuk", "Decoded joystick level", /-31\.25 %/],
  ]) {
    await page.getByLabel("Diagnostic data").selectOption(kind);
    await page.getByRole("button", { name: "Read snapshot" }).click();
    await page.getByRole("status").filter({ hasText: "Snapshot received" }).waitFor();
    await page.locator("dl > div").filter({ has: page.getByText(field, { exact: true }) }).getByText(value).waitFor();
  }
  await page.getByLabel("Diagnostic data").selectOption("adc");
  await page.getByRole("button", { name: "Monitor input" }).click();
  await page.getByText("Monitoring input", { exact: true }).waitFor();
  await page.getByText("1.895 V", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Stop monitoring" }).click();
  await page.locator("dl > div").filter({ has: page.getByText("ADC 2 voltage", { exact: true }) }).getByText(/\d V/).waitFor();
  await navigateView(page, "Configuration");
  await page.getByRole("heading", { name: "Configuration", exact: true }).waitFor();

  await page.setViewportSize({ width: 320, height: 850 });
  await search.fill("l_current_max motor");
  await assertInlineHelp(searchResults.getByRole("spinbutton", { name: "Motor Current Max", exact: true }), /Editor range/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.equal(await page.getByRole("button", { name: "Open navigation" }).isVisible(), true);
  assert.equal(await desktopNav.isVisible(), false);
  await page.getByRole("combobox", { name: "Parameter group" }).waitFor();
  const menu = page.getByRole("button", { name: "Open navigation" });
  const drawer = page.getByRole("dialog", { name: "Studio navigation menu" });
  await menu.click();
  await drawer.waitFor();
  assert.equal(await drawer.getByRole("button", { name: "Configuration" }).getAttribute("aria-current"), "page");
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.equal(await menu.evaluate(element => element === document.activeElement), true);
  await page.setViewportSize({ width: 390, height: 850 });
  await menu.click();
  assert.equal(await drawer.getByRole("button", { name: /theme/i }).count(), 0);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await drawer.getByRole("button", { name: "Close navigation" }).click();
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const connectDialog = page.getByRole("dialog", { name: "Connect", exact: true });
  const phoneDialog = await connectDialog.boundingBox();
  assert.equal(phoneDialog.width, 390);
  assert.ok(phoneDialog.y + phoneDialog.height <= 851);
  await page.keyboard.press("Escape");
  await connectDialog.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: "Connect", exact: true })
    .evaluate(element => element === document.activeElement), true);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.context().setOffline(true);
  await page.reload();
  await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  await speed.locator("[data-reading]").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const [phoneSpeed, phoneCurrent, phoneBattery] = await Promise.all([
    speed.boundingBox(), amps.boundingBox(), page.getByRole("region", { name: "Battery", exact: true }).boundingBox(),
  ]);
  assert.equal(phoneSpeed.y, phoneBattery.y);
  assert.ok(phoneSpeed.x + phoneSpeed.width <= phoneBattery.x);
  assert.ok(phoneSpeed.width > phoneBattery.width && phoneCurrent.y + phoneCurrent.height < phoneSpeed.y);
  await page.setViewportSize({ width: 320, height: 850 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.setViewportSize({ width: 390, height: 850 });
  await navigateView(page, "Configuration");
  await page.getByRole("searchbox", { name: "Search parameters" }).waitFor();
  await draftTool(page, "Profiles");
  await page.getByRole("heading", { name: "Bench vehicle" }).waitFor();
  await page.getByRole("button", { name: "Review application settings" }).waitFor();
  await page.getByRole("button", { name: "Review motor settings" }).waitFor();
  await page.getByRole("button", { name: "Close profiles" }).click();
  await navigateView(page, "Setup calculators");
  await assertInlineHelp(page.getByLabel("Cells in series"), /For a 12S4P pack, enter 12/);
  await page.getByLabel("Cells in series").fill("12");
  await page.getByRole("button", { name: "Calculate cutoff" }).click();
  await page.getByText("40.8 V", { exact: true }).waitFor();
  await page.getByText("37.2 V", { exact: true }).waitFor();
  await page.getByLabel("Per-cell voltages").selectOption("custom");
  await page.getByLabel("Start voltage per cell (V)").fill("3.4");
  await page.getByLabel("End voltage per cell (V)").fill("3.09");
  await page.getByRole("button", { name: "Calculate cutoff" }).click();
  await page.getByText("37.08 V", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Review cutoff changes" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByText("37.1 V", { exact: true }).waitFor();
  await resetDraft(page);
  await page.getByText("No parameter changes.").waitFor();
  await navigateView(page, "Setup calculators");
  await page.getByLabel("Motor poles").fill("16");
  await page.getByLabel("Rolling wheel diameter (mm)").fill("120");
  await page.getByLabel("Electrical speed (eRPM)").fill("-24000");
  await page.getByLabel("Drive type").selectOption("teeth");
  await page.getByLabel("Motor pulley or sprocket teeth").fill("15");
  await page.getByLabel("Wheel pulley or sprocket teeth").fill("45");
  await page.getByRole("button", { name: "Calculate drivetrain" }).click();
  await page.getByText(/^-22\.619 km\/h/).waitFor();
  await page.getByRole("button", { name: "Review drivetrain changes" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByText("120 mm", { exact: true }).waitFor();
  await resetDraft(page);
  await page.getByText("No parameter changes.").waitFor();
  await page.getByRole("button", { name: "Application", exact: true }).click();
  await navigateView(page, "Diagnostics");
  await page.getByLabel("Diagnostic data").selectOption("ppm");
  await page.getByRole("button", { name: "Start range capture" }).click();
  const capture = page.getByRole("region", { name: "Input mapping" });
  await capture.getByText("1.05 ms", { exact: true }).waitFor();
  await capture.getByText("1.95 ms", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Stop monitoring" }).click();
  await page.getByRole("button", { name: "Use midpoint" }).click();
  await page.getByRole("button", { name: "Review input mapping" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByText("Pulselength Start", { exact: true }).first().waitFor();
  await resetDraft(page);
  await page.getByText("No parameter changes.").waitFor();
  await navigateView(page, "Diagnostics");
  await page.getByLabel("Diagnostic data").selectOption("adc");
  await page.getByRole("button", { name: "Start range capture" }).click();
  await capture.getByText("0.85 V", { exact: true }).waitFor();
  await capture.getByText("2.5 V", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Stop monitoring" }).click();
  await page.getByRole("button", { name: "Use midpoint" }).click();
  await page.getByLabel("Include ADC 2 endpoints").check();
  await page.getByRole("button", { name: "Review input mapping" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByText("ADC2 Start Voltage", { exact: true }).first().waitFor();
  await resetDraft(page);
  await page.getByText("No parameter changes.").waitFor();
  await page.getByRole("button", { name: "Motor", exact: true }).click();
  await page.getByLabel("Firmware schema").selectOption("6.06");
  await page.waitForFunction(() => document.querySelector("#firmware-schema")?.value === "6.06");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("button", { name: "Read configuration" }).click();
  await page.getByLabel("Custom device configuration").selectOption("0");
  await page.getByText("Custom configuration 1", { exact: true }).waitFor();
  await page.getByText("Setup", { exact: true }).waitFor();

  await navigateView(page, "Firmware");
  await page.getByLabel("Firmware image file").setInputFiles({
    name: "sample.hex", mimeType: "text/plain", buffer: Buffer.from(":020010001122BB\n:00000001FF\n"),
  });
  await page.getByText("0x00000010", { exact: true }).waitFor();
  await assertInlineHelp(page.getByRole("button", { name: "Simulate update" }), /against the virtual bootloader/);
  await page.getByRole("button", { name: "Simulate update" }).click();
  await page.getByText("Virtual bootloader verified 2 application bytes after 1 write requests.").waitFor();
  await page.getByRole("button", { name: "Create controller backup" }).click();
  await page.getByText("Verified controller backup saved on this device.", { exact: true }).waitFor();
  const [backupFile] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Download controller backup" }).click(),
  ]);
  assert.equal(backupFile.suggestedFilename(), "SIM-LOCAL-8.00.controller-backup.json");
  const controllerBackup = JSON.parse(await readFile(await backupFile.path(), "utf8"));
  assert.equal(controllerBackup.version, 1);
  assert.equal(controllerBackup.can_id, null);
  assert.equal(Buffer.from(controllerBackup.identity_reply_base64, "base64")[0], 0);
  assert.deepEqual(controllerBackup.configurations.map(item => item.kind), ["motor", "application", "custom"]);
  assert.deepEqual(controllerBackup.configurations.map(item => Buffer.from(item.wire_reply_base64, "base64")[0]), [14, 17, 93]);
  assert.ok(Buffer.from(controllerBackup.configurations[2].schema_qz_base64, "base64").length > 400);
  assert.match(controllerBackup.configurations[0].xml, /<MCConfiguration>/);
  await navigateView(page, "Configuration");
  await page.getByText("Custom configuration 1", { exact: true }).waitFor();

  await navigateView(page, "LispBM");
  await page.getByRole("button", { name: "Read stored program" }).click();
  await page.getByLabel("LispBM source").getByText(/Virtual controller example/).waitFor();
  await page.getByText("Embedded imports (1)", { exact: true }).click();
  await page.getByRole("listitem").filter({ hasText: /^example$/ }).waitFor();
  const [lispBackup] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Download backup" }).click(),
  ]);
  assert.equal(lispBackup.suggestedFilename(), "controller-program.lbm");
  const lispBytes = await readFile(await lispBackup.path());
  assert.deepEqual([...lispBytes.subarray(lispBytes.length - 851, -1)], Array.from({ length: 850 }, (_, index) => index % 256));

  await navigateView(page, "Logs");
  await page.getByLabel("CSV log file").setInputFiles({
    name: "ride.csv", mimeType: "text/csv", buffer: Buffer.from("ms_today;input_voltage;erpm;\n0;52.4;100;\n1000;52.8;200;\n"),
  });
  await page.getByRole("img", { name: /Input voltage trace. Latest value 52.8/ }).waitFor();
  await page.getByRole("slider", { name: "Log position" }).press("End");
  const loggedSample = page.locator('dl[aria-label="Recorded sample"]');
  await loggedSample.getByText("52.8 V", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Play log", exact: true }).click();
  await page.getByRole("button", { name: "Pause playback", exact: true }).waitFor();
  await page.getByRole("button", { name: "Play log", exact: true }).waitFor();
  await loggedSample.getByText("52.8 V", { exact: true }).waitFor();
  await page.getByText("Playback range", { exact: true }).click();
  await page.getByLabel("Start time (s)").fill("1");
  await page.getByRole("button", { name: "Apply range", exact: true }).click();
  const scrubber = page.getByRole("slider", { name: "Log position" });
  await scrubber.and(page.locator('[min="1"][max="1"]')).waitFor();
  await loggedSample.getByText("52.8 V", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Show full log", exact: true }).click();
  await scrubber.and(page.locator('[min="0"][max="1"]')).waitFor();

  await navigateView(page, "Packages");
  const fieldLength = Buffer.from([0, 0, 0, 9]);
  const rawPackage = Buffer.concat([Buffer.from("VESC Packet\0name\0"), fieldLength, Buffer.from("Local App")]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(rawPackage.length);
  await page.getByLabel("Package file").setInputFiles({
    name: "local.vescpkg", mimeType: "application/octet-stream", buffer: Buffer.concat([size, deflateSync(rawPackage)]),
  });
  await page.getByRole("heading", { name: "Local App" }).waitFor();
  await page.getByLabel("QML slot").selectOption("application");
  await page.getByText(/interface in fullscreen mode/).waitFor();
  await page.getByRole("button", { name: "Read QML source" }).click();
  const qmlSource = page.getByLabel("Device QML source");
  await qmlSource.filter({ hasText: "Virtual application panel" }).waitFor();
  const [qmlDownload] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Download QML source" }).click(),
  ]);
  assert.equal(qmlDownload.suggestedFilename(), "controller-application.qml");
  assert.match(await readFile(await qmlDownload.path(), "utf8"), /import QtQuick\nItem .*Virtual application panel/);

  await navigateView(page, "Device files");
  await page.getByRole("button", { name: "Read SD card" }).click();
  await page.getByRole("button", { name: "Open logs", exact: true }).click();
  await page.getByText("empty.csv", { exact: true }).waitFor();
  const emptyAnalysis = page.getByRole("button", { name: "Analyze empty.csv" });
  assert.equal(await emptyAnalysis.isDisabled(), true);
  await assertInlineHelp(emptyAnalysis, /This CSV is empty/);
  const [emptyDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download empty.csv" }).click(),
  ]);
  assert.equal((await readFile(await emptyDownload.path())).length, 0);
  const [deviceDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download session.csv" }).click(),
  ]);
  const deviceFixture = await readFile(new URL("../../../resources/simulator/session.csv", import.meta.url));
  assert.deepEqual(await readFile(await deviceDownload.path()), deviceFixture);
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page.getByLabel("Folder name").fill("Test upload");
  await page.getByRole("button", { name: "Create folder", exact: true }).click();
  await page.getByRole("button", { name: "Open Test upload", exact: true }).click();
  await page.getByRole("heading", { name: "/logs/Test upload", exact: true }).waitFor();

  const uploadFixture = Buffer.from(Array.from({ length: 1427 }, (_, index) => index % 251));
  await page.getByLabel("Virtual SD upload file").setInputFiles({
    name: "upload.bin", mimeType: "application/octet-stream", buffer: uploadFixture,
  });
  const upload = page.getByRole("dialog", { name: "Upload to virtual SD?" });
  await upload.getByRole("button", { name: "Upload file", exact: true }).click();
  await page.getByText("Uploaded upload.bin and verified its contents.", { exact: true }).waitFor();
  const [verifiedDownload] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Download upload.bin" }).click(),
  ]);
  assert.deepEqual(await readFile(await verifiedDownload.path()), uploadFixture);
  await page.getByRole("button", { name: "Parent folder", exact: true }).click();
  const deleteFolder = page.getByRole("button", { name: "Delete Test upload", exact: true });
  await deleteFolder.click();
  const removal = page.getByRole("dialog", { name: "Delete Test upload?" });
  await removal.getByText(/and everything inside it/).waitFor();
  await removal.getByRole("button", { name: "Cancel", exact: true }).click();
  await deleteFolder.click();
  await removal.getByRole("button", { name: "Delete from virtual SD", exact: true }).click();
  await page.getByText("Deleted Test upload.", { exact: true }).waitFor();
  assert.equal(await deleteFolder.count(), 0);
  await page.getByRole("button", { name: "Analyze session.csv" }).click();
  await page.getByRole("heading", { name: "session.csv" }).waitFor();
  await page.getByRole("img", { name: /Electrical speed.*Latest value 707 eRPM/ }).waitFor();
  await navigateView(page, "CAN bus");
  await page.getByRole("button", { name: "Scan CAN bus" }).click();
  await page.getByRole("button", { name: "Read CAN node 7" }).click();
  await page.getByText("SIM-CAN", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Firmware schema").inputValue(), "3.55");
  await navigateView(page, "Firmware");
  await page.getByRole("button", { name: "Create controller backup" }).click();
  await page.getByText("Verified controller backup saved on this device.", { exact: true }).waitFor();
  await page.getByText(/SIM-CAN · Firmware 3\.55 · CAN node 7/).waitFor();
  await page.getByRole("button", { name: "Back up CAN controllers" }).click();
  await page.getByRole("status").filter({ hasText: "CAN backup saved for 2 motor controllers" }).waitFor();
  await navigateView(page, "CAN bus");
  await page.getByRole("region", { name: "CAN bus", exact: true }).getByText(/Virtual controller.*SIM-CAN.*CAN node 7/).waitFor();
  await page.getByRole("button", { name: "Read direct controller" }).click();
  await page.getByText("SIM-LOCAL", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Firmware schema").inputValue(), "8.00");
  await navigateView(page, "Telemetry");
  await page.getByRole("button", { name: "Record telemetry" }).click();
  await page.getByRole("img", { name: /Electrical speed.*Latest: [0-9]+ eRPM/ }).waitFor();
  await page.getByRole("button", { name: "Stop recording" }).click();
  await page.getByText("Recording saved in Logs.").waitFor();
  await page.reload();
  await navigateView(page, "Firmware");
  await page.getByText(/SIM-CAN · Firmware 3\.55 · CAN node 7/).waitFor();
  await navigateView(page, "Configuration");
  await draftTool(page, "Backups");
  const archiveDialog = page.getByRole("dialog", { name: "Local backups" });
  const priorBackup = archiveDialog.getByRole("listitem").filter({ hasText: "Motor · 8.00", hasNotText: "Direct controller" })
    .getByRole("button", { name: "Download full snapshot" });
  const [retainedArchive] = await Promise.all([page.waitForEvent("download"), priorBackup.click()]);
  assert.deepEqual(JSON.parse(await readFile(await retainedArchive.path(), "utf8")), controllerBackup);
  for (const [label, canId] of [["Direct controller", null], ["CAN node 7", 7]]) {
    const snapshot = archiveDialog.getByRole("listitem").filter({ hasText: `SIM-${canId === null ? "LOCAL" : "CAN"} · ${label}`,
      hasNotText: /firmware (3\.55|8\.00)/i })
      .getByRole("button", { name: "Download full snapshot" });
    const [download] = await Promise.all([page.waitForEvent("download"), snapshot.click()]);
    assert.equal(JSON.parse(await readFile(await download.path(), "utf8")).can_id, canId);
  }
  await archiveDialog.getByRole("button", { name: "Close backups" }).click();
  await navigateView(page, "Logs");
  await page.getByRole("button", { name: /^Analyze saved recording telemetry-/ }).click();
  await page.getByRole("heading", { name: /^telemetry-.*\.csv$/ }).waitFor();
  await page.getByRole("img", { name: /Input voltage.*Latest value [\d.]+ V/ }).waitFor();
  const [recordingDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /^Download saved recording telemetry-/ }).click(),
  ]);
  const [header, sample] = (await readFile(await recordingDownload.path(), "utf8")).split("\n");
  const columns = header.split(";");
  assert.equal(columns.length, 24);
  assert.equal(columns[8], "current_in");
  assert.equal(columns[11], "erpm");
  assert.equal(columns[20], "fault_code");
  assert.equal(columns[21], "vesc_id");
  const measurements = sample.split(";");
  assert.equal(measurements.length, columns.length);
  assert.ok(Number(measurements[1]) > 0);
  await navigateView(page, "Telemetry");
  await page.getByRole("button", { name: "Record telemetry" }).click();
  await page.getByRole("img", { name: /Electrical speed.*Latest: [0-9]+ eRPM/ }).waitFor();
  await navigateView(page, "Logs");
  await page.getByRole("button", { name: /^Analyze saved recording telemetry-/ }).nth(1).waitFor();
  await navigateView(page, "App settings");
  assert.equal(await page.getByLabel("Dashboard refresh interval").inputValue(), "500");
  await page.getByLabel("Workspace at launch").selectOption("configuration");
  await page.reload();
  await page.getByRole("main", { name: "Configuration", exact: true }).waitFor();
  await navigateView(page, "App settings");
  await page.getByRole("button", { name: "Reset app preferences" }).click();
  assert.equal(await page.getByLabel("Workspace at launch").inputValue(), "dashboard");
  assert.equal(await page.getByLabel("Dashboard refresh interval").inputValue(), "100");
  assert.deepEqual(errors, []);
  assert.deepEqual([...routes], [origin]);
  await testFirmwareBackupImport(browser, origin, controllerBackup);
  await testBrowserTransports(browser, origin);
  console.log("Static export passed live dashboard, motor setup, navigation, firmware simulation, CAN backups, offline legacy recovery and custom drafts, log playback, virtual SD management, LispBM backup, and mocked device links.");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}

async function testFirmwareBackupImport(browser, origin, archive) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await context.setOffline(true);
    await navigateView(page, "Configuration");
    await draftTool(page, "Backups");
    const backups = page.getByRole("dialog", { name: "Local backups" });
    const lzoLiteral = xml => {
      const bytes = Buffer.from(xml);
      return Buffer.from([17 + bytes.length, ...bytes, 17, 0, 0]).toString("base64");
    };
    const legacy = [
      "[configurationBackups]", "size=1", '1\\name="Workshop, legacy"', "1\\uuid=000102030405060708090A0B",
      `1\\mcconf="${lzoLiteral("<mcconf><ConfigVersion>4</ConfigVersion><l_current_max>39</l_current_max></mcconf>")}"`,
      `1\\appconf="${lzoLiteral("<appconf><ConfigVersion>4</ConfigVersion></appconf>")}"`,
    ].join("\n");
    await backups.getByLabel("VESC Tool settings file").setInputFiles({ name: "legacy.conf", mimeType: "text/plain", buffer: Buffer.from(legacy) });
    await backups.getByRole("option", { name: "1 · Workshop, legacy" }).waitFor({ state: "attached" });
    await backups.getByRole("button", { name: "Restore VESC Tool backup" }).click();
    await page.getByText("VESC Tool backup recovered into the draft.", { exact: true }).waitFor();
    await page.getByRole("heading", { name: "Change review" }).waitFor();
    const [recovered] = await Promise.all([page.waitForEvent("download"), draftTool(page, "Export XML")]);
    assert.match(await readFile(await recovered.path(), "utf8"), /<l_current_max>39(?:\.0+)?<\/l_current_max>/);
    await resetDraft(page);

    await navigateView(page, "Firmware");
    const importButton = page.getByRole("button", { name: "Import controller backup" });
    await importButton.and(page.locator("button:enabled")).waitFor();
    const input = page.getByLabel("Controller backup file");
    const upload = backup => input.setInputFiles({
      name: "studio.controller-backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
    });

    const invalid = structuredClone(archive);
    invalid.configurations[1].xml += "\n";
    await upload(invalid);
    await page.getByRole("alert").filter({ hasText: "Saved application XML or schema signature does not match" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Download controller backup" }).count(), 0);
    await navigateView(page, "Configuration");
    await draftTool(page, "Backups");
    await backups.getByText("No backups saved on this device.", { exact: true }).waitFor();
    await backups.getByRole("button", { name: "Close backups" }).click();

    await navigateView(page, "Firmware");
    await assertInlineHelp(importButton, /draft review without connecting/);
    await upload(archive);
    await page.getByRole("status").filter({ hasText: "Controller backup imported" }).waitFor();
    const [backupFile] = await Promise.all([
      page.waitForEvent("download"), page.getByRole("button", { name: "Download controller backup" }).click(),
    ]);
    assert.deepEqual(JSON.parse(await readFile(await backupFile.path(), "utf8")), archive);

    await navigateView(page, "Configuration");
    await draftTool(page, "Backups");
    await backups.waitFor();
    assert.equal(await backups.getByRole("listitem").count(), 2);
    await backups.getByRole("listitem").filter({ hasText: "Motor · 8.00" })
      .getByRole("button", { name: "Restore as draft" }).click();
    await page.getByRole("heading", { name: "Change review" }).waitFor();
    await page.getByText("Backup restored as a draft.", { exact: true }).waitFor();

    await draftTool(page, "Backups");
    await backups.getByRole("listitem").filter({ hasText: "Motor · 8.00" }).getByRole("button", { name: "Custom settings" }).click();
    assert.equal(await backups.getByLabel("Archived custom configuration").inputValue(), "0");
    await backups.getByRole("button", { name: "Restore custom draft" }).click();
    await page.getByText("Custom settings restored as a draft.", { exact: true }).waitFor();
    await page.getByText("Restored custom slot 1", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Write to simulator" }).count(), 0);
    const [customXml] = await Promise.all([page.waitForEvent("download"), draftTool(page, "Export XML")]);
    assert.equal(await readFile(await customXml.path(), "utf8"), archive.configurations[2].xml);
  } finally {
    await context.close();
  }
}

async function testBrowserTransports(browser, origin) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    let simulator;
    window.studioRequests = [];
    async function reply(request) {
      if (!simulator) {
        const { default: init, Simulator } = await import("/wasm/controller_wasm.js");
        await init();
        simulator = new Simulator();
      }
      const forwarded = request[2] === 34;
      const position = forwarded ? 4 : 2;
      const id = request[position];
      window.studioRequests.push(id);
      const fields = new DataView(request.buffer, request.byteOffset, request.byteLength);
      const command = id === 92
        ? { custom_schema: { index: fields.getUint8(position + 1), length: fields.getUint32(position + 2), offset: fields.getUint32(position + 6) } }
        : id === 93 ? { custom_config: { index: fields.getUint8(position + 1), defaults: false } }
        : id === 130
        ? { lisp_code: { length: fields.getUint32(position + 1), offset: fields.getUint32(position + 5) } }
        : { 0: "firmware_version", 4: "motor_telemetry", 14: "motor_config", 17: "application_config", 47: "setup_telemetry", 62: "can_scan" }[id];
      let payload;
      if (forwarded && request[3] === 9) {
        if (id !== 0) throw new Error("A BMS should only be identified during a motor configuration backup");
        payload = new Uint8Array([0, 8, 0, ...new TextEncoder().encode("SIM-BMS"), 0, ...Array(12).fill(9), 0, 1, 1]);
      } else {
        payload = simulator.request(JSON.stringify(command), forwarded ? request[3] : undefined);
      }
      if (id === 62 && typeof window.canScanCount === "number") {
        window.canScanCount += 1;
        if (window.canScanCount > 1 || window.stableBmsNode) payload = new Uint8Array([...payload, 9]);
      }
      if (id === 17 && typeof window.backupAppReads === "number" && ++window.backupAppReads === 2) {
        payload[payload.length - 1] ^= 1;
      }
      if (id === 17 && forwarded && typeof window.forwardedAppReads === "number" && ++window.forwardedAppReads === 2) {
        payload[payload.length - 1] ^= 1;
      }
      let crc = 0;
      for (const byte of payload) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
      }
      const header = payload.length <= 255 ? [2, payload.length] : [3, payload.length >> 8, payload.length & 255];
      return new Uint8Array([...header, ...payload, crc >> 8, crc & 255, 3]);
    }

    Object.defineProperty(navigator, "serial", { value: { async requestPort() {
      let receive;
      return {
        readable: new ReadableStream({ start(controller) { receive = controller; } }),
        writable: new WritableStream({
          async write(request) {
            const frame = await reply(request);
            for (let offset = 0; offset < frame.length; offset += 11) receive.enqueue(frame.slice(offset, offset + 11));
          },
        }),
        async open() {},
        async close() {},
      };
    } } });

    Object.defineProperty(navigator, "bluetooth", { value: { async requestDevice() {
      const device = new EventTarget();
      const tx = new EventTarget();
      tx.startNotifications = async () => tx;
      const rx = {
        properties: { writeWithoutResponse: true },
        async writeValueWithoutResponse(request) {
          const frame = await reply(request);
          for (let offset = 0; offset < frame.length; offset += 17) {
            tx.value = new DataView(frame.slice(offset, offset + 17).buffer);
            tx.dispatchEvent(new Event("characteristicvaluechanged"));
          }
        },
      };
      device.gatt = {
        connected: false,
        async connect() { this.connected = true; return this; },
        disconnect() { this.connected = false; },
        async getPrimaryService() { return { async getCharacteristic(id) { return id.startsWith("6e400002") ? rx : tx; } }; },
      };
      return device;
    } } });
  });

  await page.goto(origin);
  await navigateView(page, "Configuration");
  await page.getByRole("searchbox", { name: "Search parameters" }).waitFor();
  for (const [mode, source] of [["Web Serial", "Web Serial controller"], ["Bluetooth", "Bluetooth controller"]]) {
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByRole("button", { name: mode, exact: true }).click();
    await page.getByRole("button", { name: "Choose device and read" }).click();
    await page.getByText("SIM-LOCAL", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Telemetry", exact: true }).click();
    await page.getByRole("region", { name: "Live telemetry", exact: true })
      .getByText(source + " · SIM-LOCAL · firmware 8.00", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Start sampling" }).click();
    await page.getByRole("img", { name: /Electrical speed.*Latest: [0-9]+ eRPM/ }).waitFor();
    await page.getByRole("button", { name: "Pause sampling" }).click();
    await navigateView(page, "LispBM");
    const before = await page.evaluate(() => window.studioRequests.filter(id => id === 130).length);
    await page.getByRole("button", { name: "Read stored program" }).click();
    await page.getByRole("button", { name: "Download backup" }).waitFor();
    const after = await page.evaluate(() => window.studioRequests.filter(id => id === 130).length);
    assert.equal(after - before, 4);
    await page.getByRole("button", { name: "Configuration", exact: true }).click();
  }
  await navigateView(page, "Dashboard");
  await page.getByRole("region", { name: "Vehicle speed" }).locator("[data-reading]").waitFor();
  assert.equal(await page.getByRole("slider", { name: "Virtual throttle" }).count(), 0);
  await navigateView(page, "New Device Setup");
  await page.getByRole("button", { name: "Read motor settings" }).click();
  await page.getByRole("button", { name: "Continue to measurements" }).click();
  assert.equal(await page.getByRole("button", { name: "Virtual detection", exact: true }).count(), 0);
  await page.getByLabel("Motor resistance (mΩ)").fill("21");
  await page.getByLabel("Motor inductance (µH)").fill("29");
  await page.getByLabel("Flux linkage (mWb)").fill("5.7");
  await page.getByRole("button", { name: "Preview motor setup" }).click();
  await page.getByText("21 mΩ", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Open configuration review" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Write to simulator" }).count(), 0);
  assert.ok((await page.evaluate(() => window.studioRequests)).every(command => [0, 4, 14, 47, 130].includes(command)));
  await resetDraft(page);
  await page.getByText("No parameter changes.").waitFor();
  await page.evaluate(() => { window.studioRequests.length = 0; });
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("button", { name: "Web Serial", exact: true }).click();
  await page.getByRole("button", { name: "Connect for tools" }).click();
  await page.getByText(/Connected to SIM-LOCAL.*for device tools/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.studioRequests), [0]);
  await navigateView(page, "Device files");
  assert.equal(await page.getByLabel("Virtual SD upload file").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.studioRequests), [0]);
  await page.evaluate(() => { window.backupAppReads = 0; });
  await navigateView(page, "Firmware");
  await page.getByRole("button", { name: "Create controller backup" }).click();
  await page.getByRole("alert").filter({ hasText: "Controller settings changed during backup" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Download controller backup" }).count(), 0);
  assert.equal(await page.evaluate(() => window.backupAppReads), 2);
  await navigateView(page, "Configuration");
  await draftTool(page, "Backups");
  await page.getByText("No backups saved on this device.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close backups" }).click();
  await page.evaluate(() => { delete window.backupAppReads; window.forwardedAppReads = 0; });
  await navigateView(page, "Firmware");
  await page.getByRole("button", { name: "Back up CAN controllers" }).click();
  await page.getByRole("alert").filter({ hasText: /CAN node 7.*Controller settings changed during backup/ }).waitFor();
  assert.equal(await page.evaluate(() => window.forwardedAppReads), 2);
  assert.equal(await page.getByRole("button", { name: "Download controller backup" }).count(), 0);
  await navigateView(page, "Configuration");
  await draftTool(page, "Backups");
  await page.getByText("No backups saved on this device.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close backups" }).click();

  await page.evaluate(() => { delete window.forwardedAppReads; window.canScanCount = 0; });
  await navigateView(page, "Firmware");
  await page.getByRole("button", { name: "Back up CAN controllers" }).click();
  await page.getByRole("alert").filter({ hasText: "The CAN node list changed during backup" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Download controller backup" }).count(), 0);

  await page.evaluate(() => { window.canScanCount = 0; window.stableBmsNode = true; });
  await page.getByRole("button", { name: "Back up CAN controllers" }).click();
  await page.getByRole("status").filter({ hasText: "CAN backup saved for 2 motor controllers. Skipped 1 device" }).waitFor();
  await navigateView(page, "Configuration");
  await draftTool(page, "Backups");
  const saved = page.getByRole("dialog", { name: "Local backups" });
  await saved.getByRole("listitem").nth(3).waitFor();
  assert.equal(await saved.getByRole("listitem").count(), 4);
  assert.deepEqual(errors, []);
  await page.close();
}
