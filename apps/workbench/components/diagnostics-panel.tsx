"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { ClipboardCheck, Crosshair, Pause, Play, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import type { DiagnosticKind, DiagnosticSnapshot, InputMapping, InputRange } from "@/lib/workspace";

const tabs = [
  ["bms", "Battery management", "Read pack voltage, individual cell voltages, temperatures and balancing status."],
  ["imu", "IMU", "Read orientation, acceleration, rotation and magnetic field measurements."],
  ["stats", "Ride statistics", "Read the controller’s averages, peaks and elapsed time."],
  ["gnss", "GNSS", "Read the latest location, movement and fix age reported by the controller."],
  ["ppm", "PPM input", "Read the receiver’s last pulse width and the current value decoded using the controller’s PPM settings."],
  ["adc", "Analog (ADC) inputs", "Read both analog channels to see the measured voltages and the levels calculated from the controller’s input settings."],
  ["nunchuk", "Nunchuk input", "Read the current decoded position of the Nunchuk joystick’s forward and reverse axis."],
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
  return range ? { min: Math.min(range.min, sample), max: Math.max(range.max, sample) }
    : { min: sample, max: sample };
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
  ["amp_hours", "Amp-hour counter", "Ah"], ["watt_hours", "Watt-hour counter", "Wh"],
  ["chip_temperature_c", "Monitor temperature", "°C"],
  ["humidity_sensor_temperature_c", "Humidity sensor temperature", "°C"],
  ["highest_cell_temperature_c", "Highest cell temperature", "°C"],
  ["humidity_percent", "Humidity", "%"], ["pressure_pa", "Pressure", "Pa"],
  ["can_id", "CAN ID"], ["data_version", "Data version"], ["status", "Battery status"],
];

const totalFields: Field[] = [
  ["amp_hours_charged", "Total charge", "Ah"], ["watt_hours_charged", "Total charge energy", "Wh"],
  ["amp_hours_discharged", "Total discharge", "Ah"], ["watt_hours_discharged", "Total discharge energy", "Wh"],
];

const statsFields: Field[] = [
  ["average_speed_m_s", "Average speed", "m/s"], ["peak_speed_m_s", "Peak speed", "m/s"],
  ["average_power_w", "Average power", "W"], ["peak_power_w", "Peak power", "W"],
  ["average_current_a", "Average current", "A"], ["peak_current_a", "Peak current", "A"],
  ["average_fet_temperature_c", "Average FET temperature", "°C"], ["peak_fet_temperature_c", "Peak FET temperature", "°C"],
  ["average_motor_temperature_c", "Average motor temperature", "°C"], ["peak_motor_temperature_c", "Peak motor temperature", "°C"],
  ["elapsed_s", "Elapsed time", "s"],
];

const gnssFields: Field[] = [
  ["latitude_deg", "Latitude", "°"], ["longitude_deg", "Longitude", "°"],
  ["altitude_m", "Altitude", "m"], ["speed_m_s", "Ground speed", "m/s"],
  ["horizontal_dilution", "Horizontal dilution of precision"], ["age_s", "Fix age", "s"],
  ["year", "Fix year"], ["month", "Fix month"], ["day", "Fix day"],
  ["milliseconds_today", "Milliseconds since midnight", "ms"],
];

function measurements(values: Record<string, unknown>, fields: Field[]): Measurement[] {
  return fields.map(([key, label, unit, scale = 1]) => {
    const value = values[key];
    return [label, typeof value === "number" ? value * scale : value, unit];
  });
}

function format(value: unknown, unit?: string) {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value !== "number") return "Unavailable";
  const digits = unit === "°" ? 7 : 3;
  return value.toLocaleString(undefined, { maximumFractionDigits: digits }) + (unit ? " " + unit : "");
}

