"use client";

import { ArrowDownToLine, FileCode2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Select } from "@/components/ui/select";
import { downloadCode, type DeviceRead } from "@/lib/device-files";
import type { QmlSlot, WorkspaceWorker } from "@/lib/workspace";

const slots = ["hardware", "application"] as const;
const labels = { hardware: "Hardware interface", application: "Application interface" };

export function DeviceQmlPanel({ worker, modes, source, createReader }: {
  worker: WorkspaceWorker | null;
  modes: [number, number] | null;
  source: string;
  createReader: () => DeviceRead;
}) {
  const [selected, setSelected] = useState<QmlSlot | null>(null);
  const [backup, setBackup] = useState<{ slot: QmlSlot; text: string } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const available = slots.filter((_, index) => Boolean(modes?.[index]));
  const slot = selected && available.includes(selected) ? selected : available[0];

  useEffect(() => () => active.current?.abort(), []);

  async function read() {
    if (!worker || !slot || active.current) return;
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
      setMessage(labels[slot] + " source is ready to download.");
    } catch (reason) {
      if (!operation.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      active.current = null;
      setProgress(null);
    }
  }

  function save() {
    if (!backup) return;
    const url = URL.createObjectURL(new Blob([backup.text], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.download = `controller-${backup.slot}.qml`;
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const mode = slot && modes?.[slots.indexOf(slot)];
  return <section aria-labelledby="device-qml-title" className="space-y-4 rounded-lg border border-border bg-card p-4">
    <div>
      <h2 id="device-qml-title" className="font-semibold">Device QML</h2>
      <p className="mt-1 text-sm text-muted-foreground">Back up installed interface source from {source}.</p>
    </div>
    {slot ? <>
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid min-w-0 flex-1 gap-1.5">
          <label htmlFor="device-qml-slot" className="text-sm font-medium">QML slot</label>
          <Select id="device-qml-slot" value={slot} disabled={progress !== null} aria-describedby="device-qml-mode"
            onChange={event => {
              setSelected(slots.find(candidate => candidate === event.currentTarget.value) ?? null);
              setBackup(null);
              setMessage("");
              setError("");
            }}>
            {available.map(candidate => <option key={candidate} value={candidate}>{labels[candidate]}</option>)}
          </Select>
          <ControlHelp id="device-qml-mode">{mode === 2 ? "The controller advertises this interface in fullscreen mode." : "Choose which advertised interface to read."}</ControlHelp>
        </div>
        <DescribedButton description="Read the compressed interface and decode it as plain source text."
          disabled={!worker || progress !== null} onClick={() => void read()}><FileCode2 aria-hidden="true" />Read QML source</DescribedButton>
      </div>
      {progress !== null ? <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground">Reading QML · {progress.toLocaleString()} bytes received</p>
        <DescribedButton variant="outline" description="Discard the partial download after the current read."
          onClick={() => { active.current?.abort(); setMessage("Read canceled."); }}>Cancel QML read</DescribedButton>
      </div> : null}
    </> : <p className="text-sm text-muted-foreground">This controller does not advertise any QML slots.</p>}
    {message ? <p role="status" className="text-sm text-muted-foreground">{message}</p> : null}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {backup ? <>
      <DescribedButton onClick={save} description="Save the decoded source as a local .qml file."><ArrowDownToLine aria-hidden="true" />Download QML source</DescribedButton>
      <pre aria-label="Device QML source" className="max-h-72 overflow-auto rounded-lg border border-border p-3 whitespace-pre-wrap wrap-anywhere text-sm">{backup.text.slice(0, 16384)}</pre>
      {backup.text.length > 16384 ? <p className="text-sm text-muted-foreground">The preview shows the beginning of the file. The download contains the full source.</p> : null}
    </> : null}
  </section>;
}
