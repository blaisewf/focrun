"use client";

import { ArrowRight, Cable, ClipboardPlus, FileChartColumn, Microchip, Pause, Play, Route, SlidersHorizontal, Zap } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { WorkspaceHeading } from "@/components/workspace-heading";
import type { StudioView } from "@/components/studio-shell";
import { Button } from "@/components/ui/button";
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

function InstrumentDial({ name, value, units, min = 0, max, primary, power, bipolar, thermal, children }: {
  name: string;
  value: number | null | undefined;
  units: string;
  min?: number;
  max: number;
  primary?: boolean;
  power?: boolean;
  bipolar?: boolean;
  thermal?: boolean;
  children?: ReactNode;
}) {
  const available = value != null && Number.isFinite(value);
  const start = (0 - min) / (max - min) * 270;
  const magnitude = available ? (primary ? Math.abs(value) : value) : null;
  const position = magnitude == null ? start : (Math.min(max, Math.max(min, magnitude)) - min) / (max - min) * 270;
  const sweep = Math.abs(position - start);
  const arcColor = !available ? "#e4e4e7"
    : thermal && value >= 85 ? "#f87171"
    : thermal && value >= 70 ? "#fbbf24"
    : bipolar && value < -0.2 ? "#34d399"
    : "#e4e4e7";
  const arcGlow = !available ? undefined
    : arcColor === "#e4e4e7" ? "drop-shadow(0 0 4px rgba(255,255,255,0.28))"
    : `drop-shadow(0 0 5px ${arcColor}66)`;
  const style = { "--needle": position - 135 + "deg" } as CSSProperties;
  return <section aria-label={name} className={"studio-instrument" + (primary ? " studio-instrument-primary" : "")}>
    <h2 className="studio-instrument-label">{name}</h2>
    <div className="studio-dial" style={style}>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 100 100" className="studio-dial-face" fill="none">
        <g transform="rotate(135 50 50)">
          <circle cx="50" cy="50" r="41" pathLength="360" stroke="#222229" strokeWidth="2.4" strokeDasharray="270 90" />
          {sweep > 0 ? <circle cx="50" cy="50" r="41" pathLength="360" stroke={arcColor} strokeWidth="2.8"
            strokeDasharray={`${sweep} 360`} strokeDashoffset={-Math.min(start, position)} style={arcGlow ? { filter: arcGlow } : undefined} /> : null}
        </g>
        <path d="M16.06 83.94 A48 48 0 1 1 83.94 83.94" pathLength="270"
          stroke="#3b3b44" strokeWidth="2.4" strokeDasharray="0.7 8.3" />
      </svg>
      {available ? <div aria-hidden="true" className="studio-dial-needle" /> : null}
      <div className="studio-dial-value">
        <p style={arcColor !== "#e4e4e7" ? { color: arcColor } : undefined} data-reading={available ? value : undefined} data-reading-power={power && available ? value : undefined}>{display(available ? value : null, power ? 0 : 1)}</p>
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
  const coords = history.map((sample, index) => [
    (traceLength - history.length + index) / (traceLength - 1) * 240,
    32 - sample / traceExtent * 29,
  ] as const);
  const points = coords.map(([x, y]) => `${x},${y}`).join(" ");
  const areaPoints = coords.length > 1
    ? `${coords[0][0]},32 ${points} ${coords[coords.length - 1][0]},32`
    : "";
  return <figure className="studio-trace rounded-lg border border-border bg-card p-4" aria-label={copy.currentHistory}>
    <figcaption className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{copy.currentHistory}</span>
      <span className="font-mono tabular-nums">{history.length ? (history.length === 1 ? copy.oneSample : copy.manySamples)
        .replace("{count}", history.length.toLocaleString()) : copy.waitingForSamples}</span>
    </figcaption>
    <svg viewBox="0 0 240 64" preserveAspectRatio="none" aria-hidden="true" className="text-[#e4e4e7]">
      <defs>
        <linearGradient id="studio-trace-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.18" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M0 32H240" stroke="currentColor" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" opacity=".2" />
      {areaPoints ? <polygon points={areaPoints} fill="url(#studio-trace-fill)" /> : null}
      {history.length > 1 ? <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.65" vectorEffect="non-scaling-stroke" /> : null}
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
    ] },
    { title: copy.controllerGroup, icon: Microchip, rows: [
      [copy.controllerId, reading(values?.controller_id, "", 0)],
      [copy.controllerCount, reading(values?.controller_count, "", 0)],
      [copy.uptime, formatUptime(values?.uptime_ms)],
      [copy.pidPosition, reading(values?.pid_position, "°", 2)],
    ] },
  ];
  return <section aria-label={copy.details} className="studio-ride-details rounded-lg">
    <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">{copy.details}</h2>
    <div className="studio-ride-groups">
      {groups.map(({ title, rows, icon: Icon }) => <div key={title} className="min-w-0 p-4">
        <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground"><Icon size={14} aria-hidden="true" />{title}</h3>
        <dl className="divide-y divide-border text-sm">
          {rows.map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-2 py-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right font-medium tabular-nums" data-available={value !== "—"}>{value}</dd>
          </div>)}
        </dl>
      </div>)}
    </div>
  </section>;
}