function Readings({ rows }: { rows: Measurement[] }) {
  return <dl className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
    {rows.map(([label, value, unit]) => <div key={label} className="bg-card px-4 py-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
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
        ["ADC 1 decoded level", snapshot.values.level_1 * 100, "%"],
        ["ADC 1 voltage", snapshot.values.voltage_1_v, "V"],
        ["ADC 2 decoded level", snapshot.values.level_2 * 100, "%"],
        ["ADC 2 voltage", snapshot.values.voltage_2_v, "V"],
      ]} />;
    case "nunchuk":
      return <Readings rows={[["Decoded joystick level", snapshot.values.level * 100, "%"]]} />;
    case "stats":
      return <Readings rows={measurements(snapshot.values, statsFields)} />;
    case "gnss":
      return <Readings rows={measurements(snapshot.values, gnssFields)} />;
    case "imu": {
      const values = snapshot.values;
      const axes = ["X", "Y", "Z"];
      const vector = (labels: string[], data: (number | null)[], unit?: string): Measurement[] =>
        labels.map((label, index) => [label, data[index], unit]);
      return <Readings rows={[
        ...vector(["Roll", "Pitch", "Yaw"], values.attitude_rad, "rad"),
        ...vector(axes.map(axis => "Acceleration " + axis), values.acceleration_g, "g"),
        ...vector(axes.map(axis => "Rotation " + axis), values.rotation_deg_s, "°/s"),
        ...vector(axes.map(axis => "Magnetic field " + axis), values.magnetic_field),
        ...vector(["W", ...axes].map(axis => "Quaternion " + axis), values.quaternion),
        ["Controller ID", values.controller_id],
      ]} />;
    }
    case "bms": {
      const values = snapshot.values;
      return <>
        <Readings rows={[
          ...measurements(values, bmsFields),
          ...measurements(values.totals ?? {}, totalFields),
        ]} />
        {values.cells.length > 0 ? <section className="space-y-2" aria-labelledby="cell-voltages">
          <h2 id="cell-voltages" className="text-lg font-semibold">Cell voltages</h2>
          <Readings rows={values.cells.map((cell, index) => [
            "Cell " + (index + 1),
            format(cell.voltage_v, "V") + (cell.balancing ? " · Balancing" : ""),
          ])} />
        </section> : null}
        {values.sensor_temperatures_c.length > 0 ? <section className="space-y-2" aria-labelledby="bms-sensors">
          <h2 id="bms-sensors" className="text-lg font-semibold">Temperature sensors</h2>
          <Readings rows={values.sensor_temperatures_c.map((temperature, index) => ["Sensor " + (index + 1), temperature, "°C"])} />
        </section> : null}
      </>;
    }
  }
}

