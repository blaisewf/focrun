"use client";

import { Microchip, Pause, Play, Route, Zap } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { SegmentedChoice } from "@/components/ui/segmented-choice";
import { useStudioMessages } from "@/lib/studio-language";
import type { Preferences } from "@/lib/preferences";
import type { DashboardTelemetry } from "@/lib/workspace";

const speedUnits = {
  metric: { symbol: "km/h", factor: 3.6, scale: 80, distance: "km", metresPerUnit: 1000 },
  imperial: { symbol: "mph", factor: 3600 / 1609.344, scale: 50, distance: "mi", metresPerUnit: 1609.344 },
} as const;

const numberFormats = [0, 1, 2, 3].map(maximumFractionDigits => new Intl.NumberFormat(undefined, { maximumFractionDigits }).format);

function display(value: number | null | undefined, digits = 1) {
  return value == null ? "—" : numberFormats[digits](value);
}

const currentExtent = 60;
const traceLength = 40;

function InstrumentDial({ name, value, units, min = 0, max, primary, power, children }: {
  name: string;
  value: number | null | undefined;
  units: string;
  min?: number;
  max: number;
  primary?: boolean;
  power?: boolean;
  children?: ReactNode;
}) {
  const available = value != null && Number.isFinite(value);
  const start = (0 - min) / (max - min) * 270;
  const magnitude = available ? (primary ? Math.abs(value) : value) : null;
  const position = magnitude == null ? start : (Math.min(max, Math.max(min, magnitude)) - min) / (max - min) * 270;
  const sweep = Math.abs(position - start);
  const style = { "--needle": position - 135 + "deg" } as CSSProperties;
  return <section aria-label={name} className={"studio-instrument" + (primary ? " studio-instrument-primary" : "")}>
    <h2 className="studio-instrument-label">{name}</h2>
    <div className="studio-dial" style={style}>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 100 100" className="studio-dial-face" fill="none">
        <g transform="rotate(135 50 50)">
          <circle cx="50" cy="50" r="41" pathLength="360" stroke="#3d3d3d" strokeWidth="2.2" strokeDasharray="270 90" />
          {sweep > 0 ? <circle cx="50" cy="50" r="41" pathLength="360" stroke="#ddd" strokeWidth="2.2"
            strokeDasharray={`${sweep} 360`} strokeDashoffset={-Math.min(start, position)} /> : null}
        </g>
        <path d="M16.06 83.94 A48 48 0 1 1 83.94 83.94" pathLength="270"
          stroke="#929292" strokeWidth="3" strokeDasharray="0.7 8.3" />
      </svg>
      {available ? <div aria-hidden="true" className="studio-dial-needle" /> : null}
      <div className="studio-dial-value">
        <p data-reading={available ? value : undefined} data-reading-power={power && available ? value : undefined}>{display(available ? value : null, power ? 0 : 1)}</p>
        <span>{units}</span>
      </div>
      <div aria-hidden="true" className="studio-dial-scale"><span>{power ? (min / 1000) + "k" : min}</span><span>{power ? (max / 1000) + "k" : max}</span></div>
    </div>
    {children ? <div className="studio-instrument-detail">{children}</div> : null}
  </section>;
}

function CurrentHistory({ history }: { history: number[] }) {
  const { dashboard: copy } = useStudioMessages();
  const traceExtent = Math.max(currentExtent, ...history.map(Math.abs));
  const points = history.map((sample, index) =>
    (traceLength - history.length + index) / (traceLength - 1) * 240 + "," + (32 - sample / traceExtent * 29)
  ).join(" ");
  return <figure className="studio-trace rounded-lg border border-border bg-card p-4" aria-label={copy.currentHistory}>
    <figcaption className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>{copy.currentHistory}</span>
      <span>{history.length ? (history.length === 1 ? copy.oneSample : copy.manySamples)
        .replace("{count}", history.length.toLocaleString()) : copy.waitingForSamples}</span>
    </figcaption>
    <svg viewBox="0 0 240 64" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 32H240" stroke="currentColor" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" opacity=".25" />
      {history.length > 1 ? <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /> : null}
    </svg>
    <p className="mt-2 text-xs text-muted-foreground">{copy.currentHelp}</p>
  </figure>;
}

