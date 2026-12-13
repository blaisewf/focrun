"use client";

import { ArrowDownToLine, FileCode2, FileUp, Play, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { QmlRunner } from "@/components/qml-runner";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { downloadCode, type DeviceRead } from "@/lib/device-files";
import type { QmlCommandInvocation, QmlTelemetryContext } from "@/lib/qml-runtime";
import type { QmlSlot, WorkspaceWorker } from "@/lib/workspace";

const slots = ["hardware", "application"] as const;
const labels = { hardware: "Hardware interface", application: "Application interface" };

export function DeviceQmlPanel({ worker, connected, modes, source, createReader, onUpload, onErase, qmlTelemetry, onQmlAction }: {
  worker: WorkspaceWorker | null;
  connected: boolean;
  modes: [number, number] | null;
  source: string;
  createReader: () => DeviceRead;
  onUpload?: (qmlSource: string, fullscreen: boolean) => Promise<void>;
  onErase?: () => Promise<void>;
  qmlTelemetry?: QmlTelemetryContext;
  onQmlAction?: (action: QmlCommandInvocation) => Promise<string | void> | string | void;
}) {
  const filePicker = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<"source" | "preview">("source");
  const [selected, setSelected] = useState<QmlSlot | null>(null);
  const [backup, setBackup] = useState<{ slot: QmlSlot; text: string } | null>(null);
  const [editorText, setEditorText] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const available = slots.filter((_, index) => Boolean(modes?.[index]));
  const slot = selected && available.includes(selected) ? selected : available[0];

  useEffect(() => () => active.current?.abort(), []);

  async function read() {
    if (!worker || !connected || !slot || active.current) return;
    const operation = new AbortController();
    active.current = operation;
    setProgress(0);
    setMessage("");
    setError("");
    setBackup(null);
    try {
      const file = await downloadCode(worker, createReader(), { type: "qml", slot }, operation.signal, setProgress);
      if (file.size === 0) {
        setMessage("The controller reported an empty QML slot.");
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      operation.signal.throwIfAborted();
      const text = await worker.call("qmlSource", { bytes });
      operation.signal.throwIfAborted();
      setBackup({ slot, text });
      setEditorText(text);
      setMessage(labels[slot] + " source is ready to edit or download.");
    } catch (reason) {
      if (!operation.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      active.current = null;
      setProgress(null);
    }
  }

  async function upload() {
    if (!connected || !onUpload || !editorText.trim()) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await onUpload(editorText, fullscreen);
      setMessage("Uploaded QML interface to controller.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  async function erase() {
    if (!connected || !onErase) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await onErase();
      setBackup(null);
      setMessage("Erased application QML interface on controller.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  function save() {
    const text = backup?.text ?? editorText;
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.download = `controller-${backup?.slot ?? "application"}.qml`;
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const mode = slot && modes?.[slots.indexOf(slot)];
  return <section aria-labelledby="device-qml-title" className="space-y-4 rounded-lg border border-border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="device-qml-title" className="font-semibold">Device QML</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">Read, edit, upload, or erase QML user interfaces on {source}.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <DescribedButton variant="outline" size="sm" disabled={busy}
          description="Load a local .qml file into the editor below."
          onClick={() => filePicker.current?.click()}><FileUp aria-hidden="true" />Load .qml</DescribedButton>
        {onUpload ? <DescribedButton size="sm" disabled={!connected || busy || !editorText.trim()}
          description="Compress and write the QML source below to the controller's application UI slot."
          onClick={() => void upload()}><Upload aria-hidden="true" />Upload QML</DescribedButton> : null}
        {onErase ? <DescribedButton variant="outline" size="sm" disabled={!connected || busy}
          description="Erase the application QML interface stored on the controller."
          onClick={() => void erase()}><Trash2 aria-hidden="true" />Erase QML</DescribedButton> : null}
      </div>
    </div>

    <input ref={filePicker} type="file" className="hidden" accept=".qml,text/plain" aria-label="QML file"
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void file.text().then(text => { setEditorText(text); setMessage(`Loaded ${file.name} (${text.length.toLocaleString()} chars).`); });
      }} />

    {slot ? <>
      <div className="space-y-1.5">
        <label htmlFor="device-qml-slot" className="text-xs font-medium">Advertised QML slot</label>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <Select id="device-qml-slot" value={slot} disabled={progress !== null || !connected} aria-describedby="device-qml-mode"
              onChange={event => {
                setSelected(slots.find(candidate => candidate === event.currentTarget.value) ?? null);
                setBackup(null);
                setMessage("");
                setError("");
              }}>
              {available.map(candidate => <option key={candidate} value={candidate}>{labels[candidate]}</option>)}
            </Select>
          </div>
          <DescribedButton variant="outline" description="Read the compressed interface and decode it as plain source text."
            disabled={!worker || !connected || progress !== null || busy} onClick={() => void read()}><FileCode2 aria-hidden="true" />Read QML source</DescribedButton>
        </div>
        <ControlHelp id="device-qml-mode">{mode === 2 ? "The controller advertises this interface in fullscreen mode." : "Choose which advertised interface to read."}</ControlHelp>
      </div>
      {progress !== null ? <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground">Reading QML · {progress.toLocaleString()} bytes received</p>
        <DescribedButton variant="outline" size="sm" description="Discard the partial download after the current read."
          onClick={() => { active.current?.abort(); setMessage("Read canceled."); }}>Cancel QML read</DescribedButton>
      </div> : null}
    </> : <p className="text-sm text-muted-foreground">
      {connected ? "This controller does not currently advertise any stored QML slots. You can still upload a new application QML interface below." : "Connect a controller to read or upload QML interfaces."}
    </p>}

    {message ? <p role="status" className="text-sm text-muted-foreground">{message}</p> : null}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

    <div className="space-y-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="QML view" className="studio-tabs">
          <button type="button" role="tab" aria-selected={view === "source"} className="studio-tab" data-active={view === "source"} onClick={() => setView("source")}>
            Source editor
          </button>
          <button type="button" role="tab" aria-selected={view === "preview"} className="studio-tab" data-active={view === "preview"} onClick={() => setView("preview")}>
            <Play className="size-3.5" aria-hidden="true" />Run QML UI
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={fullscreen} onChange={e => setFullscreen(e.currentTarget.checked)} />
            Fullscreen mode
          </label>
          {backup || editorText ? (
            <DescribedButton variant="outline" size="sm" onClick={save} description="Save the QML source as a local .qml file.">
              <ArrowDownToLine aria-hidden="true" />Download .qml
            </DescribedButton>
          ) : null}
        </div>
      </div>
      {view === "source" ? (
        <textarea id="device-qml-editor" aria-label="Device QML source" value={editorText} onChange={e => setEditorText(e.currentTarget.value)}
          rows={8} spellCheck={false} placeholder="Read a controller QML slot, load a .qml file, or write QML source to upload..."
          className="w-full rounded-lg border border-input bg-background p-3 font-mono text-xs" />
      ) : (
        <QmlRunner source={editorText} telemetry={qmlTelemetry} onExecuteAction={onQmlAction} />
      )}
    </div>
  </section>;
}
