import { stat } from "node:fs/promises";
import { platform, release, arch } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { serveStaticExport } from "./static-server.mjs";

const [baseline, candidate, repeatCount = "7"] = process.argv.slice(2);
const repeats = Number(repeatCount);
if (!baseline || !candidate || !Number.isInteger(repeats) || repeats < 1) {
  throw new Error("usage: node scripts/bench-startup.mjs BASELINE_EXPORT CANDIDATE_EXPORT [REPEATS]");
}

const candidates = [
  { build: "studio_baseline", path: resolve(baseline), samples: [] },
  { build: "studio", path: resolve(candidate), samples: [] },
];

async function trial(browser, origin, folder) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block" });
  try {
    const scripts = new Set();
    const errors = [];
    context.on("response", response => {
      const { pathname } = new URL(response.url());
      if (pathname.startsWith("/_next/static/") && pathname.endsWith(".js") && response.ok()) scripts.add(pathname);
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const ready = await page.waitForFunction(() => document.querySelector('[aria-label="Vehicle speed"] [data-reading]') && performance.now());
    const sizes = await Promise.all([...scripts].map(path => stat(resolve(folder, "." + path)).then(file => file.size)));
    const configuration = page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("button", { name: "Configuration", exact: true });
    const openedAt = await configuration.evaluate(button => {
      const start = performance.now();
      button.click();
      return start;
    });
    const editable = await page.waitForFunction(() => document.querySelector('input[aria-label="Search parameters"]:enabled') && performance.now());
    if (errors.length) throw new Error(errors.join("\n"));
    return {
      dashboard_ready_ms: await ready.jsonValue(),
      configuration_open_ms: (await editable.jsonValue()) - openedAt,
      dashboard_js_bytes: sizes.reduce((sum, size) => sum + size, 0),
      dashboard_js_files: sizes.length,
    };
  } finally {
    await context.close();
  }
}

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

const browser = await chromium.launch();
const servers = [];
try {
  for (const candidate of candidates) {
    const server = await serveStaticExport(candidate.path);
    servers.push(server);
    candidate.origin = `http://127.0.0.1:${server.address().port}`;
    await trial(browser, candidate.origin, candidate.path);
  }
  for (let index = 0; index < repeats; index++) {
    const order = index % 2 ? [...candidates].reverse() : candidates;
    for (const candidate of order) candidate.samples.push(await trial(browser, candidate.origin, candidate.path));
  }
  const results = Object.fromEntries(candidates.map(({ build, samples }) => [build, {
    samples, median: Object.fromEntries(Object.keys(samples[0]).map(field => [field, median(samples.map(sample => sample[field]))])),
  }]));
  console.log(JSON.stringify({ platform: `${platform()} ${release()} ${arch()}`, chromium: browser.version(), repeats,
    viewport: "1360x900", fresh_browser_context: true, service_workers: "blocked", results }, null, 2));
} finally {
  await browser.close();
  await Promise.all(servers.map(server => new Promise(resolveClosed => server.close(resolveClosed))));
}
