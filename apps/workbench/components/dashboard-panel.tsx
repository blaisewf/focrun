"use client";

import { Activity, Battery, CircleGauge, Gauge, Microchip, Pause, Play, Route, Thermometer, Zap } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { SegmentedChoice } from "@/components/ui/segmented-choice";
import { useStudioMessages } from "@/lib/studio-language";
import type { DashboardTelemetry } from "@/lib/workspace";

const speedUnits = {
  metric: { symbol: "km/h", factor: 3.6, scale: 80, distance: "km", metresPerUnit: 1000 },
  imperial: { symbol: "mph", factor: 3600 / 1609.344, scale: 50, distance: "mi", metresPerUnit: 1609.344 },
} as const;

function display(value: number | null | undefined, digits = 1) {
  return value == null ? "—" : value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function SpeedDial({ value, unit, extent, legacy }: {
  value: number | null;
  unit: string;
  extent: number;
  legacy: boolean;
}) {
  const { dashboard: copy } = useStudioMessages();
  const arc = Math.min(Math.abs(value ?? 0) / extent, 1) * 270;
  return <section aria-label={copy.speed} className="studio-speed">
    <h2 className="studio-kicker flex items-center justify-center gap-2"><CircleGauge size={16} aria-hidden="true" />{copy.speed}</h2>
    <div className="studio-dial" style={{ "--dial-end": arc + "deg" } as CSSProperties}>
      <div className="studio-dial-arc" aria-hidden="true" />
      <div className="studio-dial-ticks" aria-hidden="true" />
      <div className="studio-dial-value">
        <p data-reading={value ?? undefined}>{display(value)}</p>
        <span>{unit}{value != null && value < 0 ? " · " + copy.reverse : ""}</span>
      </div>
      <div aria-hidden="true" className="studio-dial-scale"><span>0</span><span>{extent}</span></div>
    </div>
    <p className="studio-reading-help">{legacy ? copy.legacySpeed : copy.speedHelp}</p>
  </section>;
}

const currentExtent = 60;
const traceLength = 40;

function CurrentInstrument({ value, history, power, instantUse, distanceUnit }: {
  value?: number | null;
  history: number[];
  power: number | null;
  instantUse: number | null;
  distanceUnit: string;
}) {
  const { dashboard: copy } = useStudioMessages();
  const position = value == null ? 0 : Math.max(-1, Math.min(1, value / currentExtent));
  const traceExtent = Math.max(currentExtent, ...history.map(Math.abs));
  const points = history.map((sample, index) =>
    (traceLength - history.length + index) / (traceLength - 1) * 240 + "," + (32 - sample / traceExtent * 29)
  ).join(" ");

  return <section aria-label={copy.current} className="studio-current">
    <h2 className="studio-kicker flex items-center gap-2"><Zap size={16} aria-hidden="true" />{copy.current}</h2>
    <p className="studio-current-value"><span data-reading={value ?? undefined}>{display(value)}</span> <small>A</small></p>
    <div className="studio-current-meter" aria-hidden="true">
      <div className="studio-current-segments">
        <span style={{ left: Math.min(50, 50 + position * 50) + "%", width: Math.abs(position) * 50 + "%" }} />
      </div>
      <div className="studio-current-zero" />
    </div>
    <div className="studio-meter-labels" aria-hidden="true"><span>−{currentExtent} A</span><span>0</span><span>+{currentExtent} A</span></div>
    <p className="studio-reading-help">{copy.currentHelp}</p>
    <dl className="mt-2 grid gap-1 text-sm">
      <div className="flex flex-wrap justify-between gap-x-3">
        <dt className="text-muted-foreground">{copy.inputPower}</dt>
        <dd className="font-medium tabular-nums" data-reading-power={power ?? undefined}>{display(power, 0)} W</dd>
      </div>
      <div className="flex flex-wrap justify-between gap-x-3">
        <dt className="text-muted-foreground">{copy.instantConsumption}</dt>
        <dd className="font-medium tabular-nums">{instantUse == null ? "—" : display(instantUse) + " Wh/" + distanceUnit}</dd>
      </div>
    </dl>
    <figure className="studio-trace">
      <figcaption className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{copy.currentHistory}</span>
        <span>{history.length ? (history.length === 1 ? copy.oneSample : copy.manySamples)
          .replace("{count}", history.length.toLocaleString()) : copy.waitingForSamples}</span>
      </figcaption>
      <svg viewBox="0 0 240 64" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 32H240" stroke="currentColor" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" opacity=".25" />
        {history.length > 1 ? <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /> : null}
      </svg>
    </figure>
  </section>;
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
  const uptime = values?.uptime_ms == null ? null : Math.floor(values.uptime_ms / 1_000);
  const duration = uptime == null ? "—" : [Math.floor(uptime / 3_600), Math.floor(uptime / 60) % 60, uptime % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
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
      [copy.uptime, duration],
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

export function DashboardPanel({ source, interval, read, enabled, legacy, virtualThrottle, setVirtualThrottle }: {
  source: string;
  interval: number;
  read: () => Promise<DashboardTelemetry>;
  enabled: boolean;
  legacy: boolean;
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
  const [units, setUnits] = useState<keyof typeof speedUnits>("metric");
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
        timer = setTimeout(() => void sample(), Math.max(0, interval - (performance.now() - start)));
      } catch (reason) {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        setLive(false);
      }
    }
    void sample();
    return () => { active = false; clearTimeout(timer); };
  }, [live, enabled, interval]);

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
  const state = !enabled ? copy.waitingForController : !live ? copy.paused : values ? copy.live : copy.waitingForReadings;

  return <section aria-labelledby="dashboard-title" className="studio-dashboard">
    <header className="studio-dashboard-heading">
      <h1 id="dashboard-title" className="studio-page-heading">{views.dashboard.title}</h1>
      <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{copy.description}</p>
    </header>
    <div className="studio-instrument-panel">
      <div className="studio-instrument-toolbar">
        <div className="min-w-0">
          <p role="status" className="studio-sampling-state" data-live={live && enabled && Boolean(values)}>{state}</p>
          <p className="mt-1 wrap-anywhere text-xs leading-relaxed text-muted-foreground">{source}</p>
          {!live && lastReading ? <p className="mt-1 text-xs text-muted-foreground">{copy.lastReading.replace("{time}", new Date(lastReading).toLocaleTimeString())}</p> : null}
        </div>
        <div className="studio-instrument-controls">
          <div className="space-y-1.5">
            <SegmentedChoice label={copy.speedUnits} value={units} onChange={setUnits} helpId="dashboard-units-help"
              options={[{ value: "metric", label: speedUnits.metric.symbol }, { value: "imperial", label: speedUnits.imperial.symbol }]} />
            <ControlHelp id="dashboard-units-help">{copy.speedUnitsHelp}</ControlHelp>
          </div>
          <DescribedButton variant="outline" className="rounded-lg" disabled={!enabled}
            description={live ? copy.pauseHelp : copy.resumeHelp}
            onClick={() => { setError(""); setLive(!live); }}>
            {live ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{live ? copy.pause : copy.resume}
          </DescribedButton>
        </div>
      </div>
      {error ? <p role="alert" className="border-b border-border p-3 text-sm text-destructive">{error}</p> : null}
      <div className="studio-instruments">
        <SpeedDial value={speed} unit={unit.symbol} extent={unit.scale} legacy={legacy} />
        <CurrentInstrument value={values?.input_current_a} history={currentHistory} power={power} instantUse={instantUse} distanceUnit={unit.distance} />
      </div>
      <div className="studio-metric-rail">
        <div className="studio-metric">
          <h2 className="studio-kicker flex items-center gap-2"><Battery size={17} aria-hidden="true" />{copy.battery}</h2>
          <p className="studio-metric-value">{display(values?.input_voltage_v)} <span className="text-sm text-muted-foreground">V</span></p>
          {charge != null ? <div>
            <p className="mb-1 text-xs text-muted-foreground">{copy.estimatedCharge} {display(charge, 0)}%</p>
            <progress aria-label={copy.estimatedCharge} className="studio-battery-progress" value={charge} max={100} />
          </div> : null}
          <p className="text-xs text-muted-foreground">{copy.estimatedRange}{" "}
            <span className="font-medium text-foreground tabular-nums">{range == null ? "—" : display(range) + " " + unit.distance}</span>
          </p>
        </div>
        <div className="studio-metric">
          <h2 className="studio-kicker flex items-center gap-2"><Activity size={17} aria-hidden="true" />{copy.motorLoad}</h2>
          <p className="studio-metric-value">{display(values?.motor_current_a)} <span className="text-sm text-muted-foreground">{copy.motorCurrent}</span></p>
          <p className="text-xs text-muted-foreground">{display(values?.electrical_rpm, 0)} eRPM · {values?.duty_ratio == null ? "—" : display(values.duty_ratio * 100)}% {copy.duty}</p>
        </div>
        <div className="studio-metric">
          <h2 className="studio-kicker flex items-center gap-2"><Thermometer size={17} aria-hidden="true" />{copy.temperatures}</h2>
          <p className="studio-metric-value">{display(values?.fet_temperature_c)} <span className="text-sm text-muted-foreground">{copy.controllerTemp}</span></p>
          <p className="text-xs text-muted-foreground">{display(values?.motor_temperature_c)} {copy.motorTemp}</p>
        </div>
        <div className="studio-metric">
          <h2 className="studio-kicker flex items-center gap-2"><Gauge size={17} aria-hidden="true" />{copy.tripAndFaults}</h2>
          <p className="studio-metric-value">{display(distance, 2)} <span className="text-sm text-muted-foreground">{unit.distance} {copy.sinceBoot}</span></p>
          <p className={values?.fault_code ? "text-xs font-medium text-destructive" : "text-xs text-muted-foreground"}>
            {values?.fault_code == null ? copy.faultUnavailable : values.fault_code ? copy.faultCode.replace("{code}", String(values.fault_code)) : copy.noFault}
          </p>
        </div>
      </div>
    </div>
    {setVirtualThrottle ? <div className="rounded-lg border border-border bg-background p-4">
      <label className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium" htmlFor="virtual-throttle">
        {copy.virtualThrottle} <span className="tabular-nums text-muted-foreground">{virtualThrottle == null ? copy.automaticDemo : virtualThrottle + "%"}</span>
      </label>
      <input id="virtual-throttle" type="range" min={0} max={100} step={1} value={virtualThrottle ?? 0}
        aria-describedby="virtual-throttle-help" className="studio-throttle"
        onChange={event => { void changeThrottle(Number(event.currentTarget.value)); }} />
      <ControlHelp id="virtual-throttle-help">{copy.virtualThrottleHelp}</ControlHelp>
      {virtualThrottle !== null ? <DescribedButton className="mt-3" variant="outline" description={copy.resetThrottleHelp}
        onClick={() => void changeThrottle(null)}>{copy.resetThrottle}</DescribedButton> : null}
    </div> : null}
    <RideDetails values={values} unit={unit} peakPower={peakPower} topSpeed={topSpeed} consumption={consumption} />
  </section>;
}
