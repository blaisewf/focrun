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

  // 1. Verify production default launch (disconnected, zero simulation chrome)
  await testProductionLaunch(browser, origin);

  // 2. Verify full end-to-end real-device protocol suite via ?testbench=1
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

  await page.goto(origin + "/?testbench=1");
  assert.equal(await page.title(), "Controller Studio");
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();

  const speed = page.getByRole("region", { name: "Vehicle speed" });
  const amps = page.getByRole("region", { name: "Battery current" });
  const power = page.getByRole("region", { name: "Battery power" });
  const consumption = page.getByRole("region", { name: "Live consumption" });
  const trace = page.locator("figure[aria-label='Current history']");
  await speed.locator("[data-reading]").waitFor();
  await page.getByRole("status").filter({ hasText: /^Live$/ }).waitFor();
  await amps.locator("[data-reading]").waitFor();
  await power.locator("[data-reading-power]").waitFor();
  await consumption.locator("[data-reading]").waitFor();
  await trace.locator("svg polyline").waitFor();

  // Units & dashboard pause persistence across navigation (sidebar stays mounted)
  await page.getByRole("radio", { name: "mph" }).press("Space");
  await speed.getByText("mph", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Pause" }).click();
  const originalSidebar = await page.getByRole("complementary", { name: "Studio sidebar" }).elementHandle();
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await navigateView(page, "App settings");
  await page.getByRole("heading", { name: "App settings", exact: true }).waitFor();
  assert.equal(await page.getByLabel("Speed and distance units").inputValue(), "imperial");
  await page.getByLabel("Dashboard refresh interval").selectOption("500");
  await page.getByLabel("Speed and distance units").selectOption("metric");
  await navigateView(page, "Dashboard");
  await page.getByRole("button", { name: "Resume" }).waitFor();
  assert.equal(await originalSidebar.evaluate(element => element === document.querySelector(".studio-sidebar")), true);
  assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
  await speed.getByText("km/h", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Resume" }).click();

  // New Device Setup wizard with real FOC detection (R/L + Flux + Hall) + Write to controller
  await navigateView(page, "New Device Setup");
  const setupDialog = page.getByRole("dialog", { name: "New Device Setup", exact: true });
  await setupDialog.waitFor();
  assert.equal(await setupDialog.locator("[aria-current='step']").getByText("Connection", { exact: true }).count(), 1);
  await setupDialog.getByRole("button", { name: "Change connection", exact: true }).click();
  const setupConnection = page.getByRole("dialog", { name: "Connect controller", exact: true });
  await setupConnection.waitFor();
  await page.keyboard.press("Escape");
  await setupConnection.waitFor({ state: "hidden" });
  await setupDialog.waitFor();
  await page.getByRole("button", { name: "Read motor settings" }).click();
  await page.getByLabel("Rolling wheel diameter (mm)").fill("120");
  await page.getByLabel("Motor revolutions per wheel revolution").fill("1");
  await page.getByLabel("Battery cells in series").fill("12");
  await page.getByRole("button", { name: "Continue to measurements" }).click();
  assert.equal(await page.getByRole("button", { name: "Run FOC R/L & flux detection" }).isDisabled(), true);
  await page.getByLabel("Wheel / motor is clear to spin safely").check();
  await page.getByRole("button", { name: "Detect Hall sensors" }).click();
  await page.getByText(/Hall table \(OK\):/).waitFor();
  await page.getByRole("button", { name: "Run FOC R/L & flux detection" }).click();
  await page.getByRole("heading", { name: "Review", exact: true }).waitFor();
  await page.getByText("16.4 mΩ", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Open configuration review" }).click();
  await setupDialog.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByRole("button", { name: "Write to controller" }).click();
  await page.getByText("Controller acknowledged the write and readback verified.").waitFor();
  await page.getByText("No parameter changes.").waitFor();

  // Pause dashboard and inspect Configuration layout, corners, branding, focus ring & search
  await navigateView(page, "Dashboard");
  await page.getByRole("button", { name: "Pause" }).click();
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
  const firmwareNav = desktopNav.getByRole("button", { name: "Firmware", exact: true });
  await firmwareNav.press("Enter");
  const firmwareMain = page.getByRole("main", { name: "Firmware" });
  await firmwareMain.waitFor();
  assert.deepEqual(await firmwareMain.evaluate(element => [element === document.activeElement, getComputedStyle(element).outlineStyle]), [true, "none"]);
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

  // Parameter groups, search, edit, XML export, vehicle profiles
  const groups = page.getByRole("navigation", { name: "Parameter groups" });
  await groups.getByRole("button", { name: "FOC", exact: true }).click();
  const sections = page.getByRole("navigation", { name: "FOC parameter sections" });
  const jump = sections.getByRole("button").nth(1);
  const control = await jump.getAttribute("aria-controls");
  await jump.click();
  const openedSection = page.locator("#" + control);
  assert.equal(await openedSection.evaluate(node => node.open && node.querySelector("summary") === document.activeElement), true);
  await groups.getByRole("button", { name: "General", exact: true }).click();
  await search.fill("l_current_max");
  const field = page.getByRole("spinbutton", { name: "Motor Current Max", exact: true });
  await field.fill("37");
  await field.press("Enter");
  await page.getByRole("button", { name: "Review changes 1" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await page.getByText("37 A", { exact: true }).waitFor();

  const [download] = await Promise.all([page.waitForEvent("download"), draftTool(page, "Export XML")]);
  assert.match(await readFile(await download.path(), "utf8"), /<l_current_max>37<\/l_current_max>/);

  await draftTool(page, "Profiles");
  await page.getByRole("dialog", { name: "Vehicle profiles" }).waitFor();
  await page.getByLabel("New profile name").fill("Bench vehicle");
  await page.getByRole("button", { name: "Save motor draft as profile" }).click();
  await page.getByRole("heading", { name: "Bench vehicle" }).waitFor();
  await page.getByRole("button", { name: "Close profiles" }).click();

  // Write edited setting to controller and confirm baseline backup + readback
  await page.getByRole("button", { name: "Write to controller" }).click();
  await page.getByText("Controller acknowledged the write and readback verified.").waitFor();
  await page.getByText("No parameter changes.").waitFor();

  // Unmapped XML fields block writes until cleared
  await page.getByLabel("Import XML file").setInputFiles({
    name: "extra.xml", mimeType: "application/xml",
    buffer: Buffer.from("<MCConfiguration><retained_vendor_field>value to preserve</retained_vendor_field></MCConfiguration>"),
  });
  await page.getByText("value to preserve", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Write to controller" }).isDisabled(), true);
  await resetDraft(page);

  // Custom configuration read & verified write
  await page.getByLabel("Custom device configuration").selectOption("0");
  await page.getByText("Custom configuration 1", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Motor", exact: true }).click();

  // Setup & tools: Battery, Drivetrain, Motor comparison, and NRF remote pairing
  await navigateView(page, "Setup & tools");
  await page.getByLabel("Cells in series").fill("12");
  await page.getByRole("button", { name: "Calculate cutoff" }).click();
  await page.getByText("40.8 V", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Motor comparison" }).click();
  await page.getByRole("button", { name: "Compare motors" }).click();
  await page.getByRole("heading", { name: "Motor A" }).waitFor();
  await page.getByRole("tab", { name: "NRF remote pairing" }).click();
  await page.getByRole("button", { name: "Start NRF pairing" }).click();
  await page.getByText(/NRF pairing started on controller/).waitFor();

  // Telemetry: Live plots, Recording, Armed Motor controls + E-Stop, Sampled data & FFT
  await navigateView(page, "Telemetry");
  await page.getByRole("button", { name: "Start sampling" }).click();
  await page.getByRole("img", { name: /Electrical speed.*Latest: [0-9]+ eRPM/ }).waitFor();
  await page.getByRole("button", { name: "Pause sampling" }).click();
  await page.getByRole("button", { name: "Record CSV" }).click();
  await page.getByRole("img", { name: /Electrical speed.*Latest: [0-9]+ eRPM/ }).waitFor();
  await page.getByRole("button", { name: "Stop recording" }).click();
  await page.getByText("Recording saved in Logs.").waitFor();

  await page.getByRole("tab", { name: "Motor controls" }).click();
  assert.equal(await page.getByRole("button", { name: "Send command" }).isDisabled(), true);
  await page.getByLabel(/Arm live motor output/i).check();
  await page.getByLabel("Target value").fill("9000");
  await page.getByRole("button", { name: "Send command" }).click();
  await page.getByText(/Sent rpm command \(9000\)/).waitFor();
  await page.getByRole("button", { name: "E-Stop", exact: true }).click();
  await page.getByText(/Emergency stop sent/).waitFor();

  await page.getByRole("tab", { name: "Sampled data & FFT" }).click();
  await page.getByRole("button", { name: "Capture phase samples" }).click();
  await page.getByText(/Captured 256 phase samples/).waitFor();
  await page.getByRole("img", { name: "Sampled phase waveform" }).waitFor();
  await page.getByRole("img", { name: "FFT magnitude spectrum" }).waitFor();

  // Diagnostics: BMS, IMU, Stats, GNSS, PPM/ADC range capture
  await navigateView(page, "Diagnostics");
  await page.getByRole("button", { name: "Read snapshot" }).click();
  await page.getByText(/Spread 12\.0 mV/).waitFor();
  await page.getByRole("button", { name: "Toggle charge allowed" }).click();
  await page.getByText("Charge Disabled", { exact: true }).waitFor();

  await page.getByRole("tab", { name: "IMU" }).click();
  await page.getByRole("button", { name: "Read snapshot" }).click();
  await page.getByRole("img", { name: /IMU attitude roll/ }).waitFor();
  await page.getByLabel("Reference yaw (°)").fill("30");
  await page.getByRole("button", { name: "Calibrate IMU" }).click();
  await page.getByText("30 °", { exact: true }).waitFor();

  await page.getByRole("tab", { name: "Ride stats" }).click();
  await page.getByRole("button", { name: "Reset statistics" }).click();
  await page.getByText("Reset controller ride statistics.").waitFor();

  await navigateView(page, "Configuration");
  await page.getByRole("button", { name: "Application", exact: true }).click();
  await navigateView(page, "Diagnostics");
  await page.getByRole("tab", { name: "PPM input" }).click();
  await page.getByRole("button", { name: "Start range capture" }).click();
  const capture = page.getByRole("region", { name: "Input endpoint calibration" });
  await capture.getByText("1.05 ms", { exact: true }).waitFor();
  await capture.getByText("1.95 ms", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Stop monitoring" }).click();
  await page.getByRole("button", { name: "Use midpoint" }).click();
  await page.getByRole("button", { name: "Review input mapping" }).click();
  await page.getByRole("heading", { name: "Change review" }).waitFor();
  await resetDraft(page);

  // Terminal
  await navigateView(page, "Terminal");
  await page.getByRole("heading", { name: "VESC terminal", exact: true }).waitFor();
  await page.getByRole("button", { name: "hw_status", exact: true }).click();
  await page.getByText(/Hardware: SIM-LOCAL/).waitFor();
  await page.getByLabel("Terminal command", { exact: true }).fill("ping");
  await page.getByRole("button", { name: "Send command" }).click();
  await page.getByText(/pong \(SIM-LOCAL/).waitFor();

  // Firmware: Flash to controller (confirmation + transfer) & Backups
  await navigateView(page, "Firmware");
  await page.getByLabel("Firmware image file").setInputFiles({
    name: "sample.hex", mimeType: "text/plain", buffer: Buffer.from(":020010001122BB\n:00000001FF\n"),
  });
  await page.getByText("0x00000010", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Flash firmware to controller" }).click();
  const flashModal = page.getByRole("dialog", { name: "Flash firmware to controller?" });
  await flashModal.getByRole("button", { name: "Erase & flash now" }).click();
  await page.getByText(/Flashed .* staged bytes \(1 chunks\) and triggered bootloader reboot/).waitFor();

  await page.getByRole("button", { name: "Create controller backup" }).click();
  await page.getByText("Verified controller backup saved on this device.", { exact: true }).waitFor();
  const [backupFile] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Download controller backup" }).click(),
  ]);
  const controllerBackup = JSON.parse(await readFile(await backupFile.path(), "utf8"));
  assert.equal(controllerBackup.version, 1);
  assert.deepEqual(controllerBackup.configurations.map(item => item.kind), ["motor", "application", "custom"]);

  await page.getByRole("button", { name: "Back up CAN controllers" }).click();
  await page.getByRole("status").filter({ hasText: "CAN backup saved for 2 motor controllers" }).waitFor();

  // CAN bus: Node discovery + CAN analyzer & DBC + COMM_CAN_FWD_FRAME transmit
  await navigateView(page, "CAN bus");
  await page.getByRole("button", { name: "Scan CAN bus" }).click();
  await page.getByRole("button", { name: "Read CAN node 7" }).click();
  await page.getByText("SIM-CAN", { exact: true }).first().waitFor();
  assert.equal(await page.getByLabel("Firmware schema").inputValue(), "3.55");
  await navigateView(page, "CAN bus");
  await page.getByRole("button", { name: "Return to direct controller" }).click();
  await page.getByText("SIM-LOCAL", { exact: true }).first().waitFor();
  await navigateView(page, "CAN bus");
  await page.getByRole("tab", { name: "CAN analyzer & DBC" }).click();
  await page.getByLabel("DBC file").setInputFiles({
    name: "pack.dbc",
    mimeType: "text/plain",
    buffer: Buffer.from("BO_ 256 BATTERY_PACK: 4 BMS\n SG_ PackVoltage : 0|16@1+ (0.01,0) [0|655.35] \"V\" Vector__XXX\n"),
  });
  await page.getByText(/Loaded pack\.dbc · 1 message definitions/).waitFor();
  await page.getByLabel("Frame ID").fill("0x100");
  await page.getByLabel("Payload bytes (hex)").fill("50 14 00 00");
  await page.getByLabel("Extended 29-bit CAN ID").uncheck();
  await page.getByRole("button", { name: "Decode frame" }).click();
  await page.getByText("DBC message: BATTERY_PACK").waitFor();
  await page.getByText("52 V", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Transmit on bus" }).click();
  await page.getByText(/Transmitted CAN frame 0x100/).waitFor();

  // LispBM: Read stored program, VM stats, REPL, Upload to controller
  await navigateView(page, "LispBM");
  await page.getByRole("button", { name: "Read program" }).click();
  await page.getByRole("button", { name: "Download backup" }).waitFor();
  await page.getByRole("button", { name: "Read VM stats" }).click();
  await page.getByRole("heading", { name: "LispBM VM statistics" }).waitFor();
  await page.getByLabel("LispBM REPL expression").fill("(+ 20 22)");
  await page.getByRole("button", { name: "Evaluate" }).click();
  await page.getByText("> 42", { exact: true }).waitFor();
  await page.getByLabel("LispBM source").fill("(define vt_test 99)\n(+ vt_test 1)\n");
  await page.getByRole("button", { name: "Upload to controller" }).click();
  await page.getByText("Uploaded LispBM source to controller.").waitFor();

  // Device files: Browse, Download, Create folder, Upload with readback, Delete, Analyze CSV
  await navigateView(page, "Device files");
  await page.getByRole("button", { name: "Read SD card" }).click();
  await page.getByRole("button", { name: "Open logs", exact: true }).click();
  await page.getByText("empty.csv", { exact: true }).waitFor();
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page.getByLabel("Folder name").fill("Test upload");
  await page.getByRole("button", { name: "Create folder", exact: true }).click();
  await page.getByRole("button", { name: "Open Test upload", exact: true }).click();
  await page.getByRole("heading", { name: "/logs/Test upload", exact: true }).waitFor();
  const uploadFixture = Buffer.from(Array.from({ length: 1427 }, (_, index) => index % 251));
  await page.getByLabel("SD upload file").setInputFiles({
    name: "upload.bin", mimeType: "application/octet-stream", buffer: uploadFixture,
  });
  await page.getByRole("dialog", { name: "Upload to SD card?" }).getByRole("button", { name: "Upload file", exact: true }).click();
  await page.getByText("Uploaded upload.bin and verified contents.", { exact: true }).waitFor();
  const [verifiedDownload] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Download upload.bin" }).click(),
  ]);
  assert.deepEqual(await readFile(await verifiedDownload.path()), uploadFixture);
  await page.getByRole("button", { name: "Up", exact: true }).click();
  await page.getByRole("button", { name: "Delete Test upload", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete Test upload?" }).getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByText("Deleted Test upload.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Analyze session.csv" }).click();
  await page.getByRole("heading", { name: "session.csv" }).waitFor();

  // Logs: Range scrubbing + saved telemetry recording
  await page.getByLabel("CSV log file").setInputFiles({
    name: "ride.csv", mimeType: "text/csv", buffer: Buffer.from("ms_today;input_voltage;erpm;\n0;52.4;100;\n1000;52.8;200;\n"),
  });
  await page.getByRole("img", { name: /Input voltage trace. Latest value 52.8/ }).waitFor();
  await page.getByText("Playback range", { exact: true }).click();
  await page.getByLabel("Start time (s)").fill("1");
  await page.getByRole("button", { name: "Apply range", exact: true }).click();
  await page.getByRole("button", { name: "Show full log", exact: true }).click();

  // Packages: Build .vescpkg, Open & Install to controller, Device QML read & upload
  await navigateView(page, "Packages");
  await page.getByRole("tab", { name: "Build .vescpkg" }).click();
  const [builtPkg] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Build & download .vescpkg" }).click(),
  ]);
  assert.equal(builtPkg.suggestedFilename(), "my-controller-package.vescpkg");
  const builtBytes = await readFile(await builtPkg.path());
  await page.getByRole("tab", { name: "Inspect & install" }).click();
  await page.getByLabel("Package file").setInputFiles({
    name: "built.vescpkg", mimeType: "application/octet-stream", buffer: builtBytes,
  });
  await page.getByRole("heading", { name: "My Controller Package" }).waitFor();
  await page.getByRole("button", { name: "Install to controller" }).click();
  await page.getByText(/Installed LispBM from My Controller Package/).waitFor();

  await page.getByLabel("Advertised QML slot").selectOption("application");
  await page.getByRole("button", { name: "Read QML source" }).click();
  await page.getByText(/Application interface source is ready/).waitFor();
  await page.getByRole("button", { name: "Upload QML" }).click();
  await page.getByText("Uploaded QML interface to controller.").waitFor();

  // Disconnect cleanly
  await page.getByRole("complementary").getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.getByText("Controller disconnected.").waitFor();

  // App settings reset
  await navigateView(page, "App settings");
  await page.getByRole("button", { name: "Reset app preferences" }).click();
  assert.equal(await page.getByLabel("Dashboard refresh interval").inputValue(), "100");
  assert.deepEqual(errors, []);
  assert.deepEqual([...routes], [origin]);

  // 3. Offline backup import + legacy recovery + custom draft restore
  await testFirmwareBackupImport(browser, origin, controllerBackup);

  // 4. Mocked Web Serial & Web Bluetooth real-wire transport tests
  await testBrowserTransports(browser, origin);

  console.log("Static export passed production disconnected launch, real-device FOC setup, verified config writes, firmware flash, CAN/DBC, SD files, LispBM, packages/QML, offline backups, and Web Serial/BLE.");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}

async function testProductionLaunch(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  await page.getByRole("status").filter({ hasText: "No controller connected" }).waitFor();
  assert.equal(await page.getByText("Demo controller").count(), 0);
  assert.equal(await page.getByText("Virtual throttle").count(), 0);
  assert.equal(await page.getByText("Simulator parked").count(), 0);
  await page.setViewportSize({ width: 320, height: 850 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(errors, []);
  await page.close();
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
    const [customXml] = await Promise.all([page.waitForEvent("download"), draftTool(page, "Export XML")]);
    assert.equal(await readFile(await customXml.path(), "utf8"), archive.configurations[2].xml);
  } finally {
    await context.close();
  }
}

async function testBrowserTransports(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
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
      const lengthOffset = request[0] === 2 ? 2 : 3;
      const payloadLen = request[0] === 2 ? request[1] : (request[1] << 8) | request[2];
      const reqPayload = request.slice(lengthOffset, lengthOffset + payloadLen);
      const forwarded = reqPayload[0] === 34;
      const id = forwarded ? reqPayload[2] : reqPayload[0];
      window.studioRequests.push(id);

      let payload;
      if (forwarded && reqPayload[1] === 9) {
        if (id !== 0) throw new Error("A BMS should only be identified during a motor configuration backup");
        payload = new Uint8Array([0, 8, 0, ...new TextEncoder().encode("SIM-BMS"), 0, ...Array(12).fill(9), 0, 1, 1]);
      } else {
        payload = simulator.exchange_raw(reqPayload, id);
      }
      if (!payload) return null;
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
            if (!frame) return;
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
      let rxBuffer = new Uint8Array(0);
      const rx = {
        properties: { writeWithoutResponse: true },
        async writeValueWithoutResponse(chunk) {
          const incoming = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          const merged = new Uint8Array(rxBuffer.length + incoming.length);
          merged.set(rxBuffer);
          merged.set(incoming, rxBuffer.length);
          rxBuffer = merged;
          if (rxBuffer.length < 6) return;
          const headerLen = rxBuffer[0] === 2 ? 2 : 3;
          const payloadLen = rxBuffer[0] === 2 ? rxBuffer[1] : (rxBuffer[1] << 8) | rxBuffer[2];
          const frameLen = headerLen + payloadLen + 3;
          if (rxBuffer.length < frameLen) return;
          const request = rxBuffer.slice(0, frameLen);
          rxBuffer = rxBuffer.slice(frameLen);
          const frame = await reply(request);
          if (!frame) return;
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
  for (const [mode, source] of [["Web Serial", "Web Serial controller"], ["Bluetooth BLE", "Bluetooth controller"]]) {
    await page.getByRole("complementary").getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByRole("button", { name: mode, exact: true }).click();
    await page.getByRole("button", { name: "Choose device and connect" }).click();
    await page.getByText("SIM-LOCAL", { exact: true }).first().waitFor();
    await navigateView(page, "Telemetry");
    await page.getByRole("region", { name: "Live telemetry" }).getByText(source + " · SIM-LOCAL · firmware 8.00", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Start sampling" }).click();
    await page.getByRole("img", { name: /Electrical speed.*Latest: [0-9]+ eRPM/ }).waitFor();
    await page.getByRole("button", { name: "Pause sampling" }).click();
    await navigateView(page, "LispBM");
    const before = await page.evaluate(() => window.studioRequests.filter(id => id === 130).length);
    await page.getByRole("button", { name: "Read program" }).click();
    await page.getByRole("button", { name: "Download backup" }).waitFor();
    const after = await page.evaluate(() => window.studioRequests.filter(id => id === 130).length);
    assert.equal(after - before, 4);
    await navigateView(page, "Configuration");
  }

  // Verify real config write over Web Bluetooth!
  const search = page.getByRole("searchbox", { name: "Search parameters" });
  await search.fill("l_current_max");
  const field = page.getByRole("spinbutton", { name: "Motor Current Max", exact: true });
  await field.fill("41");
  await field.press("Enter");
  await page.getByRole("button", { name: "Review changes 1" }).click();
  await page.getByRole("button", { name: "Write to controller" }).click();
  await page.getByText("Controller acknowledged the write and readback verified.").waitFor();

  // Verify backup change detection & multi-node CAN backup skipping BMS
  await page.evaluate(() => { window.backupAppReads = 0; });
  await navigateView(page, "Firmware");
  await page.getByRole("button", { name: "Create controller backup" }).click();
  await page.getByRole("alert").filter({ hasText: "Controller settings changed during backup" }).waitFor();

  await page.evaluate(() => { delete window.backupAppReads; window.canScanCount = 0; window.stableBmsNode = true; });
  await page.getByRole("button", { name: "Back up CAN controllers" }).click();
  await page.getByRole("status").filter({ hasText: "CAN backup saved for 2 motor controllers. Skipped 1 device" }).waitFor();

  assert.deepEqual(errors, []);
  await page.close();
}
