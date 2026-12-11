"use client";

import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useState, type FormEvent } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { SeriesChart } from "@/components/series-chart";
import { Input } from "@/components/ui/input";
import type { LogColumn, LogCursor, LogPoint, LogRange, WorkspaceWorker } from "@/lib/workspace";

export function LogPlayback({ worker, column, points, latest, samples, duration, busy, range, onRange }: {
  worker: WorkspaceWorker;
  column: LogColumn;
  points: LogPoint[];
  latest: number | null;
  samples: number;
  duration: number | null;
  busy: boolean;
  range: LogRange | null;
  onRange: (range: LogRange | null) => void;
}) {
  const fullEnd = duration ?? Math.max(0, samples - 1);
  const { start, end } = range ?? { start: 0, end: fullEnd };
  const bounded = range !== null;
  const rowOffset = duration == null ? 1 : 0;
  const [position, setPosition] = useState<number | null>(range?.start ?? null);
  const [playing, setPlaying] = useState(false);
  const [sample, setSample] = useState<{ key: string; position: number; cursor: LogCursor | null } | null>(null);
  const [error, setError] = useState("");
  const cursor = !busy && sample?.key === column.key && sample.position === position ? sample.cursor : null;

  useLayoutEffect(() => {
    setPlaying(false);
    setPosition(bounded ? start : null);
  }, [start, end, bounded]);

  useEffect(() => {
    if (!playing || position == null || busy) return;
    if (position >= end) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setPosition(Math.min(end, position + 0.1)), 100);
    return () => clearTimeout(timer);
  }, [busy, end, playing, position]);

  useEffect(() => {
    if (position == null || busy) return;
    let active = true;
    const key = column.key;
    void worker.call("logSample", { key, position }).then(cursor => {
      if (active) setSample({ key, position, cursor });
    }).catch(reason => {
      if (active) {
        setPlaying(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    });
    return () => { active = false; };
  }, [worker, position, column.key, busy]);

  function seek(next: number) {
    setError("");
    setPlaying(false);
    setPosition(next);
  }

  function offset(value: number) {
    return duration == null ? "Sample " + (value + 1).toLocaleString()
      : value.toLocaleString(undefined, { maximumFractionDigits: 3 }) + " s";
  }

  function applyRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const requested = { start: Number(data.get("start")) - rowOffset, end: Number(data.get("end")) - rowOffset };
    if (requested.start > requested.end) {
      setError("Choose a start at or before the end of the range.");
      return;
    }
    setError("");
    setPlaying(false);
    onRange(requested);
  }

  return <>
    {points.length ? <SeriesChart points={points} start={start} end={end} leftLabel={offset(start)} rightLabel={offset(end)}
      cursor={position ?? undefined} label={column.name + " trace. Latest value " + String(latest) + " " + column.unit} />
      : <p className="p-3 text-sm text-muted-foreground">No numeric values in this series.</p>}
    <details className="my-3 rounded-lg border border-border p-3">
      <summary className="font-medium">Playback range</summary>
      <form className="mt-3 space-y-3" onSubmit={applyRange}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">{duration == null ? "First sample" : "Start time (s)"}
            <Input key={start} type="number" name="start" min={rowOffset} max={fullEnd + rowOffset} step={rowOffset || "any"}
              defaultValue={start + rowOffset} required disabled={busy} aria-describedby="log-range-help" />
          </label>
          <label className="grid gap-1 text-sm">{duration == null ? "Last sample" : "End time (s)"}
            <Input key={end} type="number" name="end" min={rowOffset} max={fullEnd + rowOffset} step={rowOffset || "any"}
              defaultValue={end + rowOffset} required disabled={busy} aria-describedby="log-range-help" />
          </label>
        </div>
        <ControlHelp id="log-range-help">The chart and playback include the original samples inside the chosen bounds.</ControlHelp>
        <div className="flex flex-wrap gap-3">
          <DescribedButton type="submit" variant="outline" disabled={busy} description="Limit the chart and scrubber to this range.">Apply range</DescribedButton>
          <DescribedButton variant="ghost" disabled={busy || !range} description="Show every sample in the loaded log."
            onClick={() => { setPlaying(false); onRange(null); }}>Show full log</DescribedButton>
        </div>
      </form>
    </details>
    <div className="space-y-3 border-t border-border pt-3">
      <div>
        <label htmlFor="log-position" className="flex flex-wrap justify-between gap-2 text-sm font-medium">
          Log position <span className="tabular-nums text-muted-foreground">{offset(position ?? start)}</span>
        </label>
        <input id="log-position" className="studio-throttle" type="range" min={start} max={end}
          step={duration == null ? 1 : "any"} value={position ?? start} disabled={busy || end === start}
          aria-describedby="log-position-help" aria-valuetext={offset(position ?? start)}
          onChange={event => seek(Number(event.currentTarget.value))} />
        <ControlHelp id="log-position-help">Move the cursor to inspect a recorded sample.</ControlHelp>
      </div>
      <div className="flex flex-wrap gap-3">
        {duration != null ? <DescribedButton variant="outline" disabled={busy || end === start}
          description={playing ? "Hold the playback cursor at its current position." : "Advance the cursor using the log’s elapsed time."}
          onClick={() => {
            if (playing) setPlaying(false);
            else { setPosition(position == null || position >= end ? start : position); setError(""); setPlaying(true); }
          }}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{playing ? "Pause playback" : "Play log"}
        </DescribedButton> : null}
        <DescribedButton variant="ghost" description="Move the cursor back to the first sample in the range."
          disabled={busy || position == null || position === start} onClick={() => seek(start)}><RotateCcw aria-hidden="true" />Restart cursor</DescribedButton>
      </div>
      {cursor ? <dl aria-label="Recorded sample" className="grid gap-1 rounded-lg border-l-2 border-primary bg-muted px-3 py-2 text-sm tabular-nums">
        <dt>{column.name} · {offset(cursor.elapsed)}</dt>
        <dd className="font-semibold">{cursor.value == null ? "Unavailable"
          : cursor.value.toLocaleString(undefined, { maximumFractionDigits: 6 }) + (column.unit ? " " + column.unit : "")}</dd>
      </dl> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  </>;
}
