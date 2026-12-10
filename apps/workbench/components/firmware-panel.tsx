"use client";

import { WorkspaceHeading } from "@/components/workspace-heading";
import { ArrowDownToLine, FileUp, Play } from "lucide-react";
import { useRef, useState } from "react";

import { DescribedButton } from "@/components/control-help";
import type { FirmwareFormat, FirmwareSimulation, FirmwareSummary, WorkspaceWorker } from "@/lib/workspace";

type Selection = { file: File; format: FirmwareFormat; summary: FirmwareSummary };

const formats = [
  { value: "bin", name: "Raw BIN", meaning: "Application bytes without address records or a staging header." },
  { value: "hex", name: "Intel HEX", meaning: "Addressed records with checksums. Gaps in the address span are filled with erased flash bytes when staged." },
  { value: "staged", name: "Staged application", meaning: "An application image with a staging header that declares length, encoding and checksum." },
] as const;

export function FirmwarePanel({ worker }: { worker: WorkspaceWorker | null }) {
  const selector = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [simulation, setSimulation] = useState<FirmwareSimulation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function inspect(file: File, format: FirmwareFormat) {
    if (!worker) return;
    setBusy(true);
    setError("");
    setSelection(null);
    setSimulation(null);
    try {
      if (file.size > 24 * 1024 * 1024) throw new Error("Firmware file exceeds 24 MiB");
      const summary = await worker.call("inspectFirmware", { input: new Uint8Array(await file.arrayBuffer()), format });
      setSelection({ file, format, summary });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      // Keep the selected file available so the user can correct its format.
      setSelection({ file, format, summary: { image_bytes: 0, base_address: null, segment_count: null,
        entry_address: null, staged_encoding: null, staged_crc: null } });
    } finally { setBusy(false); }
  }

  async function exportImage() {
    if (!worker || !selection) return;
    setBusy(true);
    setError("");
    try {
      const bytes = await worker.call("stageFirmware", { input: new Uint8Array(await selection.file.arrayBuffer()), format: selection.format });
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = selection.file.name.replace(/\.[^.]+$/, "") + ".staged.bin";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  async function simulate() {
    if (!worker || !selection) return;
    setBusy(true);
    setError("");
    setSimulation(null);
    try {
      setSimulation(await worker.call("simulateFirmware", { input: new Uint8Array(await selection.file.arrayBuffer()), format: selection.format }));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  const summary = selection?.summary;
  return (
    <section aria-labelledby="firmware-title" className="space-y-4">
      <WorkspaceHeading id="firmware-title" title="Firmware files" description="Inspect an application image, export it for staging, or verify its transfer in the simulator.">
        <DescribedButton description="Load a local BIN, Intel HEX or staged application image." disabled={busy || !worker}
          onClick={() => selector.current?.click()}><FileUp aria-hidden="true" />Open firmware image</DescribedButton>
      </WorkspaceHeading>
      <input ref={selector} type="file" className="hidden" aria-label="Firmware image file" accept=".bin,.hex"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void inspect(file, /\.hex$/i.test(file.name) ? "hex" : /\.staged\.bin$/i.test(file.name) ? "staged" : "bin");
        }} />
      {error ? <div role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null}
      {busy ? <p role="status" className="text-sm text-muted-foreground">Processing firmware image…</p> : null}
      {selection ? (
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-all font-semibold">{selection.file.name}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{selection.file.size.toLocaleString()} file bytes</p>
            </div>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">Image format
              <select value={selection.format} aria-describedby="firmware-format-help" className="h-9 max-w-full rounded-md border border-border px-2 text-foreground" disabled={busy}
                onChange={(event) => void inspect(selection.file, event.currentTarget.value as FirmwareFormat)}>
                {formats.map(({ value, name }) => <option key={value} value={value}>{name}</option>)}
              </select>
            </label>
          </div>
          <dl id="firmware-format-help" className="mt-3 grid gap-2 text-xs leading-relaxed sm:grid-cols-3">
            {formats.map(({ value, name, meaning }) => <div key={value}>
              <dt className="font-medium">{name}</dt>
              <dd className="text-muted-foreground">{meaning}</dd>
            </div>)}
          </dl>
          {summary?.image_bytes ? (
            <dl className="my-4 grid grid-cols-2 gap-3 rounded-lg bg-muted p-3 text-sm md:grid-cols-4">
              <div><dt className="text-xs text-muted-foreground">Application size</dt><dd className="mt-1 tabular-nums">{summary.image_bytes.toLocaleString()} bytes</dd></div>
              {summary.base_address !== null ? <div><dt className="text-xs text-muted-foreground">Base address</dt><dd className="mt-1 font-mono">{hex(summary.base_address)}</dd></div> : null}
              {summary.segment_count !== null ? <div><dt className="text-xs text-muted-foreground">Segments</dt><dd className="mt-1">{summary.segment_count}</dd></div> : null}
              {summary.entry_address !== null ? <div><dt className="text-xs text-muted-foreground">Entry address</dt><dd className="mt-1 font-mono">{hex(summary.entry_address)}</dd></div> : null}
              {summary.staged_encoding ? <div><dt className="text-xs text-muted-foreground">Staging encoding</dt><dd className="mt-1">{summary.staged_encoding === "heatshrink" ? "Heatshrink" : "Raw"}</dd></div> : null}
              {summary.staged_crc !== null ? <div><dt className="text-xs text-muted-foreground">Verified CRC</dt><dd className="mt-1 font-mono">{hex(summary.staged_crc, 4)}</dd></div> : null}
            </dl>
          ) : null}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <DescribedButton description="Download a local file with the staging header and checksum. Board compatibility needs separate verification."
              variant="outline" disabled={busy || !summary?.image_bytes} onClick={() => void exportImage()}>
              <ArrowDownToLine aria-hidden="true" />Export staged image
            </DescribedButton>
            <DescribedButton description="Run erase, transfer and image verification against the virtual bootloader. Connected hardware stays read-only."
              disabled={busy || !summary?.image_bytes} onClick={() => void simulate()}>
              <Play aria-hidden="true" />Simulate update
            </DescribedButton>
          </div>
          {simulation ? <p role="status" className="mt-4 rounded-lg bg-accent p-3 text-sm text-accent-foreground">
            Virtual bootloader verified {simulation.verified_bytes.toLocaleString()} application bytes after {simulation.chunk_requests.toLocaleString()} write requests.
          </p> : null}
        </div>
      ) : null}
    </section>
  );
}

function hex(value: number, width = 8) { return "0x" + value.toString(16).toUpperCase().padStart(width, "0"); }