function formatUptime(milliseconds: number | null | undefined) {
  if (milliseconds == null) return "—";
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}

function inputPower(values: DashboardTelemetry | null) {
  return values?.input_voltage_v == null || values.input_current_a == null ? null : values.input_voltage_v * values.input_current_a;
}

function RideDetails({ values, unit, topSpeed, peakPower, consumption }: {
  values: DashboardTelemetry | null;
  unit: typeof speedUnits[keyof typeof speedUnits];
  topSpeed: number | null;
  peakPower: number | null;
  consumption: number | null;
}) {
  const { dashboard: copy } = useStudioMessages();
  const convertDistance = (metres?: number | null) => metres == null ? null : metres / unit.metresPerUnit;
  const reading = (value: number | null | undefined, symbol = "", digits = 1) =>
    value == null ? "—" : display(value, digits) + (symbol ? " " + symbol : "");
  const groups = [
    { title: copy.energyGroup, icon: Zap, rows: [
      [copy.peakPower, reading(peakPower, "W", 0)],
      [copy.remainingEnergy, reading(values?.battery_energy_wh, "Wh")],
      [copy.energyUsed, reading(values?.watt_hours, "Wh", 2)],
      [copy.energyRecovered, reading(values?.watt_hours_charged, "Wh", 2)],
      [copy.chargeUsed, reading(values?.amp_hours, "Ah", 3)],
      [copy.chargeRecovered, reading(values?.amp_hours_charged, "Ah", 3)],
    ] },
    { title: copy.tripGroup, icon: Route, rows: [
      [copy.topSpeed, reading(topSpeed == null ? null : topSpeed * unit.factor, unit.symbol)],
      [copy.signedDistance, reading(convertDistance(values?.distance_m), unit.distance, 2)],
      [copy.odometer, reading(convertDistance(values?.odometer_m), unit.distance, 2)],
      [copy.consumption, reading(consumption, "Wh/" + unit.distance)],
    ], help: copy.rangeHelp },
    { title: copy.controllerGroup, icon: Microchip, rows: [
      [copy.controllerId, reading(values?.controller_id, "", 0)],
      [copy.controllerCount, reading(values?.controller_count, "", 0)],
      [copy.uptime, formatUptime(values?.uptime_ms)],
      [copy.pidPosition, reading(values?.pid_position, "°", 2)],
    ] },
  ];
  return <section aria-label={copy.details} className="studio-ride-details rounded-lg">
    <h2 className="border-b border-border px-4 py-3 text-base font-semibold">{copy.details}</h2>
    <div className="studio-ride-groups">
      {groups.map(({ title, rows, icon: Icon, help }) => <div key={title} className="min-w-0 p-4">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Icon size={16} aria-hidden="true" />{title}</h3>
        <dl className="divide-y divide-border text-sm">
          {rows.map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-2 py-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right font-medium tabular-nums" data-available={value !== "—"}>{value}</dd>
          </div>)}
        </dl>
        {help ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{help}</p> : null}
      </div>)}
    </div>
  </section>;
}

