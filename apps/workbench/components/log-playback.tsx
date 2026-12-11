"use client";

import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { SeriesChart } from "@/components/series-chart";
import type { LogColumn, LogCursor, LogPoint, WorkspaceWorker } from "@/lib/workspace";

export function LogPlayback({ worker, column, points, latest, samples, duration, busy }: {
  worker: WorkspaceWorker;
  column: LogColumn;
  points: LogPoint[];
  latest: number | null;
  samples: number;
  duration: number | null;
  busy: boolean;
}) {
  const end = duration ?? Math.max(0, samples - 1);
  const [position, setPosition] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [sample, setSample] = useState<{ key: string; position: number; cursor: LogCursor | null } | null>(null);
  const [error, setError] = useState("");
  const cursor = !busy && sample?.key === column.key && sample.position === position ? sample.cursor : null;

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

  return <>
    <SeriesChart points={points} start={0} end={end} leftLabel={offset(0)} rightLabel={offset(end)}
      cursor={position ?? undefined} label={column.name + " trace. Latest value " + String(latest) + " " + column.unit} />
    <div className="space-y-3 border-t border-border pt-3">
      <div>
        <label htmlFor="log-position" className="flex flex-wrap justify-between gap-2 text-sm font-medium">
          Log position <span className="tabular-nums text-muted-foreground">{offset(position ?? 0)}</span>
        </label>
        <input id="log-position" className="studio-throttle" type="range" min={0} max={end}
          step={duration == null ? 1 : "any"} value={position ?? 0} disabled={busy || end === 0}
          aria-describedby="log-position-help" aria-valuetext={offset(position ?? 0)}
          onChange={event => seek(Number(event.currentTarget.value))} />
        <ControlHelp id="log-position-help">Move the cursor to inspect a recorded sample.</ControlHelp>
      </div>
      <div className="flex flex-wrap gap-3">
        {duration != null ? <DescribedButton variant="outline" disabled={busy || end === 0}
          description={playing ? "Hold the playback cursor at its current position." : "Advance the cursor using the log’s elapsed time."}
          onClick={() => {
            if (playing) setPlaying(false);
            else { setPosition(position == null || position >= end ? 0 : position); setError(""); setPlaying(true); }
          }}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{playing ? "Pause playback" : "Play log"}
        </DescribedButton> : null}
        <DescribedButton variant="ghost" description="Move the cursor back to the first sample."
          disabled={busy || position == null || position === 0} onClick={() => seek(0)}><RotateCcw aria-hidden="true" />Restart cursor</DescribedButton>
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
