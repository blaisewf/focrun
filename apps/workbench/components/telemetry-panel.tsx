"use client";

import { Activity, Circle, Pause, Play, Square, Thermometer, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { WorkspaceHeading } from "@/components/workspace-heading";
import { SeriesChart } from "@/components/series-chart";
import { ControlHelp, DescribedButton } from "@/components/control-help";
import { SegmentedChoice } from "@/components/ui/segmented-choice";
import { TelemetryRecorder } from "@/lib/recordings";
import type { MotorTelemetry } from "@/lib/workspace";

const signals = [
  { key: "electrical_rpm", label: "Electrical speed", unit: "eRPM", description: "Electrical revolutions per minute. Divide by the motor’s pole-pair count for mechanical RPM." },
  { key: "input_voltage_v", label: "Input voltage", unit: "V", description: "DC voltage measured at the controller’s power input." },
  { key: "input_current_a", label: "Input current", unit: "A", description: "Current at the controller’s power input. Negative values indicate current flowing back toward the battery." },
  { key: "motor_current_a", label: "Motor current", unit: "A", description: "Motor current reported by the controller. It can differ from the current measured at the battery input." },
  { key: "motor_temperature_c", label: "Motor temperature", unit: "°C", description: "Motor temperature reported from the configured motor sensor." },
  { key: "fet_temperature_c", label: "FET temperature", unit: "°C", description: "Temperature reported for the controller’s power transistors." },
] as const;

type Signal = typeof signals[number];
type Sample = { time: number; values: MotorTelemetry };

export function TelemetryPanel({ read, source, suspended, interval }: {
  read: () => Promise<MotorTelemetry>;
  source: string;
  suspended: boolean;
  interval: number;
}) {
  const [history, setHistory] = useState<Sample[]>([]);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [recordingMode, setRecordingMode] = useState<"idle" | "starting" | "recording" | "finishing">("idle");
  const [signal, setSignal] = useState<Signal>(signals[0]);
  const existingRead = useRef(read);
  const recorder = useRef<TelemetryRecorder | null>(null);
  const mounted = useRef(false);
  useEffect(() => { existingRead.current = read; }, [read]);

  const finishRecording = useCallback(async () => {
    const active = recorder.current;
    if (!active) return;
    recorder.current = null;
    if (mounted.current) setRecordingMode("finishing");
    try {
      const count = await active.finish();
      if (mounted.current) setNotice(count ? "Recording saved in Logs." : "No samples were captured.");
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mounted.current) setRecordingMode("idle");
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void finishRecording();
    };
  }, [finishRecording]);

  async function startRecording() {
    setRecordingMode("starting");
    setError("");
    setNotice("");
    try {
      const active = await TelemetryRecorder.start(source);
      if (!mounted.current) {
        await active.finish();
        return;
      }
      recorder.current = active;
      setRecordingMode("recording");
      if (!live) setHistory([]);
      setLive(true);
    } catch (reason) {
      if (mounted.current) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setRecordingMode("idle");
      }
    }
  }

  useEffect(() => {
    if (!live || suspended) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function sample() {
      if (document.hidden) {
        timer = setTimeout(() => void sample(), 1000);
        return;
      }
      const start = performance.now();
      try {
        const values = await existingRead.current();
        if (!active) return;
        const now = performance.now();
        setHistory((previous) => previous.concat({ time: now, values }).filter(({ time }) => now - time <= 30_000).slice(-600));
        await recorder.current?.sample(values);
        if (active) timer = setTimeout(() => void sample(), Math.max(0, interval - (performance.now() - start)));
      } catch (error) {
        if (!active) return;
        setError(error instanceof Error ? error.message : String(error));
        setLive(false);
        void finishRecording();
      }
    }
    void sample();
    return () => { active = false; clearTimeout(timer); };
  }, [live, interval, finishRecording, suspended]);

  const last = history.at(-1)?.values;
  const metrics = [
    { ...signals[0], icon: Activity },
    { ...signals[1], icon: Zap },
    { ...signals[2], icon: Zap },
    { ...signals[4], icon: Thermometer },
  ];
  return (
    <section aria-labelledby="telemetry-title" className="space-y-4">
      <WorkspaceHeading id="telemetry-title" title="Live telemetry" description="Read motor measurements and plot the last 30 seconds." />
      {error ? <div role="alert" className="rounded-lg border border-border px-4 py-3 text-sm text-destructive">{error}</div> : null}
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
      <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Data source</dt>
        <dd className="font-medium">{source}</dd>
      </dl>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {metrics.map(({ key, label, unit, icon: Icon }) => (
          <div key={key} className="rounded-lg border border-border bg-card p-4">
            <dt className="flex items-center justify-between gap-2 text-sm text-muted-foreground">{label}<Icon size={16} aria-hidden="true" /></dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums">
              {last?.[key]?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? "—"}
              <span className="ml-1.5 text-xs text-muted-foreground">{unit}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-4">
          <h2 className="font-semibold">Last 30 seconds</h2>
          <div className="space-y-1.5">
            <SegmentedChoice label="Signal" value={signal.key} helpId="telemetry-signal-help"
              options={signals.map(({ key, label }) => ({ value: key, label }))}
              onChange={key => setSignal(signals.find(candidate => candidate.key === key) ?? signals[0])} />
            <ControlHelp id="telemetry-signal-help">{signal.description}</ControlHelp>
          </div>
        </div>
        <div className="p-3 sm:p-4">
          <TelemetryChart samples={history} signal={signal} />
          <div role="status" className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>{live ? "Sampling" : history.length ? "Paused" : "Ready"}</span>
            <span>{last?.fault_code === null || last?.fault_code === undefined ? "Fault status unavailable" : last.fault_code ? "Controller fault code " + last.fault_code : "No fault reported"}</span>
          </div>
        </div>
      </div>
      <footer aria-label="Telemetry controls" className="studio-telemetry-controls rounded-lg">
        <div className="grid gap-3 sm:grid-cols-2">
          <DescribedButton description={live ? "Stop requesting readings, save any active recording and keep the plot on screen." : "Poll the selected source and start a fresh 30-second plot."}
            disabled={recordingMode === "starting" || recordingMode === "finishing"} onClick={() => {
              if (live) void finishRecording();
              else { setError(""); setHistory([]); }
              setLive(!live);
            }}>
            {live ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {live ? "Pause sampling" : "Start sampling"}
          </DescribedButton>
          <DescribedButton variant="outline" description={recordingMode === "recording"
            ? "Save the captured samples in Logs and keep live sampling on."
            : "Save motor readings from this source on this device. Open or download the CSV from Logs."}
            disabled={recordingMode === "starting" || recordingMode === "finishing"}
            onClick={() => void (recordingMode === "recording" ? finishRecording() : startRecording())}>
            {recordingMode === "recording" ? <Square aria-hidden="true" /> : <Circle aria-hidden="true" />}
            {recordingMode === "recording" ? "Stop recording" : "Record telemetry"}
          </DescribedButton>
        </div>
      </footer>
    </section>
  );
}

function TelemetryChart({ samples, signal }: { samples: Sample[]; signal: Signal }) {
  const end = samples.at(-1)?.time ?? 0;
  const points = samples.flatMap(({ time, values }) => {
    const value = values[signal.key];
    return value === null ? [] : [{ elapsed: time, value }];
  });
  const last = samples.at(-1)?.values[signal.key];
  const label = signal.label + " over the last 30 seconds. Latest: " + (last == null ? "no sample" : String(last) + " " + signal.unit);
  return <SeriesChart points={points} start={end - 30_000} end={end} leftLabel="−30 s" rightLabel="Now" label={label} compact />;
}