export function DashboardPanel({ connected, source, interval, read, enabled, legacy, units, onUnitsChange, onConnect, onSetup, onNavigate, onSample }: {
  connected: boolean;
  source: string;
  interval: number;
  read: () => Promise<DashboardTelemetry>;
  enabled: boolean;
  legacy: boolean;
  units: Preferences["speedUnits"];
  onUnitsChange: (units: Preferences["speedUnits"]) => void;
  onConnect: () => void;
  onSetup: () => void;
  onNavigate?: (view: StudioView) => void;
  onSample?: (sample: DashboardTelemetry) => void;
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
    if (!connected || !live || !enabled) return;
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
        onSample?.(next);
        timer = setTimeout(() => void sample(), Math.max(0, interval - (performance.now() - start)));
      } catch (reason) {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        setLive(false);
      }
    }
    void sample();
    return () => { active = false; clearTimeout(timer); };
  }, [connected, live, enabled, interval]);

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
  const state = !connected ? copy.waitingForController : !live ? copy.paused : !values ? copy.waitingForReadings : copy.live;

  return <section aria-labelledby="dashboard-title" className="studio-dashboard">
    <WorkspaceHeading id="dashboard-title" title={views.dashboard.title} description={copy.description}>
      <SegmentedChoice hideLegend label={copy.speedUnits} value={units} onChange={onUnitsChange}
        options={[{ value: "metric", label: speedUnits.metric.symbol }, { value: "imperial", label: speedUnits.imperial.symbol }]} />
      {connected ? (
        <Button type="button" variant="outline" disabled={!enabled}
          onClick={() => { setError(""); setLive(!live); }}>
          {live ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {live ? copy.pause : copy.resume}
        </Button>
      ) : null}
    </WorkspaceHeading>

    <div className="studio-instrument-panel">
      {!connected ? (
        <div className="studio-launchpad">
          <div className="studio-launchpad-main">
            <div className="min-w-0 space-y-1">
              <p role="status" className="studio-sampling-state" data-live="false">{state}</p>
              <p className="wrap-anywhere text-xs text-muted-foreground">{copy.disconnectedHint}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" onClick={onConnect}><Cable aria-hidden="true" />{copy.connectController}</Button>
              <Button type="button" variant="outline" onClick={onSetup}><ClipboardPlus aria-hidden="true" />{views["device-setup"].title}</Button>
            </div>
          </div>
          {onNavigate ? (
            <div className="studio-launchpad-shortcuts" aria-label="Offline workflows">
              <button type="button" className="studio-shortcut-card group" onClick={() => onNavigate("configuration")}>
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="studio-shortcut-icon"><SlidersHorizontal className="size-3.5" aria-hidden="true" /></span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold">Edit offline configuration</span>
                    <span className="block truncate text-[11px] text-muted-foreground">76 firmware schemas, XML &amp; backups</span>
                  </span>
                </span>
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden="true" />
              </button>
              <button type="button" className="studio-shortcut-card group" onClick={() => onNavigate("logs")}>
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="studio-shortcut-icon"><FileChartColumn className="size-3.5" aria-hidden="true" /></span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold">Analyze ride logs</span>
                    <span className="block truncate text-[11px] text-muted-foreground">CSV traces &amp; offline GNSS map</span>
                  </span>
                </span>
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden="true" />
              </button>
              <button type="button" className="studio-shortcut-card group" onClick={() => onNavigate("firmware")}>
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="studio-shortcut-icon"><Microchip className="size-3.5" aria-hidden="true" /></span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold">Inspect firmware &amp; backups</span>
                    <span className="block truncate text-[11px] text-muted-foreground">Verify images, SWD &amp; controller archives</span>
                  </span>
                </span>
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="studio-instrument-toolbar flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p role="status" className="studio-sampling-state" data-live={connected && live && enabled && Boolean(values)}>{state}</p>
            <p className="mt-0.5 wrap-anywhere text-xs text-muted-foreground">{source}</p>
          </div>
          {!live && lastReading ? (
            <p className="text-xs text-muted-foreground">{copy.lastReading.replace("{time}", new Date(lastReading).toLocaleTimeString())}</p>
          ) : null}
        </div>
      )}
      {error ? <p role="alert" className="border-b border-border p-3 text-sm text-destructive">{error}</p> : null}
      <div className={"studio-cluster" + (!connected ? " studio-cluster-dimmed" : "")}>
        <div className="studio-cluster-row">
          <InstrumentDial name={copy.current} value={values?.input_current_a} units="A" min={-currentExtent} max={currentExtent} bipolar>
            <span>{copy.motorCurrentReading.replace("{value}", display(values?.motor_current_a))}</span>
          </InstrumentDial>
          <InstrumentDial name={copy.inputPower} value={power} units="W" min={-8000} max={8000} power bipolar />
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
          <InstrumentDial name={copy.escTemperature} value={values?.fet_temperature_c} units="°C" max={120} thermal />
          <InstrumentDial name={copy.instantConsumption} value={instantUse} units={"Wh/" + unit.distance} min={-50} max={50} bipolar>
            <span>{copy.averageShort} <strong>{display(consumption)}</strong></span>
          </InstrumentDial>
          <InstrumentDial name={copy.motorTemperature} value={values?.motor_temperature_c} units="°C" max={120} thermal />
        </div>
        <dl aria-label={copy.tripAndFaults} className="studio-trip-grid rounded-lg border border-border bg-card">
          <div><dt>{copy.odometer}</dt><dd>{values?.odometer_m == null ? "—" : display(values.odometer_m / unit.metresPerUnit) + " " + unit.distance}</dd></div>
          <div><dt>{copy.tripDistance}</dt><dd>{distance == null ? "—" : display(distance) + " " + unit.distance}</dd></div>
          <div><dt>{copy.uptime}</dt><dd>{formatUptime(values?.uptime_ms)}</dd></div>
        </dl>
        <p className={values?.fault_code ? "text-sm font-medium text-destructive" : "text-xs text-muted-foreground"}>
          {values?.fault_code == null ? copy.faultUnavailable : values.fault_code ? copy.faultCode.replace("{code}", String(values.fault_code)) : copy.noFault}
        </p>
      </div>
    </div>
    <CurrentHistory history={currentHistory} />
    <RideDetails values={values} unit={unit} peakPower={peakPower} topSpeed={topSpeed} consumption={consumption} />
  </section>;
}
