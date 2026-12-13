"use client";

import { ClipboardCheck, Crosshair, Pause, Play, RefreshCw, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ControlHelp } from "@/components/control-help";
import { GnssMap, type GnssTrackPoint } from "@/components/gnss-map";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type { ControlCommand, DiagnosticKind, DiagnosticSnapshot, ImuCalibration, InputMapping, InputRange } from "@/lib/workspace";

const tabs = [
  ["bms", "BMS"],
  ["imu", "IMU"],
  ["stats", "Ride stats"],
  ["gnss", "GNSS"],
  ["ppm", "PPM input"],
  ["adc", "ADC inputs"],
  ["nunchuk", "Nunchuk"],
] as const;

type Field = readonly [key: string, label: string, unit?: string, scale?: number];
type Measurement = readonly [label: string, value: unknown, unit?: string];
type Capture = {
  primary: InputRange | null;
  secondary: InputRange | null;
  neutral: number | null;
  includeSecondary: boolean;
};

function includeSample(range: InputRange | null, sample: number): InputRange {
  return range ? { min: Math.min(range.min, sample), max: Math.max(range.max, sample) } : { min: sample, max: sample };
}

function rawInput(snapshot: DiagnosticSnapshot | null) {
  if (snapshot?.kind === "ppm" && snapshot.values.pulse_ms >= 0.001) return snapshot.values.pulse_ms;
  if (snapshot?.kind === "adc" && snapshot.values.voltage_1_v >= 0) return snapshot.values.voltage_1_v;
  return null;
}

function includeInput(state: Capture, snapshot: DiagnosticSnapshot): Capture {
  const raw = rawInput(snapshot);
  if (raw === null) return state;
  return {
    ...state,
    primary: includeSample(state.primary, raw),
    secondary: snapshot.kind === "adc" && snapshot.values.voltage_2_v >= 0
      ? includeSample(state.secondary, snapshot.values.voltage_2_v) : state.secondary,
  };
}

const bmsFields: Field[] = [
  ["pack_voltage_v", "Pack voltage", "V"], ["charge_voltage_v", "Charge voltage", "V"],
  ["input_current_a", "Input current", "A"], ["measured_current_a", "Measured current", "A"],
  ["charge_ratio", "State of charge", "%", 100], ["health_ratio", "State of health", "%", 100],
  ["amp_hours", "Amp-hours", "Ah"], ["watt_hours", "Watt-hours", "Wh"],
  ["chip_temperature_c", "Monitor temp", "°C"], ["highest_cell_temperature_c", "Max cell temp", "°C"],
  ["humidity_percent", "Humidity", "%"], ["status", "BMS status"],
];

const totalFields: Field[] = [
  ["amp_hours_charged", "Total charge", "Ah"], ["watt_hours_charged", "Charge energy", "Wh"],
  ["amp_hours_discharged", "Total discharge", "Ah"], ["watt_hours_discharged", "Discharge energy", "Wh"],
];

const statsFields: Field[] = [
  ["average_speed_m_s", "Average speed", "m/s"], ["peak_speed_m_s", "Peak speed", "m/s"],
  ["average_power_w", "Average power", "W"], ["peak_power_w", "Peak power", "W"],
  ["average_current_a", "Average current", "A"], ["peak_current_a", "Peak current", "A"],
  ["average_fet_temperature_c", "Avg FET temp", "°C"], ["peak_fet_temperature_c", "Peak FET temp", "°C"],
  ["average_motor_temperature_c", "Avg motor temp", "°C"], ["peak_motor_temperature_c", "Peak motor temp", "°C"],
  ["elapsed_s", "Elapsed time", "s"],
];

const gnssFields: Field[] = [
  ["latitude_deg", "Latitude", "°"], ["longitude_deg", "Longitude", "°"],
  ["altitude_m", "Altitude", "m"], ["speed_m_s", "Ground speed", "m/s"],
  ["horizontal_dilution", "HDOP"], ["age_s", "Fix age", "s"],
  ["year", "Year"], ["month", "Month"], ["day", "Day"],
];

function measurements(values: Record<string, unknown>, fields: Field[]): Measurement[] {
  return fields.map(([key, label, unit, scale = 1]) => {
    const value = values[key];
    return [label, typeof value === "number" ? value * scale : value, unit];
  });
}

function format(value: unknown, unit?: string) {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value !== "number") return "—";
  const digits = unit === "°" ? 7 : 3;
  return value.toLocaleString(undefined, { maximumFractionDigits: digits }) + (unit ? " " + unit : "");
}