export function DashboardPanel({ source, interval, read, enabled, legacy, parked, units, onUnitsChange, virtualThrottle, setVirtualThrottle }: {
  source: string;
  interval: number;
  read: () => Promise<DashboardTelemetry>;
  enabled: boolean;
  legacy: boolean;
  parked: boolean;
  units: Preferences["speedUnits"];
  onUnitsChange: (units: Preferences["speedUnits"]) => void;
  virtualThrottle: number | null;
  setVirtualThrottle?: (percent: number | null) => Promise<void>;
}) {
  const { dashboard: copy, views } = useStudioMessages();
  const [{ values, currentHistory, topSpeed, peakPower }, setSample] = useState<{
    values: DashboardTelemetry | null;
    currentHistory: number[];
    topSpeed: number | null;
    peakPower: number | null;
  }>({ values: null, currentHistory: [], topSpeed: null, peakPower: null });
  const [live, setLive] = useState(true);
  const [error, setError] = useState("");
  const [lastReading, setLastReading] = useState<number | null>(null);
  const existingRead = useRef(read);
  useEffect(() => { existingRead.current = read; }, [read]);

  useEffect(() => {
    if (!live || !enabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function sample() {
      if (document.hidden) {
        timer = setTimeout(() => void sample(), 1000);
        return;
      }
      const start = performance.now();
      try {
        const next = await existingRead.current();
        if (!active) return;
        const power = inputPower(next);
        setSample(previous => ({
          values: next,
          currentHistory: next.input_current_a == null || !Number.isFinite(next.input_current_a) ? []
            : [...previous.currentHistory.slice(1 - traceLength), next.input_current_a],
          topSpeed: next.speed_m_s == null ? previous.topSpeed : Math.max(previous.topSpeed ?? 0, Math.abs(next.speed_m_s)),
          peakPower: power == null ? previous.peakPower : Math.max(previous.peakPower ?? 0, power),
        }));
        setLastReading(Date.now());
        if (!parked) timer = setTimeout(() => void sample(), Math.max(0, interval - (performance.now() - start)));
      } catch (reason) {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        setLive(false);
      }
    }
    void sample();
    return () => { active = false; clearTimeout(timer); };
  }, [live, enabled, interval, parked]);

  async function changeThrottle(percent: number | null) {
    try {
      await setVirtualThrottle?.(percent);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  const unit = speedUnits[units];
  const speed = values?.speed_m_s == null ? null : values.speed_m_s * unit.factor;
  const batteryRatio = values?.battery_ratio;
  const charge = batteryRatio != null && batteryRatio >= 0 && batteryRatio <= 1 ? batteryRatio * 100 : null;
  const distance = values?.distance_absolute_m == null ? null : values.distance_absolute_m / unit.metresPerUnit;
  const power = inputPower(values);
  const instantUse = power != null && speed != null && Math.abs(speed) > 0 ? power / Math.abs(speed) : null;
  const energy = values?.watt_hours;
  const recovered = values?.watt_hours_charged;
  const reserve = values?.battery_energy_wh;
  const consumption = energy != null && recovered != null && distance != null && distance > 0
    ? (energy - recovered) / distance : null;
  const range = reserve != null && reserve >= 0 && consumption != null && consumption > 0 ? reserve / consumption : null;
  const state = !enabled ? copy.waitingForController : !live ? copy.paused : !values ? copy.waitingForReadings : parked ? copy.parked : copy.live;

  return <section aria-labelledby="dashboard-title" className="studio-dashboard">
    <header className="studio-dashboard-heading">
      <h1 id="dashboard-title" className="studio-page-heading">{views.dashboard.title}</h1>
      <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{copy.description}</p>
    </header>
    <div className="studio-instrument-panel">
      <div className="studio-instrument-toolbar">
        <p role="status" className="studio-sampling-state" data-live={live && enabled && !parked && Boolean(values)}>{state}</p>
        <p className="mt-1 wrap-anywhere text-xs leading-relaxed text-muted-foreground">{source}</p>
        {!live && lastReading ? <p className="mt-1 text-xs text-muted-foreground">{copy.lastReading.replace("{time}", new Date(lastReading).toLocaleTimeString())}</p> : null}
      </div>
      {error ? <p role="alert" className="border-b border-border p-3 text-sm text-destructive">{error}</p> : null}
      <div className="studio-cluster">
        <div className="studio-cluster-row">
          <InstrumentDial name={copy.current} value={values?.input_current_a} units="A" min={-currentExtent} max={currentExtent}>
            <span>{copy.motorCurrentReading.replace("{value}", display(values?.motor_current_a))}</span>
          </InstrumentDial>
          <InstrumentDial name={copy.inputPower} value={power} units="W" min={-8000} max={8000} power />
          <InstrumentDial name={copy.dutyCycle} value={values?.duty_ratio == null ? null : values.duty_ratio * 100} units="%" min={-100} max={100} />
        </div>
        <div className="studio-cluster-main">
          <InstrumentDial name={copy.speed} value={speed} units={unit.symbol} max={unit.scale} primary>
            <span>{legacy ? copy.legacySpeed : speed != null && speed < 0 ? copy.reverse : copy.speedHelp}</span>
            {legacy && values?.electrical_rpm != null ? <span>{display(values.electrical_rpm, 0)} eRPM</span> : null}
          </InstrumentDial>
          <InstrumentDial name={copy.battery} value={charge} units="%" max={100}>
            <span>{display(values?.input_voltage_v)} V</span>
            {charge != null ? <progress aria-label={copy.estimatedCharge} className="studio-battery-progress" value={charge} max={100} /> : null}
            <span>{copy.estimatedRange} <strong>{range == null ? "—" : display(range) + " " + unit.distance}</strong></span>
          </InstrumentDial>
        </div>
        <div className="studio-cluster-row">
          <InstrumentDial name={copy.escTemperature} value={values?.fet_temperature_c} units="°C" max={120} />
          <InstrumentDial name={copy.instantConsumption} value={instantUse} units={"Wh/" + unit.distance} min={-50} max={50}>
            <span>{copy.averageShort} <strong>{display(consumption)}</strong></span>
          </InstrumentDial>
          <InstrumentDial name={copy.motorTemperature} value={values?.motor_temperature_c} units="°C" max={120} />
        </div>
        <dl aria-label={copy.tripAndFaults} className="studio-trip-grid rounded-lg border border-border bg-card">
          <div><dt>{copy.odometer}</dt><dd>{values?.odometer_m == null ? "—" : display(values.odometer_m / unit.metresPerUnit) + " " + unit.distance}</dd></div>
          <div><dt>{copy.tripDistance}</dt><dd>{distance == null ? "—" : display(distance) + " " + unit.distance}</dd></div>
          <div><dt>{copy.uptime}</dt><dd>{formatUptime(values?.uptime_ms)}</dd></div>
        </dl>
        <p className={values?.fault_code ? "text-sm text-destructive" : "text-xs text-muted-foreground"}>
          {values?.fault_code == null ? copy.faultUnavailable : values.fault_code ? copy.faultCode.replace("{code}", String(values.fault_code)) : copy.noFault}
        </p>
      </div>
      <div className="studio-instrument-footer">
        <div className="studio-instrument-controls">
          <div className="space-y-1.5">
            <SegmentedChoice label={copy.speedUnits} value={units} onChange={onUnitsChange} helpId="dashboard-units-help"
              options={[{ value: "metric", label: speedUnits.metric.symbol }, { value: "imperial", label: speedUnits.imperial.symbol }]} />
            <ControlHelp id="dashboard-units-help">{copy.speedUnitsHelp}</ControlHelp>
          </div>
          <DescribedButton variant="outline" className="rounded-lg" disabled={!enabled}
            description={parked ? copy.resetThrottleHelp : live ? copy.pauseHelp : copy.resumeHelp}
            onClick={() => {
              setError("");
              if (parked) { setLive(true); void changeThrottle(null); }
              else setLive(!live);
            }}>
            {live && !parked ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{parked ? copy.startDemo : live ? copy.pause : copy.resume}
          </DescribedButton>
        </div>
      </div>
    </div>
    <CurrentHistory history={currentHistory} />
    {setVirtualThrottle ? <div className="rounded-lg border border-border bg-background p-4">
      <label className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium" htmlFor="virtual-throttle">
        {copy.virtualThrottle} <span className="tabular-nums text-muted-foreground">{virtualThrottle == null ? copy.automaticDemo : virtualThrottle + "%"}</span>
      </label>
      <input id="virtual-throttle" type="range" min={0} max={100} step={1} value={virtualThrottle ?? 0}
        aria-describedby="virtual-throttle-help" className="studio-throttle"
        onChange={event => { void changeThrottle(Number(event.currentTarget.value)); }} />
      <ControlHelp id="virtual-throttle-help">{copy.virtualThrottleHelp}</ControlHelp>
      {!parked && virtualThrottle !== null ? <DescribedButton className="mt-3" variant="outline" description={copy.resetThrottleHelp}
        onClick={() => void changeThrottle(null)}>{copy.resetThrottle}</DescribedButton> : null}
    </div> : null}
    <RideDetails values={values} unit={unit} peakPower={peakPower} topSpeed={topSpeed} consumption={consumption} />
  </section>;
}
