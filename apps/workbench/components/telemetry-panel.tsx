"use client";

import { Activity, Circle, OctagonAlert, Pause, Play, ShieldAlert, Square, Thermometer, Waves, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { SeriesChart } from "@/components/series-chart";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SegmentedChoice } from "@/components/ui/segmented-choice";
import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { TelemetryRecorder } from "@/lib/recordings";
import type { ControlCommand, MotorTelemetry, SampledPoint, SpectrumBin, WorkspaceWorker } from "@/lib/workspace";

const signals = [
  { key: "electrical_rpm", label: "Electrical speed", unit: "eRPM" },
  { key: "input_voltage_v", label: "Input voltage", unit: "V" },
  { key: "input_current_a", label: "Input current", unit: "A" },
  { key: "motor_current_a", label: "Motor current", unit: "A" },
  { key: "motor_temperature_c", label: "Motor temp", unit: "°C" },
  { key: "fet_temperature_c", label: "FET temp", unit: "°C" },
] as const;

type Signal = typeof signals[number];
type Sample = { time: number; values: MotorTelemetry };
type Tab = "live" | "controls" | "sampled";

export function TelemetryPanel({ connected, read, source, suspended, interval, worker, onSendControl, onCaptureSamples }: {
  connected: boolean;
  read: () => Promise<MotorTelemetry>;
  source: string;
  suspended: boolean;
  interval: number;
  worker?: WorkspaceWorker | null;
  onSendControl?: (command: ControlCommand) => Promise<void>;
  onCaptureSamples?: (mode: number, count: number, decimation: number) => Promise<SampledPoint[]>;
}) {
  const [tab, setTab] = useState<Tab>("live");
  const [history, setHistory] = useState<Sample[]>([]);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [recordingMode, setRecordingMode] = useState<"idle" | "starting" | "recording" | "finishing">("idle");
  const [signal, setSignal] = useState<Signal>(signals[0]);
  const [armed, setArmed] = useState(false);
  const [controlMode, setControlMode] = useState<"duty" | "current" | "current_brake" | "rpm" | "handbrake" | "position">("rpm");
  const [controlValue, setControlValue] = useState("3000");
  const [sampled, setSampled] = useState<SampledPoint[]>([]);
  const [sampleChannel, setSampleChannel] = useState<"curr1_a" | "curr2_a" | "curr3_a" | "ph1_v" | "curr_tot_a">("curr1_a");
  const [applyFilter, setApplyFilter] = useState(false);
  const [filteredValues, setFilteredValues] = useState<number[] | null>(null);
  const [spectrum, setSpectrum] = useState<SpectrumBin[]>([]);
  const [samplingWave, setSamplingWave] = useState(false);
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
    if (!connected) return;
    setRecordingMode("starting");
    setError("");
    setNotice("");
    try {
      const active = await TelemetryRecorder.start(source);
      if (!mounted.current) { await active.finish(); return; }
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
    if (!connected || !live || suspended) return;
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
  }, [connected, live, interval, finishRecording, suspended]);

  const last = history.at(-1)?.values;
  const metrics = [
    { ...signals[0], icon: Activity },
    { ...signals[1], icon: Zap },
    { ...signals[2], icon: Zap },
    { ...signals[4], icon: Thermometer },
  ];

  async function sendEstop() {
    if (!onSendControl || !connected) return;
    setError("");
    try {
      await onSendControl({ kind: "emergency_stop", duration_ms: 5000 });
      setArmed(false);
      setNotice("Emergency stop sent (COMM_MOTOR_ESTOP). Motor controls disarmed.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function applyDriveCommand() {
    if (!onSendControl || !connected || !armed) return;
    setError("");
    setNotice("");
    const num = Number(controlValue);
    if (!Number.isFinite(num)) { setError("Enter a finite control value."); return; }
    const command: ControlCommand = controlMode === "duty" ? { kind: "duty", duty: num }
      : controlMode === "current" ? { kind: "current", current_a: num }
      : controlMode === "current_brake" ? { kind: "current_brake", current_a: num }
      : controlMode === "rpm" ? { kind: "rpm", erpm: Math.round(num) }
      : controlMode === "handbrake" ? { kind: "handbrake", current_a: num }
      : { kind: "position", degrees: num };
    try {
      await onSendControl(command);
      setNotice(`Sent ${controlMode} command (${num}) to controller.`);
      if (!live) setLive(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function captureWaveforms() {
    if (!onCaptureSamples || !worker || !connected) return;
    setSamplingWave(true);
    setError("");
    try {
      const points = await onCaptureSamples(1, 256, 1);
      const raw = points.map(point => point[sampleChannel]);
      const fs = points[0]?.f_sw_hz || 20000;
      const [spec, filt] = await Promise.all([
        worker.call("computeFft", { samples: raw, sampleRateHz: fs }),
        applyFilter ? worker.call("filterSignal", { samples: raw, cutoff: 0.12, taps: 15, hamming: true }) : Promise.resolve(null),
      ]);
      setSampled(points);
      setSpectrum(spec);
      setFilteredValues(filt);
      setNotice(`Captured ${points.length} phase samples at ${(fs / 1000).toFixed(1)} kHz.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSamplingWave(false);
    }
  }

  const waveValues = filteredValues ?? sampled.map(point => point[sampleChannel]);
  const wavePoints = waveValues.map((value, idx) => ({ elapsed: idx, value }));
  const fftPoints = spectrum.slice(0, 64).map(bin => ({ elapsed: bin.frequency_hz, value: bin.magnitude }));
  const peak = spectrum.reduce<SpectrumBin | null>((best, bin) => (!best || bin.magnitude > best.magnitude ? bin : best), null);

  return (
    <section aria-labelledby="telemetry-title" className="space-y-4">
      <WorkspaceHeading id="telemetry-title" title="Live telemetry" description="Stream motor measurements, run bench controls, and inspect phase waveforms.">
        <Button type="button" size="sm" disabled={!connected || recordingMode === "starting" || recordingMode === "finishing"}
          onClick={() => {
            if (live) void finishRecording();
            else { setError(""); setHistory([]); }
            setLive(!live);
          }}>
          {live ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {live ? "Pause sampling" : "Start sampling"}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={!connected || recordingMode === "starting" || recordingMode === "finishing"}
          onClick={() => void (recordingMode === "recording" ? finishRecording() : startRecording())}>
          {recordingMode === "recording" ? <Square aria-hidden="true" /> : <Circle aria-hidden="true" />}
          {recordingMode === "recording" ? "Stop recording" : "Record CSV"}
        </Button>
        {connected && onSendControl ? (
          <Button type="button" variant="destructive" size="sm" onClick={() => void sendEstop()}>
            <OctagonAlert aria-hidden="true" />E-Stop
          </Button>
        ) : null}
      </WorkspaceHeading>

      <div className="studio-status-bar">
        <span className="text-muted-foreground">Target: <strong className="text-foreground">{connected ? source : "Not connected"}</strong></span>
        <span className="text-muted-foreground">{last?.fault_code == null ? (connected ? "Ready" : "Connect a controller to stream telemetry") : last.fault_code ? "Fault code " + last.fault_code : "No faults"}</span>
      </div>

      {error ? <div role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null}
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}

      <div className="studio-tabs" role="tablist" aria-label="Telemetry views">
        <button type="button" role="tab" className="studio-tab" aria-selected={tab === "live"} onClick={() => setTab("live")}>Live plots</button>
        <button type="button" role="tab" className="studio-tab" aria-selected={tab === "controls"} onClick={() => setTab("controls")}>Motor controls</button>
        <button type="button" role="tab" className="studio-tab" aria-selected={tab === "sampled"} onClick={() => setTab("sampled")}>Sampled data &amp; FFT</button>
      </div>

      {tab === "live" ? <>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {metrics.map(({ key, label, unit, icon: Icon }) => (
            <div key={key} className="rounded-lg border border-border bg-card p-4">
              <dt className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">{label}<Icon size={15} aria-hidden="true" /></dt>
              <dd className="mt-1.5 text-2xl font-semibold tabular-nums">
                {last?.[key]?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? "—"}
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">{unit}</span>
              </dd>
            </div>
          ))}
        </dl>
        <div className="rounded-lg border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold">Last 30 seconds</h2>
            <SegmentedChoice hideLegend label="Signal" value={signal.key}
              options={signals.map(({ key, label }) => ({ value: key, label }))}
              onChange={key => setSignal(signals.find(candidate => candidate.key === key) ?? signals[0])} />
          </div>
          <div className="p-4">
            <TelemetryChart samples={history} signal={signal} />
          </div>
        </div>
      </> : null}

      {tab === "controls" ? <section aria-label="Motor bench controls" className="space-y-4 rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">Motor bench controls</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Send real-time VESC drive commands (Duty, Current, Brake, eRPM, Handbrake, Position) or trigger Emergency Stop.</p>
          </div>
          <Button type="button" variant="destructive" size="sm" disabled={!connected || !onSendControl} onClick={() => void sendEstop()}>
            <OctagonAlert aria-hidden="true" />Emergency stop
          </Button>
        </div>
        <div className="studio-safety-banner text-sm">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="size-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <label className="flex items-center gap-2.5 font-medium">
              <Checkbox checked={armed} disabled={!connected} onChange={event => setArmed(event.currentTarget.checked)} />
              Arm live motor output (confirm wheel or propeller is free to spin safely)
            </label>
          </div>
          <span className={armed ? "rounded-lg border border-[var(--warning)]/50 bg-[var(--warning)]/20 px-2 py-0.5 font-mono text-xs font-semibold text-[var(--warning)]" : "font-mono text-xs text-muted-foreground"}>
            {armed ? "OUTPUT ARMED" : "SAFE / DISARMED"}
          </span>
        </div>
        <div className="grid items-end gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label htmlFor="motor-control-mode" className="text-xs font-medium">Command mode</label>
            <Select id="motor-control-mode" value={controlMode} disabled={!connected}
              onChange={event => {
                const next = event.currentTarget.value as typeof controlMode;
                setControlMode(next);
                setControlValue(next === "duty" ? "0.15" : next === "rpm" ? "3000" : next === "position" ? "90" : "5");
              }}>
              <option value="duty">Duty cycle (-1.0 to 1.0)</option>
              <option value="current">Motor current (A)</option>
              <option value="current_brake">Brake current (A)</option>
              <option value="rpm">Electrical RPM (eRPM)</option>
              <option value="handbrake">Handbrake current (A)</option>
              <option value="position">PID position (0–360°)</option>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="motor-control-value" className="text-xs font-medium">Target value</label>
            <Input id="motor-control-value" type="number" step="any" value={controlValue} disabled={!connected}
              onChange={event => setControlValue(event.currentTarget.value)} />
          </div>
          <Button type="button" disabled={!connected || !armed || !onSendControl} onClick={() => void applyDriveCommand()}>
            Send command
          </Button>
        </div>
      </section> : null}

      {tab === "sampled" ? <section aria-label="Sampled data and FFT" className="space-y-4 rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Sampled phase data &amp; FFT spectrum</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Capture high-rate motor phase currents and voltages via COMM_SAMPLE_PRINT with Hann-windowed FFT and FIR filtering.</p>
          </div>
          <Button type="button" size="sm" disabled={!connected || samplingWave || !onCaptureSamples} onClick={() => void captureWaveforms()}>
            <Waves aria-hidden="true" />{samplingWave ? "Capturing…" : "Capture phase samples"}
          </Button>
        </div>
        {sampled.length ? <>
          <div className="flex flex-wrap items-end justify-between gap-3 border-t border-border pt-4">
            <div className="space-y-1">
              <label htmlFor="sampled-channel" className="text-xs font-medium">Channel</label>
              <Select id="sampled-channel" value={sampleChannel} onChange={async event => {
                const next = event.currentTarget.value as typeof sampleChannel;
                setSampleChannel(next);
                if (!worker || !sampled.length) return;
                const raw = sampled.map(point => point[next]);
                const fs = sampled[0]?.f_sw_hz || 20000;
                const [spec, filt] = await Promise.all([
                  worker.call("computeFft", { samples: raw, sampleRateHz: fs }),
                  applyFilter ? worker.call("filterSignal", { samples: raw, cutoff: 0.12, taps: 15, hamming: true }) : Promise.resolve(null),
                ]);
                setSpectrum(spec);
                setFilteredValues(filt);
              }}>
                <option value="curr1_a">Phase 1 current (A)</option>
                <option value="curr2_a">Phase 2 current (A)</option>
                <option value="curr3_a">Phase 3 current (A)</option>
                <option value="ph1_v">Phase 1 voltage (V)</option>
                <option value="curr_tot_a">Total current (A)</option>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={applyFilter} onChange={async event => {
                const next = event.currentTarget.checked;
                setApplyFilter(next);
                if (!worker || !sampled.length) { setFilteredValues(null); return; }
                const raw = sampled.map(point => point[sampleChannel]);
                setFilteredValues(next ? await worker.call("filterSignal", { samples: raw, cutoff: 0.12, taps: 15, hamming: true }) : null);
              }} />
              15-tap Hamming FIR low-pass filter
            </label>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Time-domain waveform ({sampled.length} samples)</p>
              <SeriesChart points={wavePoints} start={0} end={Math.max(1, sampled.length - 1)} leftLabel="0" rightLabel={String(sampled.length - 1)} label="Sampled phase waveform" compact />
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">
                FFT magnitude spectrum {peak ? `· Peak ${peak.frequency_hz.toFixed(0)} Hz (${peak.magnitude.toFixed(2)})` : ""}
              </p>
              <SeriesChart points={fftPoints} start={0} end={fftPoints.at(-1)?.elapsed ?? 1} leftLabel="0 Hz" rightLabel={(fftPoints.at(-1)?.elapsed ?? 0).toFixed(0) + " Hz"} label="FFT magnitude spectrum" compact />
            </div>
          </div>
        </> : <p className="text-sm text-muted-foreground">{connected ? "Click Capture phase samples to trigger a 256-sample capture from the controller." : "Connect a controller to capture sampled phase waveforms."}</p>}
      </section> : null}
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
