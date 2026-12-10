"use client";

import { Activity, Battery, CircleGauge, Gauge, Pause, Play, Thermometer, Zap } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type { DashboardTelemetry } from "@/lib/workspace";

const speedUnits = {
  metric: { symbol: "km/h", factor: 3.6, scale: 80, distance: "km", metresPerUnit: 1000 },
  imperial: { symbol: "mph", factor: 3600 / 1609.344, scale: 50, distance: "mi", metresPerUnit: 1609.344 },
} as const;

function display(value: number | null | undefined, digits = 1) {
  return value == null ? "—" : value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function GaugeDial({ title, description, value, unit, extent, signed = false, hint }: {
  title: string;
  description: string;
  value: number | null | undefined;
  unit: string;
  extent: number;
  signed?: boolean;
  hint?: string;
}) {
  const fraction = Math.min(Math.abs(value ?? 0) / extent, 1);
  const degrees = 270 * fraction * (signed ? 0.5 : 1);
  const start = signed ? (value != null && value < 0 ? 135 - degrees : 135) : 0;
  const style = {
    "--dial-start": start + "deg",
    "--dial-end": start + degrees + "deg",
  } as CSSProperties;
  return <section aria-label={title} className="flex min-w-0 flex-col rounded-2xl border border-border bg-card p-3 sm:p-5">
    <div className="flex items-start gap-3">
      {signed ? <Zap size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        : <CircleGauge size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
      <h2 className="text-sm font-semibold">{title}</h2>
    </div>
    <div className="studio-dial mx-auto my-2" style={style}>
      <div className="studio-dial-arc" aria-hidden="true" />
      <div className="studio-dial-ticks" aria-hidden="true" />
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <p className="text-[clamp(2.4rem,7vw,5rem)] leading-none font-semibold tracking-[-0.065em] tabular-nums"
          data-reading={value ?? undefined}>{display(value)}</p>
        <p className="mt-1.5 text-sm font-medium text-muted-foreground">{unit}</p>
        {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <div aria-hidden="true" className="absolute inset-x-[11%] bottom-[13%] flex justify-between text-xs tabular-nums text-muted-foreground">
        <span>{signed ? "−" + extent : "0"}</span><span>{signed ? "+" + extent : extent}</span>
      </div>
    </div>
    <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">{description}</p>
  </section>;
}

export function DashboardPanel({ source, interval, read, enabled, legacy, virtualThrottle, setVirtualThrottle, onSetup }: {
  source: string;
  interval: number;
  read: () => Promise<DashboardTelemetry>;
  enabled: boolean;
  legacy: boolean;
  virtualThrottle: number | null;
  setVirtualThrottle?: (percent: number | null) => Promise<void>;
  onSetup: () => void;
}) {
  const [values, setValues] = useState<DashboardTelemetry | null>(null);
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
        setValues(next);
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
  const state = !enabled ? "Waiting for a motor controller" : !live ? "Paused" : values ? "Live" : "Waiting for readings";

  return <section aria-labelledby="dashboard-title" className="space-y-4">
    <WorkspaceHeading id="dashboard-title" title="Dashboard" description="Monitor speed, current and battery readings from the selected controller.">
      <DescribedButton variant="outline" disabled={!enabled} description={live ? "Pause device reads and keep the last readings visible." : "Resume reading the selected controller."}
        onClick={() => { setError(""); setLive(!live); }}>
        {live ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{live ? "Pause dashboard" : "Resume dashboard"}
      </DescribedButton>
    </WorkspaceHeading>
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
      <div className="min-w-0">
        <p role="status" className="flex items-center gap-2 text-sm font-medium">
          <span className={live && enabled && values ? "size-2 rounded-full bg-primary" : "size-2 rounded-full border border-muted-foreground"} aria-hidden="true" />
          {state}
        </p>
        <p className="mt-1 wrap-anywhere text-xs leading-relaxed text-muted-foreground">{source}</p>
        {!live && lastReading ? <p className="mt-1 text-xs text-muted-foreground">Last reading at {new Date(lastReading).toLocaleTimeString()}</p> : null}
      </div>
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm font-medium">
          Speed units
          <select className="h-10 rounded-md border border-input px-2.5 text-base md:h-9 md:text-sm" value={units}
            aria-describedby="dashboard-units-help" onChange={event => setUnits(event.currentTarget.value === "imperial" ? "imperial" : "metric")}>
            <option value="metric">km/h</option><option value="imperial">mph</option>
          </select>
        </label>
        <ControlHelp id="dashboard-units-help">Change how speed and distance are displayed.</ControlHelp>
      </div>
    </div>
    {error ? <p role="alert" className="rounded-lg border border-border p-3 text-sm text-destructive">{error}</p> : null}
    <div className="grid gap-3 min-[375px]:grid-cols-2">
      <GaugeDial title="Vehicle speed" description={legacy ? "This firmware reports electrical RPM only." : "Road speed reported by the controller using the configured drivetrain or wheel sensor."}
        value={speed} unit={unit.symbol} extent={unit.scale} hint={speed != null && speed < 0 ? "Reverse" : undefined} />
      <GaugeDial title="Battery current" description="Current at the battery input. Negative readings indicate energy returning to the pack."
        value={values?.input_current_a} unit="A" extent={60} signed />
    </div>
    <div className="grid gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4">
      <div className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Battery size={17} aria-hidden="true" />Battery</h2>
        <p className="text-xl font-semibold tabular-nums">{display(values?.input_voltage_v)} <span className="text-sm text-muted-foreground">V</span></p>
        {charge != null ? <div>
          <p className="mb-1 text-xs text-muted-foreground">Estimated charge {display(charge, 0)}%</p>
          <progress aria-label="Estimated battery charge" className="studio-battery-progress" value={charge} max={100} />
        </div> : null}
      </div>
      <div className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Activity size={17} aria-hidden="true" />Motor load</h2>
        <p className="text-xl font-semibold tabular-nums">{display(values?.motor_current_a)} <span className="text-sm text-muted-foreground">A motor current</span></p>
        <p className="text-xs text-muted-foreground">{display(values?.electrical_rpm, 0)} eRPM · {values?.duty_ratio == null ? "—" : display(values.duty_ratio * 100)}% duty</p>
      </div>
      <div className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Thermometer size={17} aria-hidden="true" />Temperatures</h2>
        <p className="text-xl font-semibold tabular-nums">{display(values?.fet_temperature_c)} <span className="text-sm text-muted-foreground">°C controller</span></p>
        <p className="text-xs text-muted-foreground">{display(values?.motor_temperature_c)} °C motor</p>
      </div>
      <div className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Gauge size={17} aria-hidden="true" />Trip and faults</h2>
        <p className="text-xl font-semibold tabular-nums">{display(distance, 2)} <span className="text-sm text-muted-foreground">{unit.distance} since boot</span></p>
        <p className={values?.fault_code ? "text-xs font-medium text-destructive" : "text-xs text-muted-foreground"}>
          {values?.fault_code == null ? "Fault status unavailable" : values.fault_code ? "Controller fault code " + values.fault_code : "No fault reported"}
        </p>
      </div>
    </div>
    <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
      {setVirtualThrottle ? <div className="rounded-xl border border-border bg-card p-4">
        <label className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium" htmlFor="virtual-throttle">
          Virtual throttle <span className="tabular-nums text-muted-foreground">{virtualThrottle == null ? "Automatic demo" : virtualThrottle + "%"}</span>
        </label>
        <input id="virtual-throttle" type="range" min={0} max={100} step={1} value={virtualThrottle ?? 0}
          aria-describedby="virtual-throttle-help" className="mt-2 h-8 w-full accent-white"
          onChange={event => { void changeThrottle(Number(event.currentTarget.value)); }} />
        <ControlHelp id="virtual-throttle-help">Explore how the gauges respond to throttle. This control only drives the simulator.</ControlHelp>
        {virtualThrottle !== null ? <DescribedButton className="mt-3" variant="outline" description="Return to the simulator’s automatic speed and load sweep."
          onClick={() => void changeThrottle(null)}>Reset virtual throttle</DescribedButton> : null}
      </div> : null}
      <div className="rounded-xl border border-border bg-card p-4 lg:col-start-2">
        <DescribedButton variant="outline" description="Walk through connection, vehicle details, motor measurements and configuration review."
          onClick={onSetup}>Set up a device</DescribedButton>
      </div>
    </div>
  </section>;
}
