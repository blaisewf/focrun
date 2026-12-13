"use client";

import { ArrowDownToLine, ArrowUpToLine, FileCode2, Play, RefreshCw, Send, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { downloadCode, type DeviceRead } from "@/lib/device-files";
import type { LispPreview, LispStats, WorkspaceWorker } from "@/lib/workspace";

type ReplEntry = { id: number; expr: string; output: string; error?: boolean };

export function LispPanel({ worker, connected, source, supported, createReader, onUpload, onErase, onSetRunning, onStats, onRepl, streamLines = [] }: {
  worker: WorkspaceWorker | null;
  connected: boolean;
  source: string;
  supported: boolean;
  createReader: () => DeviceRead;
  onUpload?: (source: string) => Promise<void>;
  onErase?: () => Promise<void>;
  onSetRunning?: (running: boolean) => Promise<boolean>;
  onStats: () => Promise<LispStats>;
  onRepl: (expression: string) => Promise<string>;
  streamLines?: { id: number; time: string; text: string }[];
}) {
  const operation = useRef<AbortController | null>(null);
  const [received, setReceived] = useState<number | null>(null);
  const [backup, setBackup] = useState<{ file: Blob; preview: LispPreview | null } | null>(null);
  const [editorSource, setEditorSource] = useState("; LispBM script\n(define vt_demo 42)\n(+ vt_demo 8)\n");
  const [vmRunning, setVmRunning] = useState<boolean | null>(null);
  const [stats, setStats] = useState<LispStats | null>(null);
  const [replInput, setReplInput] = useState("");
  const [replLog, setReplLog] = useState<ReplEntry[]>([]);
  const [busyAction, setBusyAction] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const nextReplId = useRef(1);

  useEffect(() => () => { operation.current?.abort(); }, []);

  async function readProgram() {
    if (!worker || !connected || !supported || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setReceived(0);
    setError("");
    setStatus("");
    setBackup(null);
    try {
      const file = await downloadCode(worker, createReader(), { type: "lisp" }, controller.signal, setReceived);
      const preview = file.size > 0 && file.size <= 256 * 1024
        ? await worker.call("lispPreview", { bytes: new Uint8Array(await file.arrayBuffer()) }) : null;
      controller.signal.throwIfAborted();
      if (file.size === 0) {
        setStatus("This controller has no stored LispBM program.");
      } else {
        setBackup({ file, preview });
        if (preview?.source) setEditorSource(preview.source);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      operation.current = null;
      setReceived(null);
    }
  }

  async function uploadProgram() {
    if (!connected || !onUpload || busyAction) return;
    setBusyAction(true);
    setError("");
    setStatus("");
    try {
      await onUpload(editorSource);
      setStatus("Uploaded LispBM source to controller.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyAction(false);
    }
  }

  async function eraseProgram() {
    if (!connected || !onErase || busyAction) return;
    setBusyAction(true);
    setError("");
    setStatus("");
    try {
      await onErase();
      setVmRunning(false);
      setBackup(null);
      setStatus("Erased LispBM slot on controller.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyAction(false);
    }
  }

  async function toggleRunning(next: boolean) {
    if (!connected || !onSetRunning || busyAction) return;
    setBusyAction(true);
    setError("");
    setStatus("");
    try {
      const ok = await onSetRunning(next);
      if (ok) {
        setVmRunning(next);
        setStatus(next ? "LispBM runtime started." : "LispBM runtime stopped.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyAction(false);
    }
  }

  async function refreshStats() {
    if (!connected || !supported || busyAction) return;
    setBusyAction(true);
    setError("");
    try {
      setStats(await onStats());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyAction(false);
    }
  }

  async function runRepl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const expr = replInput.trim();
    if (!expr || !connected || !supported || busyAction) return;
    setBusyAction(true);
    setReplInput("");
    setError("");
    try {
      const output = await onRepl(expr);
      setReplLog(prev => [...prev.slice(-49), { id: nextReplId.current++, expr, output }]);
    } catch (reason) {
      setReplLog(prev => [...prev.slice(-49), { id: nextReplId.current++, expr, output: reason instanceof Error ? reason.message : String(reason), error: true }]);
    } finally {
      setBusyAction(false);
    }
  }

  function save() {
    if (!backup) return;
    const url = URL.createObjectURL(backup.file);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "controller-program.lbm";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section aria-labelledby="lisp-title" className="space-y-4">
    <WorkspaceHeading id="lisp-title" title="LispBM" description="Edit, deploy, inspect VM stats, and evaluate interactive LispBM REPL commands.">
      <Button type="button" size="sm" disabled={!worker || !connected || !supported || received !== null || busyAction} onClick={() => void readProgram()}>
        <FileCode2 aria-hidden="true" />Read program
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={!worker || !connected || !supported || busyAction} onClick={() => void refreshStats()}>
        <RefreshCw aria-hidden="true" />Read VM stats
      </Button>
    </WorkspaceHeading>
    <div className="studio-status-bar">
      <span className="text-muted-foreground">Target: <strong className="text-foreground">{connected ? source : "Not connected"}</strong></span>
      <span className="text-muted-foreground">{vmRunning === null ? (supported ? "Firmware 6.00+" : "Requires FW 6.00+") : vmRunning ? "VM Running" : "VM Stopped"}</span>
    </div>
    {received !== null ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-3.5 text-sm">
      <span>Reading program · {received.toLocaleString()} bytes received</span>
      <Button type="button" variant="outline" size="sm" onClick={() => { operation.current?.abort(); setStatus("Read canceled."); }}>Cancel</Button>
    </div> : null}
    {error ? <p role="alert" className="rounded-lg border border-border bg-card p-4 text-sm text-destructive">{error}</p> : null}
    {status ? <p role="status" className="text-sm text-muted-foreground">{status}</p> : null}

    <div className="studio-split-pane">
      <div className="space-y-4 rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">LispBM source &amp; runtime</h2>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={!connected || !supported || busyAction || !editorSource.trim() || !onUpload} onClick={() => void uploadProgram()}>
              <ArrowUpToLine aria-hidden="true" />Upload to controller
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={!connected || !supported || busyAction || !onSetRunning} onClick={() => void toggleRunning(true)}>
              <Play aria-hidden="true" />Start
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={!connected || !supported || busyAction || !onSetRunning} onClick={() => void toggleRunning(false)}>
              <Square aria-hidden="true" />Stop
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={!connected || !supported || busyAction || !onErase} onClick={() => void eraseProgram()}>
              <Trash2 aria-hidden="true" />Erase
            </Button>
            {backup ? <Button type="button" variant="outline" size="sm" onClick={save}>
              <ArrowDownToLine aria-hidden="true" />Download backup
            </Button> : null}
          </div>
        </div>
        <textarea id="lisp-source-editor" aria-label="LispBM source" rows={14} value={editorSource} spellCheck={false}
          onChange={event => setEditorSource(event.currentTarget.value)}
          className="w-full rounded-lg border border-input bg-background p-3.5 font-mono text-sm leading-relaxed focus:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        {backup?.preview?.imports.length ? <details className="rounded-lg border border-border bg-background p-3">
          <summary className="cursor-pointer text-xs font-medium">Embedded imports ({backup.preview.imports.length})</summary>
          <ul className="mt-2 list-inside list-disc space-y-1 text-xs text-muted-foreground">
            {backup.preview.imports.map((tag, index) => <li key={index}>{tag}</li>)}
          </ul>
        </details> : null}
      </div>

      <div className="space-y-4">
        {stats ? <div className="space-y-3 rounded-lg border border-border bg-card p-5">
          <h2 className="text-sm font-semibold">LispBM VM statistics</h2>
          <dl className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-border bg-background p-3"><dt className="text-xs text-muted-foreground">CPU use</dt><dd className="mt-1 font-mono font-semibold tabular-nums">{stats.cpu_use_percent.toFixed(1)}%</dd></div>
            <div className="rounded-lg border border-border bg-background p-3"><dt className="text-xs text-muted-foreground">Heap use</dt><dd className="mt-1 font-mono font-semibold tabular-nums">{stats.heap_use_percent.toFixed(1)}%</dd></div>
            <div className="rounded-lg border border-border bg-background p-3"><dt className="text-xs text-muted-foreground">Memory use</dt><dd className="mt-1 font-mono font-semibold tabular-nums">{stats.mem_use_percent.toFixed(1)}%</dd></div>
            <div className="rounded-lg border border-border bg-background p-3"><dt className="text-xs text-muted-foreground">Globals</dt><dd className="mt-1 font-mono font-semibold tabular-nums">{stats.bindings.length}</dd></div>
          </dl>
          {stats.bindings.length ? <dl className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2">
            {stats.bindings.map(({ name, value }) => (
              <div key={name} className="bg-card px-3 py-2">
                <dt className="text-xs text-muted-foreground">{name}</dt>
                <dd className="font-mono text-sm font-medium tabular-nums">{value.toLocaleString(undefined, { maximumFractionDigits: 3 })}</dd>
              </div>
            ))}
          </dl> : null}
        </div> : null}

        <div className="space-y-3 rounded-lg border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Interactive REPL &amp; live print stream</h2>
            {streamLines.length > 0 ? <span className="font-mono text-xs text-muted-foreground">{streamLines.length} live message{streamLines.length === 1 ? "" : "s"}</span> : null}
          </div>
          {streamLines.length > 0 ? (
            <div className="max-h-32 overflow-auto rounded-lg border border-border bg-background p-2.5 font-mono text-xs text-foreground">
              {streamLines.map(line => <div key={line.id}><span className="text-muted-foreground">[{line.time}] </span>{line.text}</div>)}
            </div>
          ) : null}
          <div aria-label="LispBM REPL output" aria-live="polite" className="max-h-64 min-h-32 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs">
            {replLog.length ? <div className="space-y-2">
              {replLog.map(item => (
                <div key={item.id} className="space-y-0.5">
                  <div className="text-foreground">lbm&gt; {item.expr}</div>
                  <pre className={"whitespace-pre-wrap wrap-anywhere " + (item.error ? "text-destructive" : "text-muted-foreground")}>{item.output}</pre>
                </div>
              ))}
            </div> : <p className="text-muted-foreground">{connected ? "Evaluate expressions like (+ 20 22), (get-vin), (get-rpm), :info, or :env." : "Connect a controller with firmware 6.00+ to use the LispBM REPL."}</p>}
          </div>
          <form className="flex flex-wrap items-center gap-2" onSubmit={event => void runRepl(event)}>
            <label htmlFor="lisp-repl-input" className="sr-only">LispBM REPL expression</label>
            <Input id="lisp-repl-input" className="min-w-0 flex-1 font-mono" value={replInput} disabled={!connected || !supported || busyAction}
              autoComplete="off" spellCheck={false} placeholder="(+ 20 22) or (get-vin) or :info"
              onChange={event => setReplInput(event.currentTarget.value)} />
            <Button type="submit" variant="outline" size="sm" disabled={!connected || !supported || busyAction || !replInput.trim()}>
              <Send aria-hidden="true" />Evaluate
            </Button>
          </form>
        </div>
      </div>
    </div>
  </section>;
}
