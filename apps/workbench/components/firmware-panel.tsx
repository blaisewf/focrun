"use client";

import { ArrowDownToLine, FileUp, ShieldAlert, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type { FirmwareFormat, FirmwareSummary, WorkspaceWorker } from "@/lib/workspace";

type Selection = { file: File; format: FirmwareFormat; summary: FirmwareSummary };

const formats = [
  { value: "bin", name: "Raw BIN", meaning: "Application bytes without address records or staging header." },
  { value: "hex", name: "Intel HEX", meaning: "Addressed records with checksums; gaps are filled with erased flash." },
  { value: "staged", name: "Staged application", meaning: "Image with VESC staging header (length, encoding, CRC)." },
] as const;

export function FirmwarePanel({ worker, connected, source, onFlash }: {
  worker: WorkspaceWorker | null;
  connected: boolean;
  source: string;
  onFlash?: (input: Uint8Array, format: FirmwareFormat, signal: AbortSignal, onProgress: (written: number, total: number, phase: string) => void) => Promise<{ stagedBytes: number; chunkRequests: number }>;
}) {
  const selector = useRef<HTMLInputElement>(null);
  const flashAbort = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [confirmFlash, setConfirmFlash] = useState(false);
  const [progress, setProgress] = useState<{ written: number; total: number; phase: string } | null>(null);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => () => { flashAbort.current?.abort(); }, []);

  async function inspect(file: File, format: FirmwareFormat) {
    if (!worker) return;
    setBusy(true);
    setError("");
    setResult("");
    setSelection(null);
    try {
      if (file.size > 24 * 1024 * 1024) throw new Error("Firmware file exceeds 24 MiB");
      const summary = await worker.call("inspectFirmware", { input: new Uint8Array(await file.arrayBuffer()), format });
      setSelection({ file, format, summary });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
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

  async function executeFlash() {
    if (!selection || !onFlash || !connected) return;
    setConfirmFlash(false);
    setBusy(true);
    setError("");
    setResult("");
    const controller = new AbortController();
    flashAbort.current = controller;
    try {
      const bytes = new Uint8Array(await selection.file.arrayBuffer());
      const outcome = await onFlash(bytes, selection.format, controller.signal, (written, total, phase) => {
        setProgress({ written, total, phase });
      });
      setResult(`Flashed ${outcome.stagedBytes.toLocaleString()} staged bytes (${outcome.chunkRequests.toLocaleString()} chunks) and triggered bootloader reboot. Reconnect once the controller finishes rebooting.`);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      flashAbort.current = null;
      setProgress(null);
      setBusy(false);
    }
  }

  const summary = selection?.summary;
  return (
    <section aria-labelledby="firmware-title" className="space-y-4">
      <WorkspaceHeading id="firmware-title" title="Firmware" description="Inspect application images, export staged binaries, and flash connected controllers.">
        <Button type="button" disabled={busy || !worker} onClick={() => selector.current?.click()}>
          <FileUp aria-hidden="true" />Open firmware image
        </Button>
      </WorkspaceHeading>
      <input ref={selector} type="file" className="hidden" aria-label="Firmware image file" accept=".bin,.hex"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void inspect(file, /\.hex$/i.test(file.name) ? "hex" : /\.staged\.bin$/i.test(file.name) ? "staged" : "bin");
        }} />
      {error ? <div role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null}
      {result ? <p role="status" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground">{result}</p> : null}
      {progress ? <div className="space-y-2 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{progress.phase}</span>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">{progress.written.toLocaleString()} / {progress.total.toLocaleString()} B</span>
        </div>
        <progress className="studio-battery-progress" value={progress.written} max={Math.max(1, progress.total)} aria-label="Firmware flash progress" />
        <Button type="button" variant="outline" size="sm" onClick={() => flashAbort.current?.abort()}>Cancel transfer</Button>
      </div> : null}
      {selection ? (
        <div className="space-y-4 rounded-lg border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-all font-semibold">{selection.file.name}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{selection.file.size.toLocaleString()} file bytes</p>
            </div>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">Format
              <Select value={selection.format} className="max-w-full" disabled={busy}
                onChange={(event) => void inspect(selection.file, event.currentTarget.value as FirmwareFormat)}>
                {formats.map(({ value, name }) => <option key={value} value={value}>{name}</option>)}
              </Select>
            </label>
          </div>
          {summary?.image_bytes ? (
            <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-background p-3.5 text-sm md:grid-cols-4">
              <div><dt className="text-xs text-muted-foreground">Application size</dt><dd className="mt-1 font-medium tabular-nums">{summary.image_bytes.toLocaleString()} B</dd></div>
              {summary.base_address !== null ? <div><dt className="text-xs text-muted-foreground">Base address</dt><dd className="mt-1 font-mono">{hex(summary.base_address)}</dd></div> : null}
              {summary.segment_count !== null ? <div><dt className="text-xs text-muted-foreground">Segments</dt><dd className="mt-1 tabular-nums">{summary.segment_count}</dd></div> : null}
              {summary.entry_address !== null ? <div><dt className="text-xs text-muted-foreground">Entry address</dt><dd className="mt-1 font-mono">{hex(summary.entry_address)}</dd></div> : null}
              {summary.staged_encoding ? <div><dt className="text-xs text-muted-foreground">Encoding</dt><dd className="mt-1">{summary.staged_encoding === "heatshrink" ? "Heatshrink" : "Raw"}</dd></div> : null}
              {summary.staged_crc !== null ? <div><dt className="text-xs text-muted-foreground">Verified CRC</dt><dd className="mt-1 font-mono">{hex(summary.staged_crc, 4)}</dd></div> : null}
            </dl>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" disabled={busy || !connected || !onFlash || !summary?.image_bytes}
              onClick={() => setConfirmFlash(true)}>
              <Upload aria-hidden="true" />Flash firmware to controller
            </Button>
            <Button type="button" variant="outline" disabled={busy || !summary?.image_bytes} onClick={() => void exportImage()}>
              <ArrowDownToLine aria-hidden="true" />Export staged image
            </Button>
            {!connected ? <span className="text-xs text-muted-foreground">Connect a controller to flash firmware.</span> : null}
          </div>
        </div>
      ) : null}

      {confirmFlash && selection ? (
        <Modal compact title="Flash firmware to controller?" description={`Target: ${source}`} onClose={() => setConfirmFlash(false)}>
          <div className="space-y-4 p-4 sm:px-5">
            <div className="flex items-start gap-2.5 rounded-lg border border-border bg-background p-3 text-sm text-muted-foreground">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
              <p>Verify that <strong className="text-foreground">{selection.file.name}</strong> matches your exact VESC hardware revision and create a controller backup below before flashing. Do not disconnect power during erase or reboot.</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button type="button" variant="destructive" onClick={() => void executeFlash()}>
                <Upload aria-hidden="true" />Erase &amp; flash now
              </Button>
              <Button type="button" variant="outline" onClick={() => setConfirmFlash(false)}>Cancel</Button>
            </div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

function hex(value: number, width = 8) { return "0x" + value.toString(16).toUpperCase().padStart(width, "0"); }
