"use client";

import { Calculator, ClipboardCheck, Radio } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { ControlHelp } from "@/components/control-help";
import { SeriesChart } from "@/components/series-chart";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type { MotorComparisonSummary, MotorSpec, NrfPairResult, SetupCalculation, SetupInput, WorkspaceWorker } from "@/lib/workspace";

type Tab = "calculators" | "comparison" | "nrf";

function NumberField({ name, label, description, min, max, step = "any", defaultValue }: {
  name: string;
  label: string;
  description: string;
  min?: number;
  max?: number;
  step?: number | "any";
  defaultValue?: string;
}) {
  const id = useId();
  return <div className="space-y-1.5">
    <label htmlFor={id} className="text-sm font-medium">{label}</label>
    <Input id={id} name={name} type="number" step={step} min={min} max={max} defaultValue={defaultValue} required aria-describedby={id + "-help"} />
    <ControlHelp id={id + "-help"}>{description}</ControlHelp>
  </div>;
}

function BatteryInputs() {
  const [custom, setCustom] = useState(false);
  return <>
    <NumberField name="series_cells" label="Cells in series" min={1} max={65535} step={1}
      description="Count series cell groups (e.g. 12 for 12S4P)." />
    <div className="space-y-1.5">
      <label htmlFor="cutoff-profile" className="text-sm font-medium">Per-cell voltages</label>
      <Select id="cutoff-profile" name="cutoff" value={custom ? "custom" : "preset"} aria-describedby="cutoff-profile-help"
        onChange={(event) => setCustom(event.currentTarget.value === "custom")}>
        <option value="preset">VESC lithium-ion preset (3.40 V / 3.10 V)</option>
        <option value="custom">Custom pack voltages</option>
      </Select>
      <ControlHelp id="cutoff-profile-help">{custom
        ? "Use your pack manufacturer’s limits under load."
        : "Starts tapering at 3.40 V/cell and reaches zero current at 3.10 V/cell."}</ControlHelp>
    </div>
    {custom ? <>
      <NumberField name="start_v" label="Start voltage per cell (V)" min={0.001}
        description="Per-cell voltage where current taper begins." />
      <NumberField name="end_v" label="End voltage per cell (V)" min={0.001}
        description="Per-cell voltage where motoring current reaches zero." />
    </> : null}
  </>;
}

function DrivetrainInputs() {
  const [drive, setDrive] = useState("direct");
  return <>
    <NumberField name="motor_poles" label="Motor poles" min={2} max={65534} step={2}
      description="Total magnetic poles (e.g. 14 for 7 pole pairs)." />
    <NumberField name="wheel_diameter_mm" label="Rolling wheel diameter (mm)" min={0.001}
      description="Outside diameter of the driven wheel or tire." />
    <NumberField name="electrical_rpm" label="Electrical speed (eRPM)"
      description="Electrical RPM to evaluate (negative for reverse)." />
    <div className="space-y-1.5">
      <label htmlFor="setup-drive" className="text-sm font-medium">Drive type</label>
      <Select id="setup-drive" name="drive" value={drive} aria-describedby="setup-drive-help"
        onChange={(event) => setDrive(event.currentTarget.value)}>
        <option value="direct">Direct drive (1:1)</option>
        <option value="teeth">Pulley / sprocket teeth</option>
        <option value="ratio">Overall gear ratio</option>
      </Select>
      <ControlHelp id="setup-drive-help">{drive === "direct"
        ? "Motor shaft and wheel rotate at the same speed."
        : drive === "teeth" ? "Single-stage reduction from motor teeth to wheel teeth."
          : "Total motor revolutions per wheel revolution."}</ControlHelp>
    </div>
    {drive === "teeth" ? <>
      <NumberField name="motor_teeth" label="Motor pulley or sprocket teeth" min={1} max={65535} step={1}
        description="Teeth on the driving pulley/sprocket." />
      <NumberField name="wheel_teeth" label="Wheel pulley or sprocket teeth" min={1} max={65535} step={1}
        description="Teeth on the driven wheel pulley/sprocket." />
    </> : drive === "ratio" ? <NumberField name="ratio" label="Motor revolutions per wheel revolution" min={0.000001}
      description="Enter 3 for a 3:1 reduction." /> : null}
  </>;
}

function number(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === "string" && value.trim() ? Number(value) : NaN;
}

