"use client";

import { Calculator, ClipboardCheck } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Input } from "@/components/ui/input";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type { SetupCalculation, SetupInput, WorkspaceWorker } from "@/lib/workspace";

const selectClass = "h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm";

function NumberField({ name, label, description, min, max, step = "any" }: {
  name: string;
  label: string;
  description: string;
  min?: number;
  max?: number;
  step?: number | "any";
}) {
  const id = useId();
  return <div className="space-y-1.5">
    <label htmlFor={id} className="text-sm font-medium">{label}</label>
    <Input id={id} name={name} type="number" step={step} min={min} max={max} required aria-describedby={id + "-help"} />
    <ControlHelp id={id + "-help"}>{description}</ControlHelp>
  </div>;
}

function BatteryInputs() {
  const [custom, setCustom] = useState(false);
  return <>
    <NumberField name="series_cells" label="Cells in series" min={1} max={65535} step={1}
      description="Count the cell groups connected in series. For a 12S4P pack, enter 12. Parallel cells increase capacity." />
    <div className="space-y-1.5">
      <label htmlFor="cutoff-profile" className="text-sm font-medium">Per-cell voltages</label>
      <select id="cutoff-profile" className={selectClass} name="cutoff" value={custom ? "custom" : "preset"} aria-describedby="cutoff-profile-help"
        onChange={(event) => setCustom(event.currentTarget.value === "custom")}>
        <option value="preset">VESC Tool lithium-ion preset</option>
        <option value="custom">Enter pack-specific voltages</option>
      </select>
      <ControlHelp id="cutoff-profile-help">{custom
        ? "Use the pack manufacturer’s limits for operation under load. The controller applies the resulting thresholds to total pack voltage."
        : "The preset starts tapering at 3.40 V per cell and ends at 3.10 V per cell for 4.2 V lithium-ion cells. Verify these values against your pack and BMS specifications."}</ControlHelp>
    </div>
    {custom ? <>
      <NumberField name="start_v" label="Start voltage per cell (V)" min={0.001}
        description="Target per-cell voltage under load when the controller should start reducing motoring current." />
      <NumberField name="end_v" label="End voltage per cell (V)" min={0.001}
        description="Target per-cell voltage when motoring current should reach zero. Equal start and end values leave no taper range." />
    </> : null}
  </>;
}

