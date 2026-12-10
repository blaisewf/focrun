"use client";

import { WorkspaceHeading } from "@/components/workspace-heading";
import { ArrowDownToLine, PackageOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { DescribedButton } from "@/components/control-help";
import type { PackageSummary, WorkspaceWorker } from "@/lib/workspace";

const fieldExtensions: Record<string, string> = {
  name: "txt", description: "html", description_md: "md", lispData: "lbm",
  qmlFile: "qml", pkgDescQml: "qml", qmlIsFullscreen: "bin",
};

export function PackagePanel({ worker }: { worker: WorkspaceWorker | null }) {
  const selector = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<{ file: string; summary: PackageSummary } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => () => { void worker?.call("closePackage", undefined).catch(() => undefined); }, [worker]);

  async function load(file: File) {
    if (!worker) return;
    setBusy(true);
    setError("");
    try {
      if (file.size > 33 * 1024 * 1024) throw new Error("Choose a package up to 33 MiB");
      const summary = await worker.call("openPackage", { input: new Uint8Array(await file.arrayBuffer()) });
      setLoaded({ file: file.name, summary });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  async function exportField(name: string) {
    if (!worker || !loaded) return;
    setBusy(true);
    try {
      const bytes = await worker.call("packageField", { name });
      if (!bytes) throw new Error("That package field is unavailable");
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = loaded.file.replace(/\.vescpkg$/i, "") + "-" + name.replace(/[^a-zA-Z0-9_-]/g, "_") + "." + (fieldExtensions[name] ?? "bin");
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  const fields = loaded ? [...new Map(loaded.summary.fields.map((field) => [field.name, field])).values()] : [];
  return (
    <section aria-labelledby="packages-title" className="space-y-4">
      <WorkspaceHeading id="packages-title" title="Packages" description="Inspect package metadata and extract individual files for local use.">
        <DescribedButton description="Read a local .vescpkg archive. Its scripts stay inactive." disabled={busy || !worker}
          onClick={() => selector.current?.click()}><PackageOpen aria-hidden="true" />Open package</DescribedButton>
      </WorkspaceHeading>
      <input ref={selector} type="file" className="hidden" aria-label="Package file" accept=".vescpkg"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void load(file);
        }} />
      {error ? <div role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null}
      {loaded ? (
        <div className="rounded-xl border border-border bg-card">
          <div className="border-b border-border p-4">
            <h2 className="break-all font-semibold">{loaded.summary.name ?? loaded.file}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{loaded.file}</p>
          </div>
          <ul>
            {fields.map(({ name, bytes }) => (
              <li key={name} className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 last:border-0">
                <div className="min-w-0">
                  <div className="break-all text-sm font-medium">{name}</div>
                  <div className="mt-1 text-xs text-muted-foreground">{bytes.toLocaleString()} bytes</div>
                </div>
                <DescribedButton description="Download this field as a separate local file." className="h-auto min-h-8 whitespace-normal text-left" variant="outline" size="sm" disabled={busy} onClick={() => void exportField(name)}>
                  <ArrowDownToLine aria-hidden="true" />Export {name}
                </DescribedButton>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