function readInput(kind: SetupInput["kind"], form: FormData): SetupInput {
  if (kind === "battery") {
    return {
      kind,
      series_cells: number(form, "series_cells"),
      per_cell: form.get("cutoff") === "custom"
        ? { start_v: number(form, "start_v"), end_v: number(form, "end_v") } : null,
    };
  }
  const drive = form.get("drive");
  return {
    kind,
    motor_poles: number(form, "motor_poles"),
    wheel_diameter_mm: number(form, "wheel_diameter_mm"),
    electrical_rpm: number(form, "electrical_rpm"),
    gearing: drive === "teeth" ? { kind: "teeth", motor: number(form, "motor_teeth"), wheel: number(form, "wheel_teeth") }
      : drive === "ratio" ? { kind: "ratio", motor_per_wheel: number(form, "ratio") }
        : { kind: "direct" },
  };
}

function output(value: number, unit: string) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 3 }) + (unit ? " " + unit : "");
}

function Results({ values }: { values: SetupCalculation }) {
  const rows = values.kind === "battery" ? [
    ["Battery cutoff start", output(values.cutoff_start_v, "V")],
    ["Battery cutoff end", output(values.cutoff_end_v, "V")],
  ] : [
    ["Gear ratio", output(values.gear_ratio, "") + " : 1"],
    ["Motor shaft speed", output(values.shaft_rpm, "RPM")],
    ["Wheel speed", output(values.wheel_rpm, "RPM")],
    ["Estimated road speed", output(values.speed_m_s * 3.6, "km/h") + " · " + output(values.speed_m_s * (3600 / 1609.344), "mph")],
  ];
  return <dl aria-live="polite" className="grid gap-3 sm:grid-cols-2">
    {rows.map(([label, value]) => <div key={label} className="rounded-lg border border-border bg-background p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words font-semibold tabular-nums">{value}</dd>
    </div>)}
  </dl>;
}

function CalculationCard({ kind, title, description, children, worker, stageMessage, onStage }: {
  kind: SetupInput["kind"];
  title: string;
  description: string;
  children: ReactNode;
  worker: WorkspaceWorker;
  stageMessage: string | null;
  onStage: (input: SetupInput) => Promise<void>;
}) {
  const [result, setResult] = useState<{ input: SetupInput; values: SetupCalculation } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = readInput(kind, new FormData(event.currentTarget));
    setPending(true);
    setError("");
    setResult(null);
    try {
      const values = await worker.call("calculateSetup", input);
      setResult({ input, values });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setPending(false); }
  }

  return <section aria-labelledby={kind + "-calculation"} className="space-y-4 rounded-lg border border-border bg-card p-5">
    <div className="space-y-1">
      <h2 id={kind + "-calculation"} className="font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
    <form className="space-y-4" onSubmit={(event) => void calculate(event)}
      onChange={() => { setResult(null); setError(""); }}>
      <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">{children}</fieldset>
      <Button variant="outline" type="submit" disabled={pending}>
        <Calculator aria-hidden="true" />{kind === "battery" ? "Calculate cutoff" : "Calculate drivetrain"}
      </Button>
    </form>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {result ? <div className="space-y-3 border-t border-border pt-4">
      <Results values={result.values} />
      <div className="space-y-1.5">
        <Button type="button" disabled={stageMessage !== null} onClick={() => void onStage(result.input)}>
          <ClipboardCheck aria-hidden="true" />{kind === "battery" ? "Review cutoff changes" : "Review drivetrain changes"}
        </Button>
        {stageMessage ? <p className="text-xs text-muted-foreground">{stageMessage}</p> : null}
      </div>
    </div> : null}
  </section>;
}

const defaultMotorA: MotorSpec = { kv_rpm_per_v: 190, resistance_mohm: 35, max_current_a: 60, voltage_v: 44.4, gear_ratio: 2.5, wheel_diameter_mm: 90, motor_count: 2 };
const defaultMotorB: MotorSpec = { kv_rpm_per_v: 140, resistance_mohm: 48, max_current_a: 65, voltage_v: 44.4, gear_ratio: 2.2, wheel_diameter_mm: 90, motor_count: 2 };

