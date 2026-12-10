"use client";

import { ArrowLeft, ArrowRight, Cable, Check, ClipboardCheck, Radio } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Input } from "@/components/ui/input";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { formattedValue, type MotorMeasurements, type MotorSetupTarget, type NewMotorSetup, type OpenWorkspace } from "@/lib/workspace";

const steps = ["Connection", "Vehicle", "Measurements", "Review"] as const;
type Geometry = MotorSetupTarget["geometry"];

function NumberEntry({ name, label, description, initial, min = 0.000001, step = "any" }: {
  name: string;
  label: string;
  description: string;
  initial?: number;
  min?: number;
  step?: number | "any";
}) {
  const id = useId();
  return <div className="space-y-1.5">
    <label htmlFor={id} className="text-sm font-medium">{label}</label>
    <Input id={id} name={name} type="number" step={step} min={min} defaultValue={initial && Number(initial.toPrecision(8))}
      required aria-describedby={id + "-help"} />
    <ControlHelp id={id + "-help"}>{description}</ControlHelp>
  </div>;
}

export function DeviceSetupPanel({ source, ready, onConnect, readTarget, detect, preview, openReview }: {
  source: string;
  ready: boolean;
  onConnect: () => void;
  readTarget: () => Promise<MotorSetupTarget>;
  detect: () => Promise<MotorMeasurements>;
  preview: (input: NewMotorSetup) => Promise<OpenWorkspace>;
  openReview: (input: NewMotorSetup) => Promise<void>;
}) {
  const [step, setStep] = useState(0);
  const [target, setTarget] = useState<MotorSetupTarget | null>(null);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [measurements, setMeasurements] = useState<MotorMeasurements | null>(null);
  const [mode, setMode] = useState<"simulated" | "measured">("measured");
  const [review, setReview] = useState<{ input: NewMotorSetup; result: OpenWorkspace } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  function advance(next: number) {
    setError("");
    setStep(next);
    requestAnimationFrame(() => heading.current?.focus());
  }

  async function perform(task: () => Promise<void>) {
    setPending(true);
    setError("");
    try { await task(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setPending(false); }
  }

  function readVehicle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setGeometry({
      motor_poles: Number(form.get("poles")),
      wheel_diameter_mm: Number(form.get("wheel")),
      gear_ratio: Number(form.get("ratio")),
      battery_cells: Number(form.get("cells")),
    });
    advance(2);
  }

  async function previewMeasurements(next: MotorMeasurements) {
    if (!geometry) return;
    setMeasurements(next);
    const input = { ...geometry, measurements: next };
    const result = await preview(input);
    setReview({ input, result });
    advance(3);
  }

  function enterMeasurements(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void perform(() => previewMeasurements({
      resistance_mohm: Number(form.get("resistance")),
      inductance_uh: Number(form.get("inductance")),
      flux_linkage_mwb: Number(form.get("flux")),
    }));
  }

  return <section aria-labelledby="device-setup-title" className="space-y-4">
    <WorkspaceHeading id="device-setup-title" title="New Device Setup" description="Read the controller, describe the vehicle, and review a field-oriented motor configuration." />
    <ol aria-label="Setup progress" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {steps.map((label, index) => <li key={label} aria-current={index === step ? "step" : undefined}
        className={"flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2.5 text-sm " +
          (index === step ? "border-input bg-secondary font-semibold text-foreground" : "border-border bg-card text-muted-foreground")}>
        <span className="grid size-6 shrink-0 place-items-center rounded-full border border-input text-xs tabular-nums">
          {index < step ? <Check className="size-3.5" aria-label="Complete" /> : index + 1}
        </span>
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </li>)}
    </ol>
    <div className="space-y-5 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div className="space-y-1">
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-tight focus:outline-none">{steps[step]}</h2>
        {target && step > 0 ? <p className="text-sm text-muted-foreground">{target.label} · firmware {target.version}</p> : null}
      </div>
      {error ? <p role="alert" className="rounded-lg border border-border p-3 text-sm text-destructive">{error}</p> : null}
      {step === 0 ? <div className="space-y-4">
        <div className="studio-option-note">
          <p className="font-semibold">{source}</p>
          <p className="studio-prose">Read this controller’s identity and current motor settings so the wizard can check its firmware and use its settings as the starting point.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <DescribedButton disabled={pending || !ready} description="Read the current motor configuration and start the vehicle step."
            onClick={() => void perform(async () => {
              const next = await readTarget();
              setTarget(next);
              setGeometry(next.geometry);
              setMode(next.simulated ? "simulated" : "measured");
              setMeasurements(null);
              advance(1);
            })}><ArrowRight aria-hidden="true" />{pending ? "Reading controller…" : "Read motor settings"}</DescribedButton>
          <DescribedButton variant="outline" disabled={pending || !ready} description="Choose a controller connection or the simulator."
            onClick={onConnect}><Cable aria-hidden="true" />Choose connection</DescribedButton>
        </div>
      </div> : null}
      {step === 1 && geometry ? <form className="space-y-4" onSubmit={readVehicle}>
        <p className="text-sm text-muted-foreground">Check the starting values against the motor, wheel, drivetrain and battery on your vehicle.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberEntry name="poles" label="Motor poles" initial={geometry.motor_poles} min={2} step={2}
            description="Total magnetic poles, twice the number of pole pairs." />
          <NumberEntry name="wheel" label="Rolling wheel diameter (mm)" initial={geometry.wheel_diameter_mm} min={0.001}
            description="Use the driven tire’s rolling diameter. This affects the displayed road speed and distance." />
          <NumberEntry name="ratio" label="Motor revolutions per wheel revolution" initial={geometry.gear_ratio}
            description="Use 1 for direct drive. For a single-stage drive, divide wheel sprocket teeth by motor sprocket teeth." />
          <NumberEntry name="cells" label="Battery cells in series" initial={geometry.battery_cells} min={1} step={1}
            description="Enter the series count, such as 12 for a 12S4P pack. The wizard uses this for battery reporting. Review cutoff voltages separately." />
        </div>
        <DescribedButton type="submit" description="Keep these values and choose how to provide the FOC motor model.">
          <ArrowRight aria-hidden="true" />Continue to measurements
        </DescribedButton>
      </form> : null}
      {step === 2 && target ? <>
        <div className="flex flex-wrap gap-3">
          {target.simulated ? <DescribedButton variant={mode === "simulated" ? "default" : "outline"} aria-pressed={mode === "simulated"}
            disabled={pending} description="Use the virtual motor’s resistance, inductance and flux measurements." onClick={() => setMode("simulated")}>
            <Radio aria-hidden="true" />Virtual detection
          </DescribedButton> : null}
          <DescribedButton variant={mode === "measured" ? "default" : "outline"} aria-pressed={mode === "measured"}
            disabled={pending} description="Use measured values from a compatible FOC setup or measurement tool." onClick={() => setMode("measured")}>
            Enter measured values
          </DescribedButton>
        </div>
        {target.simulated ? null : <p className="studio-prose">Automatic detection on physical motors requires hardware qualification. Use known FOC values to prepare a draft on this controller.</p>}
        {mode === "simulated" ? <DescribedButton disabled={pending} description="Get the measurements for the selected virtual motor and preview the settings without writing them."
          onClick={() => void perform(async () => previewMeasurements(await detect()))}>
          <Radio aria-hidden="true" />{pending ? "Reading virtual motor…" : "Run virtual detection"}
        </DescribedButton> : <form className="space-y-4" onSubmit={enterMeasurements}>
          <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-3">
            <NumberEntry name="resistance" label="Motor resistance (mΩ)" initial={measurements?.resistance_mohm}
              description="Use the resistance reported by a VESC-compatible FOC measurement. A meter across two terminals reports a different value." />
            <NumberEntry name="inductance" label="Motor inductance (µH)" initial={measurements?.inductance_uh}
              description="Use the motor-model inductance reported by the measurement tool, in microhenries." />
            <NumberEntry name="flux" label="Flux linkage (mWb)" initial={measurements?.flux_linkage_mwb}
              description="Use the measured motor flux linkage, in milliwebers." />
          </fieldset>
          <DescribedButton type="submit" disabled={pending} description="Check the inputs against the selected firmware and preview the resulting edit.">
            <ArrowRight aria-hidden="true" />Preview motor setup
          </DescribedButton>
        </form>}
      </> : null}
      {step === 3 && review ? <>
        <p className="studio-prose">These are the settings at the selected firmware’s wire precision. Check the FOC sensor mode, battery cutoffs and current limits in Configuration separately.</p>
        {review.result.changes.length ? <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {review.result.changes.map(({ key, before, after }) => {
            const parameter = review.result.schema.parameters.find(parameter => parameter.key === key);
            return <div key={key} className="min-w-0 space-y-1 rounded-lg border border-border p-3">
              <dt className="text-sm text-muted-foreground">{parameter?.label ?? key}</dt>
              <dd className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
                <span className="text-muted-foreground">{formattedValue(parameter, before)}</span>
                <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="font-semibold">{formattedValue(parameter, after)}</span>
              </dd>
            </div>;
          })}
        </dl> : <p className="text-sm text-muted-foreground">The starting configuration already matches these values.</p>}
        <DescribedButton disabled={pending} description="Move these values into a configuration draft. The review includes export, backup and simulator write controls."
          onClick={() => void perform(() => openReview(review.input))}>
          <ClipboardCheck aria-hidden="true" />Open configuration review
        </DescribedButton>
      </> : null}
      {step > 0 ? <div className="border-t border-border pt-3">
        <DescribedButton variant="ghost" description={"Return to " + steps[step - 1].toLowerCase() + "."}
          disabled={pending} onClick={() => advance(step - 1)}><ArrowLeft aria-hidden="true" />Back</DescribedButton>
      </div> : null}
    </div>
  </section>;
}