function Readings({ rows }: { rows: Measurement[] }) {
  return <dl className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
    {rows.map(([label, value, unit]) => <div key={label} className="bg-card px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words font-medium tabular-nums">{format(value, unit)}</dd>
    </div>)}
  </dl>;
}

function Details({ snapshot }: { snapshot: DiagnosticSnapshot }) {
  switch (snapshot.kind) {
    case "ppm":
      return <Readings rows={[
        ["Decoded PPM level", snapshot.values.level * 100, "%"],
        ["Last pulse width", snapshot.values.pulse_ms, "ms"],
      ]} />;
    case "adc":
      return <Readings rows={[
        ["ADC 1 level", snapshot.values.level_1 * 100, "%"],
        ["ADC 1 voltage", snapshot.values.voltage_1_v, "V"],
        ["ADC 2 level", snapshot.values.level_2 * 100, "%"],
        ["ADC 2 voltage", snapshot.values.voltage_2_v, "V"],
      ]} />;
    case "nunchuk":
      return <Readings rows={[["Joystick level", snapshot.values.level * 100, "%"]]} />;
    case "stats":
      return <Readings rows={measurements(snapshot.values, statsFields)} />;
    case "gnss":
      return <Readings rows={measurements(snapshot.values, gnssFields)} />;
    case "imu": {
      const values = snapshot.values;
      const axes = ["X", "Y", "Z"];
      const vector = (labels: string[], data: (number | null)[], unit?: string): Measurement[] =>
        labels.map((label, index) => [label, data[index], unit]);
      const rollDeg = ((values.attitude_rad[0] ?? 0) * 180) / Math.PI;
      const pitchDeg = ((values.attitude_rad[1] ?? 0) * 180) / Math.PI;
      const yawDeg = ((values.attitude_rad[2] ?? 0) * 180) / Math.PI;
      const pitchShift = Math.max(-28, Math.min(28, pitchDeg * 0.6));
      return <>
        <div className="grid items-center gap-4 rounded-lg border border-border bg-card p-4 sm:grid-cols-[auto_1fr]">
          <svg viewBox="0 0 120 120" className="size-24 shrink-0" role="img" aria-label={`IMU attitude roll ${rollDeg.toFixed(1)}°, pitch ${pitchDeg.toFixed(1)}°, yaw ${yawDeg.toFixed(1)}°`}>
            <defs><clipPath id="imu-horizon-clip"><circle cx="60" cy="60" r="52" /></clipPath></defs>
            <circle cx="60" cy="60" r="54" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" />
            <g clipPath="url(#imu-horizon-clip)">
              <g transform={`rotate(${-rollDeg} 60 60) translate(0 ${pitchShift})`}>
                <rect x="-20" y="-20" width="160" height="80" fill="#1d2b3a" />
                <rect x="-20" y="60" width="160" height="80" fill="#2a241d" />
                <line x1="-20" y1="60" x2="140" y2="60" stroke="#fafafa" strokeWidth="1.5" />
              </g>
            </g>
            <path d="M36 60 H52 M68 60 H84 M60 54 V66" stroke="#fafafa" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div><dt className="text-xs text-muted-foreground">Roll</dt><dd className="mt-1 font-semibold tabular-nums">{rollDeg.toFixed(1)}°</dd></div>
            <div><dt className="text-xs text-muted-foreground">Pitch</dt><dd className="mt-1 font-semibold tabular-nums">{pitchDeg.toFixed(1)}°</dd></div>
            <div><dt className="text-xs text-muted-foreground">Yaw</dt><dd className="mt-1 font-semibold tabular-nums">{yawDeg.toFixed(1)}°</dd></div>
          </dl>
        </div>
        <Readings rows={[
          ...vector(axes.map(axis => "Accel " + axis), values.acceleration_g, "g"),
          ...vector(axes.map(axis => "Gyro " + axis), values.rotation_deg_s, "°/s"),
          ...vector(axes.map(axis => "Mag " + axis), values.magnetic_field),
          ...vector(["W", ...axes].map(axis => "Quat " + axis), values.quaternion),
        ]} />
      </>;
    }
    case "bms": {
      const values = snapshot.values;
      const voltages = values.cells.map(c => c.voltage_v);
      const minV = voltages.length ? Math.min(...voltages) : 0;
      const maxV = voltages.length ? Math.max(...voltages) : 0;
      const deltaMv = (maxV - minV) * 1000;
      return <>
        <Readings rows={[
          ...measurements(values, bmsFields),
          ...measurements(values.totals ?? {}, totalFields),
        ]} />
        {values.cells.length > 0 ? <section className="space-y-3 rounded-lg border border-border bg-card p-4" aria-labelledby="cell-voltages">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="cell-voltages" className="text-sm font-semibold">Cell voltages ({values.cells.length}S)</h2>
            <p className="text-xs text-muted-foreground tabular-nums">
              Min {minV.toFixed(3)} V · Max {maxV.toFixed(3)} V · Spread {deltaMv.toFixed(1)} mV
            </p>
          </div>
          <div className="grid gap-2" aria-label="Cell balance bars">
            {values.cells.map((cell, index) => {
              const pct = Math.max(0, Math.min(100, ((cell.voltage_v - 2.8) / (4.25 - 2.8)) * 100));
              return <div key={index} className="grid grid-cols-[4rem_1fr_auto] items-center gap-3 text-xs">
                <span className="text-muted-foreground">Cell {index + 1}</span>
                <div className="h-2 overflow-hidden rounded-lg bg-muted">
                  <div className={"h-full rounded-lg " + (cell.balancing ? "bg-foreground" : "bg-muted-foreground")} style={{ width: `${pct}%` }} />
                </div>
                <span className="font-mono tabular-nums">{cell.voltage_v.toFixed(3)} V{cell.balancing ? " · Bal" : ""}</span>
              </div>;
            })}
          </div>
        </section> : null}
        {values.sensor_temperatures_c.length > 0 ? <section className="space-y-2" aria-labelledby="bms-sensors">
          <h2 id="bms-sensors" className="text-sm font-semibold">Temperature sensors</h2>
          <Readings rows={values.sensor_temperatures_c.map((temperature, index) => ["Sensor " + (index + 1), temperature, "°C"])} />
        </section> : null}
      </>;
    }
  }
}

