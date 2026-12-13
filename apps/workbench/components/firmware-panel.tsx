"use client";

import { ArrowDownToLine, CheckCircle2, Cpu, FileUp, Search, ShieldAlert, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type {
  FirmwareCatalogEntry,
  FirmwareFormat,
  FirmwareMatchReport,
  FirmwareSummary,
  FirmwareTransferMode,
  SwdActionKind,
  SwdMemReadResult,
  SwdStatusResult,
  WorkspaceWorker,
} from "@/lib/workspace";

type Selection = { file: File; format: FirmwareFormat; summary: FirmwareSummary; match: FirmwareMatchReport | null };
type FirmwareTab = "flash" | "catalog" | "swd";

const formats = [
  { value: "bin", name: "Raw BIN", meaning: "Application bytes without address records or staging header." },
  { value: "hex", name: "Intel HEX", meaning: "Addressed records with checksums; gaps are filled with erased flash." },
  { value: "staged", name: "Staged application", meaning: "Image with VESC staging header (length, encoding, CRC)." },
] as const;

const transferModes: { value: FirmwareTransferMode; label: string }[] = [
  { value: "single_application", label: "Single controller application" },
  { value: "all_can_application", label: "All CAN controllers (application broadcast)" },
  { value: "bootloader", label: "Single controller bootloader" },
  { value: "all_can_bootloader", label: "All CAN controllers (bootloader broadcast)" },
];

export function FirmwarePanel({
  worker,
  connected,
  source,
  connectedHardware,
  onFlash,
  onSwdAction,
  onSwdReadMemory,
  onSwdFlash,
}: {
  worker: WorkspaceWorker | null;
  connected: boolean;
  source: string;
  connectedHardware?: string | null;
  onFlash?: (
    input: Uint8Array,
    format: FirmwareFormat,
    signal: AbortSignal,
    onProgress: (written: number, total: number, phase: string) => void,
    mode?: FirmwareTransferMode,
  ) => Promise<{ stagedBytes: number; chunkRequests: number }>;
  onSwdAction?: (action: SwdActionKind) => Promise<SwdStatusResult>;
  onSwdReadMemory?: (address: number, length: number) => Promise<SwdMemReadResult>;
  onSwdFlash?: (
    baseAddress: number,
    bytes: Uint8Array,
    signal: AbortSignal,
    onProgress: (written: number, total: number) => void,
  ) => Promise<void>;
}) {
  const selector = useRef<HTMLInputElement>(null);
  const swdSelector = useRef<HTMLInputElement>(null);
  const flashAbort = useRef<AbortController | null>(null);
  const [tab, setTab] = useState<FirmwareTab>("flash");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [transferMode, setTransferMode] = useState<FirmwareTransferMode>("single_application");
  const [confirmFlash, setConfirmFlash] = useState(false);
  const [mismatchOverride, setMismatchOverride] = useState(false);
  const [progress, setProgress] = useState<{ written: number; total: number; phase: string } | null>(null);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Reference board catalog state
  const [catalog, setCatalog] = useState<FirmwareCatalogEntry[]>([]);
  const [catalogQuery, setCatalogQuery] = useState("");

  // SWD programmer state
  const [swdBaseAddr, setSwdBaseAddr] = useState("0x08000000");
  const [swdReadAddr, setSwdReadAddr] = useState("0x08000000");
  const [swdReadLen, setSwdReadLen] = useState("64");
  const [swdLog, setSwdLog] = useState<string[]>([]);
  const [swdDump, setSwdDump] = useState("");

  useEffect(() => () => { flashAbort.current?.abort(); }, []);

  useEffect(() => {
    if (!worker) return;
    void worker.call("firmwareReferenceCatalog", undefined).then(setCatalog, () => undefined);
  }, [worker]);

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(entry =>
      entry.hardware.toLowerCase().includes(q)
      || entry.filename.toLowerCase().includes(q)
      || entry.mcu.toLowerCase().includes(q)
      || entry.notes.toLowerCase().includes(q),
    );
  }, [catalog, catalogQuery]);

  async function inspect(file: File, format: FirmwareFormat) {
    if (!worker) return;
    setBusy(true);
    setError("");
    setResult("");
    setMismatchOverride(false);
    setSelection(null);
    try {
      if (file.size > 24 * 1024 * 1024) throw new Error("Firmware file exceeds 24 MiB");
      const summary = await worker.call("inspectFirmware", { input: new Uint8Array(await file.arrayBuffer()), format });
      const match = connectedHardware
        ? await worker.call("matchFirmwareHardware", { connectedHardware, filename: file.name })
        : null;
      setSelection({ file, format, summary, match });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSelection({
        file,
        format,
        summary: {
          image_bytes: 0,
          base_address: null,
          segment_count: null,
          entry_address: null,
          staged_encoding: null,
          staged_crc: null,
        },
        match: null,
      });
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
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      }, transferMode);
      const isBootloader = transferMode === "bootloader" || transferMode === "all_can_bootloader";
      setResult(
        isBootloader
          ? `Flashed ${outcome.stagedBytes.toLocaleString()} bootloader bytes (${outcome.chunkRequests.toLocaleString()} chunks). Bootloader updated cleanly.`
          : `Flashed ${outcome.stagedBytes.toLocaleString()} staged bytes (${outcome.chunkRequests.toLocaleString()} chunks) and triggered bootloader reboot. Reconnect once the controller finishes rebooting.`,
      );
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      flashAbort.current = null;
      setProgress(null);
      setBusy(false);
    }
  }

  async function triggerSwd(action: SwdActionKind, label: string) {
    if (!onSwdAction || !connected) return;
    setBusy(true);
    setError("");
    try {
      const res = await onSwdAction(action);
      setSwdLog(prev => [`[SWD] ${label}: ${res.ok ? "OK" : "ERROR"} (code ${res.code})`, ...prev].slice(0, 20));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }

  async function triggerSwdRead() {
    if (!onSwdReadMemory || !connected) return;
    setBusy(true);
    setError("");
    try {
      const addr = Number.parseInt(swdReadAddr, 16);
      const len = Math.max(1, Math.min(480, Number.parseInt(swdReadLen, 10) || 64));
      if (!Number.isFinite(addr)) throw new Error("Enter a valid hexadecimal address (e.g. 0x08000000).");
      const res = await onSwdReadMemory(addr >>> 0, len);
      const lines: string[] = [];
      for (let i = 0; i < res.data.length; i += 16) {
        const chunk = res.data.slice(i, i + 16);
        const hexBytes = chunk.map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
        lines.push(`${hex((addr + i) >>> 0)}: ${hexBytes}`);
      }
      setSwdDump(lines.join("\n"));
      setSwdLog(prev => [`[SWD] Read ${res.data.length} B from ${hex(addr >>> 0)}`, ...prev].slice(0, 20));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }

  async function triggerSwdFlashFile(file: File) {
    if (!onSwdFlash || !connected) return;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    flashAbort.current = controller;
    try {
      const addr = Number.parseInt(swdBaseAddr, 16);
      if (!Number.isFinite(addr)) throw new Error("Enter a valid SWD base address (e.g. 0x08000000).");
      const bytes = new Uint8Array(await file.arrayBuffer());
      await onSwdFlash(addr >>> 0, bytes, controller.signal, (written, total) => {
        setProgress({ written, total, phase: `Writing SWD flash at ${hex(addr >>> 0)}…` });
      });
      setSwdLog(prev => [`[SWD] Wrote ${bytes.length.toLocaleString()} B from ${file.name} at ${hex(addr >>> 0)}`, ...prev].slice(0, 20));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      flashAbort.current = null;
      setProgress(null);
      setBusy(false);
    }
  }

  const summary = selection?.summary;
  const isMismatch = selection?.match?.confidence === "mismatch";

  return (
    <section aria-labelledby="firmware-title" className="space-y-4">
      <WorkspaceHeading id="firmware-title" title="Firmware" description="Inspect images, verify hardware match, flash single/all-CAN firmware & bootloaders, or recover bricked boards via SWD.">
        <Button type="button" disabled={busy || !worker} onClick={() => { setTab("flash"); selector.current?.click(); }}>
          <FileUp aria-hidden="true" />Open firmware image
        </Button>
      </WorkspaceHeading>

      <div role="tablist" aria-label="Firmware tools" className="studio-tabs">
        <button type="button" role="tab" aria-selected={tab === "flash"} className="studio-tab" data-active={tab === "flash"} onClick={() => setTab("flash")}>
          Flash firmware
        </button>
        <button type="button" role="tab" aria-selected={tab === "catalog"} className="studio-tab" data-active={tab === "catalog"} onClick={() => setTab("catalog")}>
          Hardware catalog
        </button>
        <button type="button" role="tab" aria-selected={tab === "swd"} className="studio-tab" data-active={tab === "swd"} onClick={() => setTab("swd")}>
          SWD programmer
        </button>
      </div>

      <input ref={selector} type="file" className="hidden" aria-label="Firmware image file" accept=".bin,.hex"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void inspect(file, /\.hex$/i.test(file.name) ? "hex" : /\.staged\.bin$/i.test(file.name) ? "staged" : "bin");
        }} />
      <input ref={swdSelector} type="file" className="hidden" aria-label="SWD binary file" accept=".bin"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void triggerSwdFlashFile(file);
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

      {tab === "flash" ? (
        selection ? (
          <div className="space-y-4 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-all font-semibold">{selection.file.name}</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">{selection.file.size.toLocaleString()} file bytes</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">Format
                  <Select value={selection.format} className="max-w-full" disabled={busy}
                    onChange={(event) => void inspect(selection.file, event.currentTarget.value as FirmwareFormat)}>
                    {formats.map(({ value, name }) => <option key={value} value={value}>{name}</option>)}
                  </Select>
                </label>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">Target
                  <Select value={transferMode} className="max-w-full" disabled={busy}
                    onChange={(event) => setTransferMode(event.currentTarget.value as FirmwareTransferMode)}>
                    {transferModes.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </Select>
                </label>
              </div>
            </div>

            {selection.match ? (
              <div className={`flex items-start gap-2.5 rounded-lg border p-3 text-sm ${
                selection.match.confidence === "exact"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                  : selection.match.confidence === "mismatch"
                    ? "border-red-500/50 bg-red-500/10 text-red-200"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-200"
              }`}>
                {selection.match.confidence === "exact"
                  ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  : <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
                <span>{selection.match.message}</span>
              </div>
            ) : null}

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
                <Upload aria-hidden="true" />
                {transferMode === "all_can_application"
                  ? "Flash all CAN controllers"
                  : transferMode === "bootloader"
                    ? "Flash bootloader"
                    : transferMode === "all_can_bootloader"
                      ? "Flash bootloader (all CAN)"
                      : "Flash firmware to controller"}
              </Button>
              <Button type="button" variant="outline" disabled={busy || !summary?.image_bytes} onClick={() => void exportImage()}>
                <ArrowDownToLine aria-hidden="true" />Export staged image
              </Button>
              {!connected ? <span className="text-xs text-muted-foreground">Connect a controller to flash firmware.</span> : null}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            Open a <code className="text-foreground">.bin</code>, <code className="text-foreground">.hex</code>, or <code className="text-foreground">.staged.bin</code> firmware image to verify hardware compatibility against{" "}
            <strong className="text-foreground">{connectedHardware || "your controller"}</strong> and flash single or all-CAN controllers and bootloaders.
          </div>
        )
      ) : tab === "catalog" ? (
        <div className="space-y-3 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-semibold">VESC Hardware Firmware Reference</h2>
              <p className="text-xs text-muted-foreground">
                {connectedHardware
                  ? `Connected hardware: ${connectedHardware}. Verify exact PCB revision before flashing.`
                  : "Search official VESC hardware targets and recommended firmware filenames."}
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input value={catalogQuery} onChange={e => setCatalogQuery(e.currentTarget.value)} placeholder="Filter hardware or MCU…" className="pl-9" />
            </div>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {filteredCatalog.map(entry => {
              const matchesConnected = Boolean(connectedHardware && entry.hardware.toLowerCase().includes(connectedHardware.toLowerCase()));
              return (
                <div key={entry.id} className={`rounded-lg border p-3 ${matchesConnected ? "border-emerald-500/50 bg-emerald-500/5" : "border-border bg-background"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sm">{entry.hardware}</span>
                    <span className="font-mono text-xs text-muted-foreground">{entry.mcu}</span>
                  </div>
                  <p className="mt-1 font-mono text-xs text-foreground">{entry.filename}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{entry.notes}</p>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="inline-flex items-center gap-2 font-semibold"><Cpu className="size-4" aria-hidden="true" />SWD Recovery Programmer (Black Magic)</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Use a working VESC as an SWD probe (<code className="text-foreground">COMM_BM_*</code>) to recover bricked STM32/nRF5x controllers or flash raw binaries directly to flash memory.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || !connected || !onSwdAction} onClick={() => void triggerSwd("connect", "Connect target")}>Connect SWD</Button>
            <Button type="button" variant="outline" disabled={busy || !connected || !onSwdAction} onClick={() => void triggerSwd("map_pins_default", "Map default pins")}>Map default pins</Button>
            <Button type="button" variant="outline" disabled={busy || !connected || !onSwdAction} onClick={() => void triggerSwd("map_pins_nrf5x", "Map NRF5x pins")}>Map NRF5x pins</Button>
            <Button type="button" variant="outline" disabled={busy || !connected || !onSwdAction} onClick={() => void triggerSwd("halt", "Halt target")}>Halt CPU</Button>
            <Button type="button" variant="destructive" disabled={busy || !connected || !onSwdAction} onClick={() => void triggerSwd("erase_flash_all", "Erase all flash")}>Erase all flash</Button>
            <Button type="button" variant="outline" disabled={busy || !connected || !onSwdAction} onClick={() => void triggerSwd("reboot", "Reboot target")}>Reboot target</Button>
            <Button type="button" variant="outline" disabled={busy || !connected || !onSwdAction} onClick={() => void triggerSwd("disconnect", "Disconnect target")}>Disconnect</Button>
          </div>

          <div className="grid gap-3 rounded-lg border border-border bg-background p-3.5 sm:grid-cols-2">
            <div className="space-y-2">
              <label htmlFor="swd-base-addr" className="text-xs font-medium">Flash binary via SWD (base address)</label>
              <div className="flex gap-2">
                <Input id="swd-base-addr" value={swdBaseAddr} onChange={e => setSwdBaseAddr(e.currentTarget.value)} className="font-mono" />
                <Button type="button" disabled={busy || !connected || !onSwdFlash} onClick={() => swdSelector.current?.click()}>
                  <Upload aria-hidden="true" />Flash .bin
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              <label htmlFor="swd-read-addr" className="text-xs font-medium">Read target memory (hex addr &amp; bytes)</label>
              <div className="flex gap-2">
                <Input id="swd-read-addr" value={swdReadAddr} onChange={e => setSwdReadAddr(e.currentTarget.value)} className="font-mono" />
                <Input aria-label="SWD read length" type="number" min={1} max={480} value={swdReadLen} onChange={e => setSwdReadLen(e.currentTarget.value)} className="w-24 font-mono" />
                <Button type="button" variant="outline" disabled={busy || !connected || !onSwdReadMemory} onClick={() => void triggerSwdRead()}>Read</Button>
              </div>
            </div>
          </div>

          {swdDump ? (
            <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs text-foreground">{swdDump}</pre>
          ) : null}

          {swdLog.length > 0 ? (
            <div className="rounded-lg border border-border bg-background p-3 font-mono text-xs text-muted-foreground">
              {swdLog.map((line, i) => <div key={i}>{line}</div>)}
            </div>
          ) : null}
        </div>
      )}

      {confirmFlash && selection ? (
        <Modal compact title="Flash firmware to controller?" description={`Target: ${source} · ${transferModes.find(m => m.value === transferMode)?.label}`} onClose={() => setConfirmFlash(false)}>
          <div className="space-y-4 p-4 sm:px-5">
            <div className="flex items-start gap-2.5 rounded-lg border border-border bg-background p-3 text-sm text-muted-foreground">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
              <p>Verify that <strong className="text-foreground">{selection.file.name}</strong> matches your exact VESC hardware revision and create a controller backup below before flashing. Do not disconnect power during erase or reboot.</p>
            </div>
            {isMismatch ? (
              <label className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
                <Checkbox checked={mismatchOverride} onChange={e => setMismatchOverride(e.currentTarget.checked)} />
                I acknowledge the hardware filename mismatch warning and confirm this binary matches my PCB.
              </label>
            ) : null}
            <div className="flex flex-wrap gap-3">
              <Button type="button" variant="destructive" disabled={isMismatch && !mismatchOverride} onClick={() => void executeFlash()}>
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
