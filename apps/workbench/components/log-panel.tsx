"use client";

import { WorkspaceHeading } from "@/components/workspace-heading";
import { ArrowDownToLine, ChartNoAxesCombined, FolderOpen } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { SeriesChart } from "@/components/series-chart";
import { ControlHelp, DescribedButton } from "@/components/control-help";
import { readRecording, savedRecordings, type LogRecording } from "@/lib/recordings";
import type { LogPoint, LogSummary, WorkspaceWorker } from "@/lib/workspace";

export function LogPanel({ worker, pendingFile, onConsume }: {
  worker: WorkspaceWorker | null;
  pendingFile: File | null;
  onConsume: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const loadGeneration = useRef(0);
  const [file, setFile] = useState<{ name: string; summary: LogSummary } | null>(null);
  const [field, setField] = useState("");
  const [{ points: series, latest }, setSeries] = useState<{ points: LogPoint[]; latest: number | null }>({ points: [], latest: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recordings, setRecordings] = useState<LogRecording[]>([]);

  useEffect(() => {
    let active = true;
    void savedRecordings().then((items) => {
      if (active) setRecordings(items.filter(({ samples }) => samples > 0));
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { active = false; };
  }, []);

  useEffect(() => () => {
    loadGeneration.current += 1;
    void worker?.call("closeLog", undefined).catch(() => undefined);
  }, [worker]);

  const load = useCallback(async (input: File) => {
    if (!worker) return;
    const generation = ++loadGeneration.current;
    setBusy(true);
    setError("");
    try {
      if (input.size > 48 * 1024 * 1024) throw new Error("Choose a CSV log up to 48 MiB");
      const buffer = await input.arrayBuffer();
      if (loadGeneration.current !== generation) return;
      const summary = await worker.call("openLog", { input: new Uint8Array(buffer) });
      if (loadGeneration.current !== generation) return;
      const column = summary.columns.find(({ key }) => key === "input_voltage")
        ?? summary.columns.find(({ timestamp }) => !timestamp);
      const key = column?.key ?? "";
      const series = key ? await worker.call("logSeries", { key, points: 2400 }) : { points: [], latest: null };
      if (loadGeneration.current !== generation) return;
      setFile({ name: input.name, summary });
      setField(key);
      setSeries(series);
    } catch (error) {
      if (loadGeneration.current === generation) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadGeneration.current === generation) setBusy(false);
    }
  }, [worker]);

  useEffect(() => {
    if (!pendingFile || !worker) return;
    void load(pendingFile);
    onConsume();
  }, [load, onConsume, pendingFile, worker]);

  async function choose(key: string) {
    if (!worker) return;
    setBusy(true);
    try {
      setSeries(await worker.call("logSeries", { key, points: 2400 }));
      setField(key);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  async function openRecording(recording: LogRecording, download: boolean) {
    const generation = loadGeneration.current;
    setBusy(true);
    setError("");
    try {
      const input = await readRecording(recording);
      if (loadGeneration.current !== generation) return;
      if (download) {
        const url = URL.createObjectURL(input);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = input.name;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else {
        await load(input);
      }
    } catch (reason) {
      if (loadGeneration.current === generation) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (loadGeneration.current === generation) setBusy(false);
    }
  }

  const column = file?.summary.columns.find(({ key }) => key === field);
  const duration = file?.summary.duration_seconds;
  const end = duration ?? Math.max(0, (file?.summary.samples ?? 0) - 1);
  return (
    <section aria-labelledby="logs-title" className="space-y-4">
      <WorkspaceHeading id="logs-title" title="Log analysis" description="Inspect recorded signals and compare changes over time.">
        <DescribedButton description="Load a local realtime or controller logger CSV." disabled={busy || !worker}
          onClick={() => picker.current?.click()}><FolderOpen aria-hidden="true" />Open CSV log</DescribedButton>
      </WorkspaceHeading>
      <input ref={picker} type="file" className="hidden" accept=".csv,text/csv" aria-label="CSV log file"
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (selected) void load(selected);
        }} />
      {error ? <div role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null}
      {busy ? <p role="status" className="text-sm text-muted-foreground">Reading log data…</p> : null}
      {file ? (
        <div className="rounded-xl border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
            <div className="min-w-0">
              <h2 className="break-all font-semibold">{file.name}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{file.summary.samples.toLocaleString()} samples
                {file.summary.invalid_rows ? " · " + file.summary.invalid_rows.toLocaleString() + " malformed rows skipped" : ""}
              </p>
            </div>
            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-sm text-muted-foreground">Signal
                <select aria-describedby="log-signal-help" value={field} disabled={busy || !column} className="h-9 max-w-48 rounded-md border border-border px-2 text-foreground"
                onChange={(event) => void choose(event.currentTarget.value)}>
                {file.summary.columns.filter(({ timestamp }) => !timestamp).map(({ key, name, unit }) =>
                  <option value={key} key={key}>{name}{unit ? " (" + unit + ")" : ""}</option>)}
                </select>
              </label>
              <ControlHelp id="log-signal-help">Choose which recorded column to plot. Its name and units come from the log file.</ControlHelp>
            </div>
          </div>
          <div className="p-3 sm:p-4">
            {column && series.length ? (
              <>
                <SeriesChart points={series} start={0} end={end} leftLabel={duration == null ? "Sample 1" : "0 s"}
                  rightLabel={duration == null ? "Sample " + file.summary.samples : end.toLocaleString(undefined, { maximumFractionDigits: 2 }) + " s"}
                  label={column.name + " trace. Latest value " + String(latest) + " " + column.unit} />
                <p className="mt-2 text-xs text-muted-foreground">{column.name} · Last value {latest?.toLocaleString()} {column.unit}</p>
              </>
            ) : <p className="p-3 text-sm text-muted-foreground">No numeric values in this series.</p>}
          </div>
        </div>
      ) : null}
      {recordings.length ? (
        <div className="rounded-xl border border-border bg-card">
          <div className="border-b border-border p-4">
            <h2 className="font-semibold">Saved telemetry</h2>
            <p className="mt-1 text-sm text-muted-foreground">Recordings stored on this device. Download a CSV to keep a separate copy.</p>
          </div>
          <ul className="divide-y divide-border">
            {recordings.map((recording) => (
              <li key={recording.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="break-all text-sm font-medium">{recording.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {recording.source} · {new Date(recording.started).toLocaleString()} · {recording.samples.toLocaleString()} samples
                    {recording.completed ? "" : " · Partial recording"}
                  </p>
                </div>
                <div className="flex flex-wrap gap-3">
                  <DescribedButton variant="outline" aria-label={"Analyze saved recording " + recording.name}
                    description="Plot the values saved in this recording." disabled={busy || !worker}
                    onClick={() => void openRecording(recording, false)}>
                    <ChartNoAxesCombined aria-hidden="true" />Analyze
                  </DescribedButton>
                  <DescribedButton variant="outline" aria-label={"Download saved recording " + recording.name}
                    description="Export this recording as a realtime CSV." disabled={busy}
                    onClick={() => void openRecording(recording, true)}>
                    <ArrowDownToLine aria-hidden="true" />Download CSV
                  </DescribedButton>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