function DrivetrainInputs() {
  const [drive, setDrive] = useState("direct");
  return <>
    <NumberField name="motor_poles" label="Motor poles" min={2} max={65534} step={2}
      description="Enter the total magnetic pole count. For a motor with seven pole pairs, enter 14." />
    <NumberField name="wheel_diameter_mm" label="Rolling wheel diameter (mm)" min={0.001}
      description="Use the outside diameter of the driven tire. For greater accuracy, measure the loaded rolling circumference and divide by π." />
    <NumberField name="electrical_rpm" label="Electrical speed (eRPM)"
      description="Enter an electrical speed to evaluate. Use a negative value to calculate signed reverse speed." />
    <div className="space-y-1.5">
      <label htmlFor="setup-drive" className="text-sm font-medium">Drive type</label>
      <select id="setup-drive" className={selectClass} name="drive" value={drive} aria-describedby="setup-drive-help"
        onChange={(event) => setDrive(event.currentTarget.value)}>
        <option value="direct">Direct drive</option>
        <option value="teeth">Pulley or sprocket tooth counts</option>
        <option value="ratio">Known overall ratio</option>
      </select>
      <ControlHelp id="setup-drive-help">{drive === "direct"
        ? "Use 1:1 when the motor shaft and wheel turn at the same speed."
        : drive === "teeth" ? "Use the driven wheel tooth count divided by the motor tooth count for a single-stage drive."
          : "Enter the total number of motor shaft revolutions per wheel revolution, including every reduction stage."}</ControlHelp>
    </div>
    {drive === "teeth" ? <>
      <NumberField name="motor_teeth" label="Motor pulley or sprocket teeth" min={1} max={65535} step={1}
        description="Count the teeth on the driving sprocket attached to the motor." />
      <NumberField name="wheel_teeth" label="Wheel pulley or sprocket teeth" min={1} max={65535} step={1}
        description="Count the teeth on the driven sprocket attached to the wheel." />
    </> : drive === "ratio" ? <NumberField name="ratio" label="Motor revolutions per wheel revolution" min={0.000001}
      description="For a 3:1 reduction, enter 3. Ratios below one describe a wheel that turns faster than the motor shaft." /> : null}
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
    ["Battery cutoff start", output(values.cutoff_start_v, "V"), "Pack voltage where motoring current begins to taper."],
    ["Battery cutoff end", output(values.cutoff_end_v, "V"), "Pack voltage where motoring current reaches zero. The BMS still provides cell-level protection."],
  ] : [
    ["Gear ratio", output(values.gear_ratio, "") + " : 1", "Motor shaft revolutions for one wheel revolution."],
    ["Motor shaft speed", output(values.shaft_rpm, "RPM"), "Electrical RPM divided by the number of pole pairs."],
    ["Wheel speed", output(values.wheel_rpm, "RPM"), "Motor shaft speed divided by the gear ratio."],
    ["Estimated road speed", output(values.speed_m_s * 3.6, "km/h") + " · " + output(values.speed_m_s * (3600 / 1609.344), "mph"),
      "Wheel speed multiplied by rolling circumference. Tire deformation and slip affect real speed."],
  ];
  return <dl aria-live="polite" className="grid gap-3 sm:grid-cols-2">
    {rows.map(([label, value, description]) => <div key={label} className="rounded-lg border border-border p-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words font-semibold tabular-nums">{value}</dd>
      <dd className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</dd>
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

  return <section aria-labelledby={kind + "-calculation"} className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
    <div className="space-y-1">
      <h2 id={kind + "-calculation"} className="font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
    <form className="space-y-4" onSubmit={(event) => void calculate(event)}
      onChange={() => { setResult(null); setError(""); }}>
      <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">{children}</fieldset>
      <DescribedButton variant="outline" type="submit" disabled={pending}
        description={kind === "battery" ? "Multiply each per-cell voltage by the series cell count." : "Calculate the overall ratio, motor and wheel RPM, and estimated road speed."}>
        <Calculator aria-hidden="true" />{kind === "battery" ? "Calculate cutoff" : "Calculate drivetrain"}
      </DescribedButton>
    </form>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {result ? <>
      <Results values={result.values} />
      <DescribedButton disabled={stageMessage !== null} onClick={() => void onStage(result.input)}
        description={stageMessage ?? (kind === "battery"
          ? "Add both voltages to the motor draft at the selected firmware’s precision and open change review."
          : "Add motor poles, gear ratio, and wheel diameter to the motor draft and open change review. The speed estimate stays in the calculator.")}>
        <ClipboardCheck aria-hidden="true" />{kind === "battery" ? "Review cutoff changes" : "Review drivetrain changes"}
      </DescribedButton>
    </> : null}
  </section>;
}

export function SetupPanel({ worker, stageMessage, onStage }: {
  worker: WorkspaceWorker;
  stageMessage: (kind: SetupInput["kind"]) => string | null;
  onStage: (input: SetupInput) => Promise<void>;
}) {
  return <section aria-labelledby="setup-tools-title" className="space-y-4">
    <WorkspaceHeading id="setup-tools-title" title="Setup calculators" description="Calculate battery cutoff and drivetrain settings offline. Add values to your motor draft for review." />
    <div className="grid items-start gap-4 2xl:grid-cols-2">
    <CalculationCard kind="battery" title="Battery cutoff" description="Convert per-cell cutoff voltages to pack-level thresholds."
      worker={worker} stageMessage={stageMessage("battery")} onStage={onStage}>
      <BatteryInputs />
    </CalculationCard>
    <CalculationCard kind="drivetrain" title="Drivetrain" description="Estimate road speed from motor poles, gearing, wheel diameter and electrical RPM."
      worker={worker} stageMessage={stageMessage("drivetrain")} onStage={onStage}>
      <DrivetrainInputs />
    </CalculationCard>
    </div>
  </section>;
}