export function DiagnosticsPanel({ read, source, suspended, mappingMessage, onStageMapping }: {
  read: (kind: DiagnosticKind) => Promise<DiagnosticSnapshot>;
  source: string;
  suspended: boolean;
  mappingMessage: (kind: InputMapping["kind"], secondary: boolean) => string | null;
  onStageMapping: (input: InputMapping) => Promise<void>;
}) {
  const [kind, setKind] = useState<DiagnosticKind>("bms");
  const [snapshot, setSnapshot] = useState<DiagnosticSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [monitoring, setMonitoring] = useState(false);
  const [capture, setCapture] = useState<Capture | null>(null);
  const existingRead = useRef(read);
  useEffect(() => { existingRead.current = read; }, [read]);

  useEffect(() => {
    if (!monitoring || suspended) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function monitor() {
      if (document.hidden) {
        timer = setTimeout(() => void monitor(), 1000);
        return;
      }
      try {
        const values = await existingRead.current(kind);
        if (!active) return;
        setSnapshot(values);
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
  }, [kind, monitoring, suspended]);

  const isInput = kind === "ppm" || kind === "adc" || kind === "nunchuk";

  async function refresh() {
    setBusy(true);
    setError("");
    setSnapshot(null);
    try {
      setSnapshot(await read(kind));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <section aria-labelledby="diagnostics-title" className="space-y-4">
    <WorkspaceHeading id="diagnostics-title" title="Controller diagnostics" description="Read battery, IMU, ride, location and control input measurements from the current source.">
      <p className="text-sm text-muted-foreground">{source}</p>
    </WorkspaceHeading>
    <div className="flex flex-wrap items-start gap-4">
      <div className="space-y-1.5">
        <label className="flex flex-col gap-1 text-sm font-medium">
        Diagnostic data
        <Select aria-describedby="diagnostic-kind-help" value={kind} disabled={busy || monitoring}
          onChange={event => {
            setKind(event.target.value as DiagnosticKind);
            setSnapshot(null);
            setCapture(null);
            setError("");
          }}>
          {tabs.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>
        </label>
        <ControlHelp id="diagnostic-kind-help">{tabs.find(([id]) => id === kind)?.[2]}</ControlHelp>
      </div>
      <DescribedButton description="Request one set of readings. Use the button again for a fresh snapshot." disabled={busy || monitoring} onClick={() => void refresh()}>
        <RefreshCw aria-hidden="true" /> Read snapshot
      </DescribedButton>
      {isInput ? <DescribedButton variant="outline" description={monitoring
        ? "Stop polling and keep the last values visible."
        : "Poll the selected input to see how its readings respond to changes in the signal."}
        disabled={busy} onClick={() => {
          if (!monitoring) { setError(""); setSnapshot(null); }
          setMonitoring(!monitoring);
        }}>
        {monitoring ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        {monitoring ? "Stop monitoring" : "Monitor input"}
      </DescribedButton> : null}
      <p role="status" className="text-sm text-muted-foreground">{monitoring ? "Monitoring input" : busy ? "Reading…" : snapshot ? "Snapshot received" : ""}</p>
    </div>
    {error ? <p role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</p> : null}
    {snapshot ? <Details snapshot={snapshot} /> : null}
    {kind === "ppm" || kind === "adc" ? <InputCapture kind={kind} snapshot={snapshot} capture={capture}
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

function InputCapture({ kind, snapshot, capture, monitoring, busy, onChange, onStart, mappingMessage, onStage }: {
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
  const description = mappingMessage ?? (monitoring ? "Stop monitoring to freeze the measured values before review."
    : "Stage the measured endpoints and neutral in the application draft and open change review.");

  return <section aria-labelledby="input-capture" className="space-y-4 rounded-lg border border-border bg-card p-4">
    <div className="space-y-1">
      <h2 id="input-capture" className="font-semibold">Input mapping</h2>
      <p className="text-sm text-muted-foreground">Prevent motor output before moving the controls. Sweep through the full travel to measure the endpoints, then choose the neutral position.</p>
      <p className="text-sm text-muted-foreground">{kind === "ppm"
        ? "PPM travel must span more than 0.4 ms."
        : "ADC 1 travel must span more than 0.3 V. Include ADC 2 only if you measured a second input through its full travel."}</p>
    </div>
    <DescribedButton variant="outline" description="Start a fresh capture of raw measurements from the current source." disabled={busy} onClick={onStart}>
      <Crosshair aria-hidden="true" />{capture ? "Restart range capture" : "Start range capture"}
    </DescribedButton>
    {capture ? <>
      <Readings rows={[
        ["Measured minimum", range?.min, unit],
        ["Measured maximum", range?.max, unit],
        ["Selected neutral", capture.neutral, unit],
        ...(kind === "adc" ? [
          ["ADC 2 minimum", secondary?.min, unit],
          ["ADC 2 maximum", secondary?.max, unit],
        ] satisfies Measurement[] : []),
      ]} />
      {kind === "adc" ? <div className="space-y-1.5">
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={capture.includeSecondary}
          aria-describedby="adc-2-help" onChange={event => onChange({ includeSecondary: event.currentTarget.checked })} />
          Include ADC 2 endpoints
        </label>
        <ControlHelp id="adc-2-help">Add the second channel’s endpoints if its measured travel exceeds 0.3 V.</ControlHelp>
      </div> : null}
      <div className="flex flex-wrap gap-3">
        <DescribedButton variant="outline" description="Hold the control at neutral and save the current reading. The reading must fall between the measured endpoints."
          disabled={!monitoring || !currentInside} onClick={() => onChange({ neutral: raw })}>Capture neutral</DescribedButton>
        <DescribedButton variant="outline" description="Use the point halfway between the endpoints. Choose this when the input has symmetric travel."
          disabled={!range || range.min === range.max} onClick={() => {
            if (range) onChange({ neutral: range.min + (range.max - range.min) / 2 });
          }}>Use midpoint</DescribedButton>
        <DescribedButton description={description} disabled={busy || monitoring || !input || mappingMessage !== null}
          onClick={() => { if (input) void onStage(input); }}>
          <ClipboardCheck aria-hidden="true" />Review input mapping
        </DescribedButton>
      </div>
    </> : mappingMessage ? <p className="text-sm text-muted-foreground">{mappingMessage}</p> : null}
  </section>;
}