function MotorComparisonSection({ worker }: { worker: WorkspaceWorker }) {
  const [specA, setSpecA] = useState<MotorSpec>(defaultMotorA);
  const [specB, setSpecB] = useState<MotorSpec>(defaultMotorB);
  const [resA, setResA] = useState<MotorComparisonSummary | null>(null);
  const [resB, setResB] = useState<MotorComparisonSummary | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function runComparison() {
    setBusy(true);
    setError("");
    try {
      const [a, b] = await Promise.all([
        worker.call("modelMotor", { spec: specA, steps: 40 }),
        worker.call("modelMotor", { spec: specB, steps: 40 }),
      ]);
      setResA(a);
      setResB(b);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function renderSpecFields(title: string, spec: MotorSpec, onChange: (next: MotorSpec) => void) {
    const field = (label: string, key: keyof MotorSpec, step = "any") => (
      <label className="grid gap-1 text-xs font-medium text-muted-foreground">
        {label}
        <Input type="number" step={step} value={spec[key]}
          onChange={event => onChange({ ...spec, [key]: Number(event.currentTarget.value) })} />
      </label>
    );
    return <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h3 className="font-semibold">{title}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {field("Motor Kv (RPM/V)", "kv_rpm_per_v")}
        {field("Phase R (mΩ)", "resistance_mohm")}
        {field("Max current (A)", "max_current_a")}
        {field("Battery voltage (V)", "voltage_v")}
        {field("Gear ratio", "gear_ratio")}
        {field("Wheel diameter (mm)", "wheel_diameter_mm")}
        {field("Motor count", "motor_count", "1")}
      </div>
    </div>;
  }

  return <div className="space-y-4">
    <div className="grid gap-4 lg:grid-cols-2">
      {renderSpecFields("Motor A", specA, setSpecA)}
      {renderSpecFields("Motor B", specB, setSpecB)}
    </div>
    <Button type="button" disabled={busy} onClick={() => void runComparison()}>
      <Calculator aria-hidden="true" />{busy ? "Modeling…" : "Compare motors"}
    </Button>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {resA && resB ? <div className="space-y-4 rounded-lg border border-border bg-card p-5">
      <h3 className="font-semibold">Comparison results</h3>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr><th className="px-3 py-2">Metric</th><th className="px-3 py-2">Motor A</th><th className="px-3 py-2">Motor B</th></tr>
          </thead>
          <tbody className="divide-y divide-border tabular-nums">
            <tr><td className="px-3 py-2 text-muted-foreground">Top speed</td><td className="px-3 py-2">{resA.top_speed_kmh.toFixed(1)} km/h</td><td className="px-3 py-2">{resB.top_speed_kmh.toFixed(1)} km/h</td></tr>
            <tr><td className="px-3 py-2 text-muted-foreground">Peak torque</td><td className="px-3 py-2">{resA.peak_torque_nm.toFixed(2)} Nm</td><td className="px-3 py-2">{resB.peak_torque_nm.toFixed(2)} Nm</td></tr>
            <tr><td className="px-3 py-2 text-muted-foreground">Peak wheel force</td><td className="px-3 py-2">{resA.peak_wheel_force_n.toFixed(0)} N</td><td className="px-3 py-2">{resB.peak_wheel_force_n.toFixed(0)} N</td></tr>
            <tr><td className="px-3 py-2 text-muted-foreground">Peak shaft power</td><td className="px-3 py-2">{resA.peak_power_w.toFixed(0)} W</td><td className="px-3 py-2">{resB.peak_power_w.toFixed(0)} W</td></tr>
            <tr><td className="px-3 py-2 text-muted-foreground">Max efficiency</td><td className="px-3 py-2">{resA.max_efficiency_pct.toFixed(1)}%</td><td className="px-3 py-2">{resB.max_efficiency_pct.toFixed(1)}%</td></tr>
          </tbody>
        </table>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Motor A shaft power vs speed (W)</p>
          <SeriesChart points={resA.curve.map(p => ({ elapsed: p.speed_kmh, value: p.shaft_power_w }))}
            start={0} end={Math.max(1, resA.top_speed_kmh)} leftLabel="0 km/h" rightLabel={resA.top_speed_kmh.toFixed(0) + " km/h"} label="Motor A power curve" compact />
        </div>
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Motor B shaft power vs speed (W)</p>
          <SeriesChart points={resB.curve.map(p => ({ elapsed: p.speed_kmh, value: p.shaft_power_w }))}
            start={0} end={Math.max(1, resB.top_speed_kmh)} leftLabel="0 km/h" rightLabel={resB.top_speed_kmh.toFixed(0) + " km/h"} label="Motor B power curve" compact />
        </div>
      </div>
    </div> : null}
  </div>;
}

export function SetupPanel({ worker, connected, stageMessage, onStage, onNrfPair }: {
  worker: WorkspaceWorker;
  connected: boolean;
  stageMessage: (kind: SetupInput["kind"]) => string | null;
  onStage: (input: SetupInput) => Promise<void>;
  onNrfPair?: (timeoutMs: number) => Promise<NrfPairResult>;
}) {
  const [tab, setTab] = useState<Tab>("calculators");
  const [nrfTimeout, setNrfTimeout] = useState("10000");
  const [nrfStatus, setNrfStatus] = useState("");
  const [nrfError, setNrfError] = useState("");
  const [nrfBusy, setNrfBusy] = useState(false);

  async function pairNrf() {
    if (!onNrfPair) return;
    setNrfBusy(true);
    setNrfError("");
    setNrfStatus("");
    try {
      const result = await onNrfPair(Number(nrfTimeout) || 10000);
      setNrfStatus(result === "started" ? "NRF pairing started on controller. Power on your remote in pairing mode now."
        : result === "paired" ? "NRF remote paired successfully."
        : "NRF pairing timed out or failed.");
    } catch (reason) {
      setNrfError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setNrfBusy(false);
    }
  }

  return <section aria-labelledby="setup-tools-title" className="space-y-5">
    <WorkspaceHeading id="setup-tools-title" title="Setup & tools" description="Calculate battery cutoffs and gearing, compare motor drivetrains, and pair NRF remotes." />
    <div className="studio-tabs" role="tablist" aria-label="Setup tool sections">
      <button type="button" role="tab" className="studio-tab" aria-selected={tab === "calculators"} onClick={() => setTab("calculators")}>Battery &amp; drivetrain</button>
      <button type="button" role="tab" className="studio-tab" aria-selected={tab === "comparison"} onClick={() => setTab("comparison")}>Motor comparison</button>
      <button type="button" role="tab" className="studio-tab" aria-selected={tab === "nrf"} onClick={() => setTab("nrf")}>NRF remote pairing</button>
    </div>

    {tab === "calculators" ? <div className="grid items-start gap-4 2xl:grid-cols-2">
      <CalculationCard kind="battery" title="Battery cutoff" description="Convert per-cell cutoff voltages to pack-level thresholds."
        worker={worker} stageMessage={stageMessage("battery")} onStage={onStage}>
        <BatteryInputs />
      </CalculationCard>
      <CalculationCard kind="drivetrain" title="Drivetrain" description="Estimate road speed from motor poles, gearing, wheel diameter and electrical RPM."
        worker={worker} stageMessage={stageMessage("drivetrain")} onStage={onStage}>
        <DrivetrainInputs />
      </CalculationCard>
    </div> : null}

    {tab === "comparison" ? <MotorComparisonSection worker={worker} /> : null}

    {tab === "nrf" ? <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <div className="space-y-1">
        <h2 className="font-semibold">NRF remote pairing</h2>
        <p className="text-sm text-muted-foreground">Start pairing mode on the connected controller via <code className="text-foreground">COMM_NRF_START_PAIRING</code>.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <label htmlFor="nrf-timeout" className="text-sm font-medium">Pairing window (ms)</label>
          <Input id="nrf-timeout" type="number" min={1000} max={120000} step={1000} value={nrfTimeout}
            onChange={event => setNrfTimeout(event.currentTarget.value)} className="w-40" />
        </div>
        <Button type="button" disabled={!connected || nrfBusy || !onNrfPair} onClick={() => void pairNrf()}>
          <Radio aria-hidden="true" />{nrfBusy ? "Starting…" : "Start NRF pairing"}
        </Button>
      </div>
      {!connected ? <p className="text-xs text-muted-foreground">Connect a controller to start NRF remote pairing.</p> : null}
      {nrfStatus ? <p role="status" className="text-sm text-muted-foreground">{nrfStatus}</p> : null}
      {nrfError ? <p role="alert" className="text-sm text-destructive">{nrfError}</p> : null}
    </section> : null}
  </section>;
}
