"use client";

import { ArrowDownToLine, PackageOpen, PackagePlus, Play, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { QmlRunner } from "@/components/qml-runner";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type { QmlCommandInvocation, QmlTelemetryContext } from "@/lib/qml-runtime";
import type { PackageSummary, WorkspaceWorker } from "@/lib/workspace";

const fieldExtensions: Record<string, string> = {
  name: "txt", description: "html", description_md: "md", lispData: "lbm",
  qmlFile: "qml", pkgDescQml: "qml", qmlIsFullscreen: "bin",
};

type PackageTab = "inspect" | "build";

export function PackagePanel({ worker, connected, source, onInstall, qmlTelemetry, onQmlAction }: {
  worker: WorkspaceWorker | null;
  connected: boolean;
  source: string;
  onInstall?: (payload: { lispBytes?: Uint8Array; qmlSource?: string; qmlFullscreen?: boolean }) => Promise<void>;
  qmlTelemetry?: QmlTelemetryContext;
  onQmlAction?: (action: QmlCommandInvocation) => Promise<string | void> | string | void;
}) {
  const selector = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<PackageTab>("inspect");
  const [loaded, setLoaded] = useState<{ file: string; summary: PackageSummary; qmlPreview?: string } | null>(null);
  const [showQmlPreview, setShowQmlPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // Package builder state
  const [pkgName, setPkgName] = useState("My Controller Package");
  const [pkgDescription, setPkgDescription] = useState("# Custom package\nBuilt with Controller Studio.");
  const [pkgLisp, setPkgLisp] = useState("(defun main ()\n  (loopwhile t\n    (sleep 0.5)))\n(main)\n");
  const [pkgQml, setPkgQml] = useState("");
  const [pkgFullscreen, setPkgFullscreen] = useState(false);

  useEffect(() => () => { void worker?.call("closePackage", undefined).catch(() => undefined); }, [worker]);

  async function load(file: File) {
    if (!worker) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (file.size > 33 * 1024 * 1024) throw new Error("Choose a package up to 33 MiB");
      const summary = await worker.call("openPackage", { input: new Uint8Array(await file.arrayBuffer()) });
      const qmlBytes = await worker.call("packageField", { name: "qmlFile" }).catch(() => null);
      const qmlPreview = qmlBytes?.length ? new TextDecoder().decode(qmlBytes) : undefined;
      setShowQmlPreview(false);
      setLoaded({ file: file.name, summary, qmlPreview });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  async function exportField(name: string) {
    if (!worker || !loaded) return;
    setBusy(true);
    setError("");
    try {
      const bytes = await worker.call("packageField", { name });
      if (!bytes) throw new Error("That package field is unavailable");
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = loaded.file.replace(/\.vescpkg$/i, "") + "-" + name.replace(/[^a-zA-Z0-9_-]/g, "_") + "." + (fieldExtensions[name] ?? "bin");
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  async function installPackage() {
    if (!worker || !loaded || !onInstall || !connected) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const lispBytes = await worker.call("packageField", { name: "lispData" });
      const qmlBytes = await worker.call("packageField", { name: "qmlFile" });
      const fsBytes = await worker.call("packageField", { name: "qmlIsFullscreen" });
      if (!lispBytes?.length && !qmlBytes?.length) {
        throw new Error("This package does not contain LispBM or QML code to install.");
      }
      const qmlSource = qmlBytes?.length ? new TextDecoder().decode(qmlBytes) : undefined;
      const qmlFullscreen = Boolean(fsBytes?.length && fsBytes[0] !== 0);
      await onInstall({
        lispBytes: lispBytes?.length ? lispBytes : undefined,
        qmlSource,
        qmlFullscreen,
      });
      const installed = [lispBytes?.length ? "LispBM" : "", qmlSource ? "QML UI" : ""].filter(Boolean).join(" & ");
      setNotice(`Installed ${installed} from ${loaded.summary.name ?? loaded.file} to ${source}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  async function buildAndDownload() {
    if (!worker) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const bytes = await worker.call("buildPackage", {
        name: pkgName,
        descriptionMd: pkgDescription,
        lispSource: pkgLisp,
        qmlSource: pkgQml,
        fullscreen: pkgFullscreen,
      });
      const slug = (pkgName.trim() || "package").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "package";
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${slug}.vescpkg`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Built ${slug}.vescpkg (${bytes.length.toLocaleString()} bytes).`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  const fields = loaded ? [...new Map(loaded.summary.fields.map((field) => [field.name, field])).values()] : [];
  const hasInstallableCode = fields.some((f) => f.name === "lispData" || f.name === "qmlFile");

  return (
    <section aria-labelledby="packages-title" className="space-y-4">
      <WorkspaceHeading id="packages-title" title="Packages" description="Inspect, install, and build VESC .vescpkg archives containing LispBM scripts and QML interfaces.">
        <DescribedButton description="Read a local .vescpkg archive. Scripts stay inactive until you explicitly install them." disabled={busy || !worker}
          onClick={() => { setTab("inspect"); selector.current?.click(); }}><PackageOpen aria-hidden="true" />Open package</DescribedButton>
      </WorkspaceHeading>

      <div className="studio-status-bar">
        <span className="studio-status-item">Target <strong>{source}</strong></span>
        <span className="studio-status-item">Status <strong>{connected ? "Connected" : "Offline"}</strong></span>
      </div>

      <div role="tablist" aria-label="Package tools" className="studio-tabs">
        <button type="button" role="tab" aria-selected={tab === "inspect"} className="studio-tab" data-active={tab === "inspect"} onClick={() => setTab("inspect")}>
          Inspect &amp; install
        </button>
        <button type="button" role="tab" aria-selected={tab === "build"} className="studio-tab" data-active={tab === "build"} onClick={() => setTab("build")}>
          Build .vescpkg
        </button>
      </div>

      <input ref={selector} type="file" className="hidden" aria-label="Package file" accept=".vescpkg"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void load(file);
        }} />

      {notice ? <div role="status" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{notice}</div> : null}
      {error ? <div role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null}

      {tab === "inspect" ? (
        loaded ? (
          <div className="rounded-lg border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
              <div className="min-w-0">
                <h2 className="break-all font-semibold">{loaded.summary.name ?? loaded.file}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{loaded.file}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {loaded.qmlPreview ? (
                  <DescribedButton variant="outline" size="sm" description="Run this package's QML UI inside the sandboxed live preview."
                    onClick={() => setShowQmlPreview(v => !v)}>
                    <Play aria-hidden="true" />{showQmlPreview ? "Hide QML preview" : "Preview QML UI"}
                  </DescribedButton>
                ) : null}
                {hasInstallableCode && onInstall ? (
                  <DescribedButton description="Flash this package's LispBM script and/or QML interface to the connected controller."
                    disabled={busy || !connected} onClick={() => void installPackage()}>
                    <Upload aria-hidden="true" />Install to controller
                  </DescribedButton>
                ) : null}
              </div>
            </div>
            {showQmlPreview && loaded.qmlPreview ? (
              <div className="border-b border-border p-4">
                <QmlRunner source={loaded.qmlPreview} telemetry={qmlTelemetry} onExecuteAction={onQmlAction} />
              </div>
            ) : null}
            <ul>
              {fields.map(({ name, bytes }) => (
                <li key={name} className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 last:border-0">
                  <div className="min-w-0">
                    <div className="break-all text-sm font-medium">{name}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">{bytes.toLocaleString()} bytes</div>
                  </div>
                  <DescribedButton description="Download this field as a separate local file." variant="outline" size="sm" disabled={busy} onClick={() => void exportField(name)}>
                    <ArrowDownToLine aria-hidden="true" />Export {name}
                  </DescribedButton>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            Open a <code className="text-foreground">.vescpkg</code> archive to inspect its fields, extract individual scripts, or install it directly onto a connected controller.
          </div>
        )
      ) : (
        <div className="space-y-4 rounded-lg border border-border bg-card p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="pkg-build-name" className="text-xs font-medium">Package name</label>
              <Input id="pkg-build-name" value={pkgName} onChange={e => setPkgName(e.currentTarget.value)} />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={pkgFullscreen} onChange={e => setPkgFullscreen(e.currentTarget.checked)} />
                Fullscreen QML interface
              </label>
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="pkg-build-desc" className="text-xs font-medium">Description (Markdown)</label>
            <textarea id="pkg-build-desc" value={pkgDescription} onChange={e => setPkgDescription(e.currentTarget.value)} rows={3}
              className="w-full rounded-lg border border-input bg-background p-3 font-mono text-xs" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="pkg-build-lisp" className="text-xs font-medium">LispBM source (optional)</label>
            <textarea id="pkg-build-lisp" value={pkgLisp} onChange={e => setPkgLisp(e.currentTarget.value)} rows={6} spellCheck={false}
              className="w-full rounded-lg border border-input bg-background p-3 font-mono text-xs" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="pkg-build-qml" className="text-xs font-medium">QML source (optional)</label>
            <textarea id="pkg-build-qml" value={pkgQml} onChange={e => setPkgQml(e.currentTarget.value)} rows={5} spellCheck={false}
              placeholder="import QtQuick 2.7&#10;Item { }"
              className="w-full rounded-lg border border-input bg-background p-3 font-mono text-xs" />
            <ControlHelp id="pkg-build-help">Compresses fields with standard VESC heatshrink framing compatible with VESC Tool.</ControlHelp>
          </div>
          <DescribedButton disabled={busy || !worker} description="Bundle these fields into a VESC-compatible .vescpkg archive."
            onClick={() => void buildAndDownload()}>
            <PackagePlus aria-hidden="true" />Build &amp; download .vescpkg
          </DescribedButton>
        </div>
      )}
    </section>
  );
}