export function DiagnosticsPanel({ connected, read, source, suspended, onSendControl, onCalibrateImu, mappingMessage, onStageMapping }: {
  connected: boolean;
  read: (kind: DiagnosticKind) => Promise<DiagnosticSnapshot>;
  source: string;
  suspended: boolean;
  onSendControl?: (command: ControlCommand) => Promise<void>;
  onCalibrateImu?: (yawDeg: number) => Promise<ImuCalibration>;
  mappingMessage: (kind: InputMapping["kind"], secondary: boolean) => string | null;
  onStageMapping: (input: InputMapping) => Promise<void>;
}) {
  const [kind, setKind] = useState<DiagnosticKind>("bms");
  const [snapshot, setSnapshot] = useState<DiagnosticSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [monitoring, setMonitoring] = useState(false);
  const [capture, setCapture] = useState<Capture | null>(null);
  const [gnssTrail, setGnssTrail] = useState<GnssTrackPoint[]>([]);
  const [imuYaw, setImuYaw] = useState("0");
  const [imuCal, setImuCal] = useState<ImuCalibration | null>(null);
  const existingRead = useRef(read);
  useEffect(() => { existingRead.current = read; }, [read]);

  function recordGnss(values: DiagnosticSnapshot) {
    if (values.kind !== "gnss") return;
    const { latitude_deg, longitude_deg, speed_m_s, altitude_m } = values.values;
    if (typeof latitude_deg === "number" && typeof longitude_deg === "number" && (Math.abs(latitude_deg) > 0.0001 || Math.abs(longitude_deg) > 0.0001)) {
      const speed = typeof speed_m_s === "number" ? speed_m_s : null;
      const altitude = typeof altitude_m === "number" ? altitude_m : null;
      setGnssTrail(prev => {
        const last = prev[prev.length - 1];
        if (last && last.lat === latitude_deg && last.lon === longitude_deg) return prev;
        return [...prev.slice(-999), { lat: latitude_deg, lon: longitude_deg, speed, altitude }];
      });
    }
  }

  useEffect(() => {
    if (!connected || !monitoring || suspended) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function monitor() {
      if (document.hidden) { timer = setTimeout(() => void monitor(), 1000); return; }
      try {
        const values = await existingRead.current(kind);
        if (!active) return;
        setSnapshot(values);
        recordGnss(values);
        setCapture(current => current ? includeInput(current, values) : current);
        timer = setTimeout(() => void monitor(), 200);
      } catch (reason) {
        if (!active) return;
        setSnapshot(null);
        setCapture(null);
        setError(reason instanceof Error ? reason.message : String(reason));
        setMonitoring(false);
      }
    }
    void monitor();
    return () => { active = false; clearTimeout(timer); };
  }, [connected, kind, monitoring, suspended]);

  const isInput = kind === "ppm" || kind === "adc" || kind === "nunchuk";

  async function refresh() {
    if (!connected) return;
    setBusy(true);
    setError("");
    setNotice("");
    setSnapshot(null);
    try {
      const next = await read(kind);
      setSnapshot(next);
      recordGnss(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function runControl(command: ControlCommand, message: string) {
    if (!onSendControl || !connected) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await onSendControl(command);
      setNotice(message);
      setSnapshot(await read(kind));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function runImuCalibration() {
    if (!onCalibrateImu || !connected) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const yaw = Number(imuYaw);
      const result = await onCalibrateImu(Number.isFinite(yaw) ? yaw : 0);
      setImuCal(result);
      setNotice("IMU calibration offsets captured from controller.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <section aria-labelledby="diagnostics-title" className="space-y-4">
    <WorkspaceHeading id="diagnostics-title" title="Diagnostics" description="Inspect BMS, IMU, ride statistics, GNSS, and calibrate control inputs.">
      <Button type="button" size="sm" disabled={!connected || busy || monitoring} onClick={() => void refresh()}>
        <RefreshCw aria-hidden="true" />Read snapshot
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={!connected || busy}
        onClick={() => {
          if (!monitoring) { setError(""); setSnapshot(null); }
          setMonitoring(!monitoring);
        }}>
        {monitoring ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        {monitoring ? (isInput ? "Stop monitoring" : "Stop live poll") : (isInput ? "Monitor input" : "Live poll")}
      </Button>
    </WorkspaceHeading>

    <div className="studio-status-bar">
      <span className="text-muted-foreground">Target: <strong className="text-foreground">{connected ? source : "Not connected"}</strong></span>
      <span role="status" className="text-muted-foreground">{monitoring ? "Monitoring input" : busy ? "Reading…" : snapshot ? "Snapshot received" : connected ? "Ready" : "Connect a controller"}</span>
    </div>

    <div className="studio-tabs" role="tablist" aria-label="Diagnostic data">
      {tabs.map(([id, label]) => (
        <button key={id} type="button" role="tab" className="studio-tab" aria-selected={kind === id}
          disabled={busy || monitoring}
          onClick={() => { setKind(id); setSnapshot(null); setCapture(null); setError(""); setNotice(""); }}>
          {label}
        </button>
      ))}
    </div>

    {error ? <p role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</p> : null}
    {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
    {snapshot ? <Details snapshot={snapshot} /> : null}
    {kind === "gnss" && gnssTrail.length > 0 ? (
      <div className="space-y-2">
        <GnssMap points={gnssTrail} title="Live GNSS Position" />
        <Button type="button" variant="outline" size="sm" onClick={() => setGnssTrail([])}>Clear trail</Button>
      </div>
    ) : null}

    {connected && onSendControl && kind === "bms" ? <section aria-label="BMS controls" className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">BMS controls</h2>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => void runControl({ kind: "bms_set_charge_allowed", allowed: snapshot?.kind === "bms" && snapshot.values.status === "Charge Disabled" }, "Updated BMS charge-allowed state.")}>
          Toggle charge allowed
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => void runControl({ kind: "bms_force_balance", enabled: !(snapshot?.kind === "bms" && snapshot.values.status === "Balancing") }, "Updated BMS force-balance mode.")}>
          Toggle force balance
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => void runControl({ kind: "bms_reset_counters", ah: true, wh: true }, "Reset BMS Ah and Wh counters.")}>
          <RotateCcw aria-hidden="true" />Reset counters
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => void runControl({ kind: "bms_zero_current_offset" }, "Zeroed BMS current offset.")}>
          Zero current offset
        </Button>
      </div>
    </section> : null}

    {connected && onCalibrateImu && kind === "imu" ? <section aria-label="IMU calibration" className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">IMU calibration</h2>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="imu-cal-yaw" className="text-xs font-medium">Reference yaw (°)</label>
          <Input id="imu-cal-yaw" type="number" min={-360} max={360} step="any" value={imuYaw} onChange={event => setImuYaw(event.currentTarget.value)} className="w-32" />
        </div>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void runImuCalibration()}>Calibrate IMU</Button>
      </div>
      {imuCal ? <Readings rows={[
        ["Roll offset", imuCal.roll_deg, "°"],
        ["Pitch offset", imuCal.pitch_deg, "°"],
        ["Yaw offset", imuCal.yaw_deg, "°"],
        ["Accel X/Y/Z", `${imuCal.accel_offset_g.map(v => v.toFixed(4)).join(", ")} g`],
        ["Gyro X/Y/Z", `${imuCal.gyro_offset_deg_s.map(v => v.toFixed(4)).join(", ")} °/s`],
      ]} /> : null}
    </section> : null}

    {connected && onSendControl && kind === "stats" ? <section aria-label="Statistics controls" className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Ride statistics</h2>
      <Button type="button" variant="outline" size="sm" disabled={busy}
        onClick={() => void runControl({ kind: "reset_stats", ack: true }, "Reset controller ride statistics.")}>
        <RotateCcw aria-hidden="true" />Reset statistics
      </Button>
    </section> : null}

    {kind === "ppm" || kind === "adc" ? <InputCapture connected={connected} kind={kind} snapshot={snapshot} capture={capture}
      monitoring={monitoring} busy={busy}
      onChange={changes => setCapture(current => current ? { ...current, ...changes } : current)}
      mappingMessage={mappingMessage(kind, capture?.includeSecondary ?? false)} onStage={onStageMapping}
      onStart={() => {
        setError("");
        setSnapshot(null);
        setCapture({ primary: null, secondary: null, neutral: null, includeSecondary: false });
        setMonitoring(true);
      }} /> : null}
  </section>;
}

function InputCapture({ connected, kind, snapshot, capture, monitoring, busy, onChange, onStart, mappingMessage, onStage }: {
  connected: boolean;
  kind: InputMapping["kind"];
  snapshot: DiagnosticSnapshot | null;
  capture: Capture | null;
  monitoring: boolean;
  busy: boolean;
  onChange: (changes: Partial<Pick<Capture, "neutral" | "includeSecondary">>) => void;
  onStart: () => void;
  mappingMessage: string | null;
  onStage: (input: InputMapping) => Promise<void>;
}) {
  const unit = kind === "ppm" ? "ms" : "V";
  const raw = rawInput(snapshot);
  const range = capture?.primary;
  const secondary = capture?.secondary;
  const currentInside = range && raw !== null && range.min < raw && raw < range.max;
  const input: InputMapping | null = capture && range && capture.neutral !== null && (!capture.includeSecondary || secondary)
    ? kind === "ppm" ? { kind, travel: range, neutral: capture.neutral }
      : { kind, travel: range, neutral: capture.neutral, second_channel: capture.includeSecondary ? secondary ?? null : null }
    : null;

  return <section aria-labelledby="input-capture" className="space-y-4 rounded-lg border border-border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="input-capture" className="text-sm font-semibold">Input endpoint calibration</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">Sweep the control through full travel, then capture or compute neutral.</p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={!connected || busy} onClick={onStart}>
        <Crosshair aria-hidden="true" />{capture ? "Restart capture" : "Start range capture"}
      </Button>
    </div>
    {capture ? <>
      <Readings rows={[
        ["Measured min", range?.min, unit],
        ["Measured max", range?.max, unit],
        ["Selected neutral", capture.neutral, unit],
        ...(kind === "adc" ? [
          ["ADC 2 min", secondary?.min, unit],
          ["ADC 2 max", secondary?.max, unit],
        ] satisfies Measurement[] : []),
      ]} />
      {kind === "adc" ? <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={capture.includeSecondary}
          aria-describedby="adc-2-help" onChange={event => onChange({ includeSecondary: event.currentTarget.checked })} />
          Include ADC 2 endpoints
        </label>
        <ControlHelp id="adc-2-help">Include the second analog channel if its measured travel exceeds 0.3 V.</ControlHelp>
      </div> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={!monitoring || !currentInside} onClick={() => onChange({ neutral: raw })}>Capture neutral</Button>
        <Button type="button" variant="outline" size="sm" disabled={!range || range.min === range.max} onClick={() => {
          if (range) onChange({ neutral: range.min + (range.max - range.min) / 2 });
        }}>Use midpoint</Button>
        <Button type="button" size="sm" disabled={busy || monitoring || !input || mappingMessage !== null}
          onClick={() => { if (input) void onStage(input); }}>
          <ClipboardCheck aria-hidden="true" />Review input mapping
        </Button>
      </div>
      {mappingMessage ? <p className="text-xs text-muted-foreground">{mappingMessage}</p> : null}
    </> : null}
  </section>;
}
