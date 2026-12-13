"use client";

import { ArrowLeft, ArrowRight, Cable, Check, ClipboardCheck, Radio, RefreshCw, ShieldAlert, Square } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { ControlHelp } from "@/components/control-help";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { formattedValue, type EncoderDetectionResult, type HallDetectionResult, type MotorMeasurements, type MotorSetupTarget, type NewMotorSetup, type OpenWorkspace } from "@/lib/workspace";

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

export function DeviceSetupPanel({ connected, source, ready, onConnect, onClose, readTarget, detect, detectAllCanFoc, detectHall, detectEncoder, spinDirectionTest, stopMotor, invertDirection, preview, openReview }: {
  connected: boolean;
  source: string;
  ready: boolean;
  onConnect: () => void;
  onClose: () => void;
  readTarget: () => Promise<MotorSetupTarget>;
  detect: (options: { currentA: number; erpmPerSec: number; duty: number }) => Promise<MotorMeasurements>;
  detectAllCanFoc?: (params: {
    detectCan: boolean;
    maxPowerLossW: number;
    minCurrentInA: number;
    maxCurrentInA: number;
    openloopRpm: number;
    slErpm: number;
  }) => Promise<{ code: number; ok: boolean }>;
  detectHall?: (currentA: number) => Promise<HallDetectionResult>;
  detectEncoder?: (currentA: number) => Promise<EncoderDetectionResult>;
  spinDirectionTest?: (duty: number) => Promise<void>;
  stopMotor?: () => Promise<void>;
  invertDirection?: () => Promise<void>;
  preview: (input: NewMotorSetup) => Promise<OpenWorkspace>;
  openReview: (input: NewMotorSetup) => Promise<void>;
}) {
  const [step, setStep] = useState(0);
  const [target, setTarget] = useState<MotorSetupTarget | null>(null);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [measurements, setMeasurements] = useState<MotorMeasurements | null>(null);
  const [mode, setMode] = useState<"detect" | "all_can" | "measured">("detect");
  const [spinConfirmed, setSpinConfirmed] = useState(false);
  const [detectCurrent, setDetectCurrent] = useState("10");
  const [detectCanBus, setDetectCanBus] = useState(true);
  const [maxPowerLoss, setMaxPowerLoss] = useState("60");
  const [minCurrIn, setMinCurrIn] = useState("-40");
  const [maxCurrIn, setMaxCurrIn] = useState("40");
  const [openloopRpm, setOpenloopRpm] = useState("1500");
  const [slErpm, setSlErpm] = useState("4000");
  const [allCanMessage, setAllCanMessage] = useState("");
  const [directionNotice, setDirectionNotice] = useState("");
  const [hallResult, setHallResult] = useState<HallDetectionResult | null>(null);
  const [encoderResult, setEncoderResult] = useState<EncoderDetectionResult | null>(null);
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

  return <Modal title="New Device Setup" description="Read the connected controller, configure vehicle geometry, detect FOC motor parameters, and review before writing."
    closeLabel="Close device setup" onClose={onClose} busy={pending}>
    <ol aria-label="Setup progress" className="studio-setup-steps">
      {steps.map((label, index) => <li key={label} aria-current={index === step ? "step" : undefined}>
        <span className="studio-step-number">
          {index < step ? <Check className="size-3.5" aria-label="Complete" /> : String(index + 1).padStart(2, "0")}
        </span>
        <span>{label}</span>
      </li>)}
    </ol>
    <div className="studio-setup-content">
      <div className="space-y-1">
        <h3 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-tight focus:outline-none">{steps[step]}</h3>
        {target && step > 0 ? <p className="text-sm text-muted-foreground">{target.label} · firmware {target.version}</p> : null}
      </div>
      {error ? <p role="alert" className="rounded-lg border border-border bg-background p-3 text-sm text-destructive">{error}</p> : null}
      {step === 0 ? <div className="space-y-4">
        <div className="studio-option-note">
          <p className="font-semibold">{connected ? source : "No controller connected"}</p>
          <p className="studio-prose">
            {connected
              ? "Read this controller’s firmware identity and current motor settings to begin guided FOC setup."
              : "Connect a VESC controller first via USB, Bluetooth, or TCP/UDP."}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          {connected ? (
            <Button type="button" disabled={pending || !ready}
              onClick={() => void perform(async () => {
                const next = await readTarget();
                setTarget(next);
                setGeometry(next.geometry);
                setMeasurements(null);
                advance(1);
              })}><ArrowRight aria-hidden="true" />{pending ? "Reading controller…" : "Read motor settings"}</Button>
          ) : null}
          <Button type="button" variant={connected ? "outline" : "default"} disabled={pending || !ready} onClick={onConnect}>
            <Cable aria-hidden="true" />{connected ? "Change connection" : "Connect controller"}
          </Button>
        </div>
      </div> : null}

      {step === 1 && geometry ? <form className="space-y-4" onSubmit={readVehicle}>
        <p className="text-sm text-muted-foreground">Verify the vehicle geometry and battery pack series count.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberEntry name="poles" label="Motor poles" initial={geometry.motor_poles} min={2} step={2}
            description="Total magnetic poles (twice the number of pole pairs)." />
          <NumberEntry name="wheel" label="Rolling wheel diameter (mm)" initial={geometry.wheel_diameter_mm} min={0.001}
            description="Outside rolling diameter of the driven wheel." />
          <NumberEntry name="ratio" label="Motor revolutions per wheel revolution" initial={geometry.gear_ratio}
            description="Use 1 for direct drive, or wheel teeth divided by motor teeth." />
          <NumberEntry name="cells" label="Battery cells in series" initial={geometry.battery_cells} min={1} step={1}
            description="Series cell count (e.g. 12 for 12S)." />
        </div>
        <Button type="submit"><ArrowRight aria-hidden="true" />Continue to measurements</Button>
      </form> : null}

      {step === 2 && target ? <div className="space-y-4">
        <div className="studio-tabs" role="tablist" aria-label="Detection method">
          <button type="button" role="tab" className="studio-tab" aria-selected={mode === "detect"} disabled={pending} onClick={() => setMode("detect")}>
            Single motor FOC
          </button>
          <button type="button" role="tab" className="studio-tab" aria-selected={mode === "all_can"} disabled={pending} onClick={() => setMode("all_can")}>
            All-CAN Auto FOC
          </button>
          <button type="button" role="tab" className="studio-tab" aria-selected={mode === "measured"} disabled={pending} onClick={() => setMode("measured")}>
            Enter known values
          </button>
        </div>

        {mode === "all_can" ? <div className="space-y-4 rounded-lg border border-border bg-background p-4">
          <div className="flex items-start gap-2.5 text-sm">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <p className="text-muted-foreground">
              Runs VESC firmware <code className="text-foreground">COMM_DETECT_APPLY_ALL_FOC</code> across the local controller and all CAN-linked ESCs (ideal for dual/4WD esk8, scooters, and e-bikes). All wheels must be lifted off the ground.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5">
              <label htmlFor="all-foc-power" className="text-xs font-medium">Max power loss (W)</label>
              <Input id="all-foc-power" type="number" min={5} max={5000} value={maxPowerLoss} onChange={e => setMaxPowerLoss(e.currentTarget.value)} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="all-foc-min-in" className="text-xs font-medium">Battery regen max (A)</label>
              <Input id="all-foc-min-in" type="number" min={-500} max={0} value={minCurrIn} onChange={e => setMinCurrIn(e.currentTarget.value)} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="all-foc-max-in" className="text-xs font-medium">Battery discharge max (A)</label>
              <Input id="all-foc-max-in" type="number" min={1} max={500} value={maxCurrIn} onChange={e => setMaxCurrIn(e.currentTarget.value)} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="all-foc-openloop" className="text-xs font-medium">Openloop eRPM</label>
              <Input id="all-foc-openloop" type="number" min={100} max={50000} value={openloopRpm} onChange={e => setOpenloopRpm(e.currentTarget.value)} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="all-foc-sl" className="text-xs font-medium">Sensorless eRPM</label>
              <Input id="all-foc-sl" type="number" min={100} max={100000} value={slErpm} onChange={e => setSlErpm(e.currentTarget.value)} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={detectCanBus} onChange={e => setDetectCanBus(e.currentTarget.checked)} />
              Include all CAN-connected controllers
            </label>
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox checked={spinConfirmed} onChange={e => setSpinConfirmed(e.currentTarget.checked)} />
              All wheels are clear to spin safely
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={pending || !spinConfirmed || !detectAllCanFoc}
              onClick={() => void perform(async () => {
                if (!detectAllCanFoc) return;
                setAllCanMessage("");
                const res = await detectAllCanFoc({
                  detectCan: detectCanBus,
                  maxPowerLossW: Number(maxPowerLoss) || 60,
                  minCurrentInA: Number(minCurrIn) || -40,
                  maxCurrentInA: Number(maxCurrIn) || 40,
                  openloopRpm: Number(openloopRpm) || 1500,
                  slErpm: Number(slErpm) || 4000,
                });
                if (!res.ok) throw new Error(`All-FOC detection failed on controller (code ${res.code}).`);
                setAllCanMessage(`All-FOC detection completed (result ${res.code}). Parameters were computed and applied by firmware — run Motor Direction Check below.`);
              })}>
              <Radio aria-hidden="true" />{pending ? "Detecting all CAN motors…" : "Run All-CAN Auto FOC"}
            </Button>
          </div>
          {allCanMessage ? <p role="status" className="rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground">{allCanMessage}</p> : null}
          {spinDirectionTest ? (
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-xs font-medium text-muted-foreground">Motor direction check (5% duty pulse)</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={pending || !spinConfirmed}
                  onClick={() => void perform(async () => {
                    await spinDirectionTest(0.05);
                    setDirectionNotice("Spinning motor forward at 5% duty. Press Stop or Invert if backwards.");
                  })}>
                  <Radio aria-hidden="true" />Test forward spin (5%)
                </Button>
                {stopMotor ? (
                  <Button type="button" variant="destructive" disabled={pending}
                    onClick={() => void perform(async () => {
                      await stopMotor();
                      setDirectionNotice("Motor stopped.");
                    })}>
                    <Square aria-hidden="true" />Stop motor
                  </Button>
                ) : null}
                {invertDirection ? (
                  <Button type="button" variant="outline" disabled={pending}
                    onClick={() => void perform(async () => {
                      await invertDirection();
                      setDirectionNotice("Staged inverted motor direction (m_invert_direction) in your Motor configuration draft.");
                    })}>
                    <RefreshCw aria-hidden="true" />Invert motor direction
                  </Button>
                ) : null}
              </div>
              {directionNotice ? <p role="status" className="text-xs text-muted-foreground">{directionNotice}</p> : null}
            </div>
          ) : null}
        </div> : mode === "detect" ? <div className="space-y-4 rounded-lg border border-border bg-background p-4">
          <div className="flex items-start gap-2.5 text-sm">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <p className="text-muted-foreground">
              FOC detection runs <code className="text-foreground">COMM_DETECT_MOTOR_R_L</code> followed by open-loop flux linkage measurement (<code className="text-foreground">COMM_DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP</code>). The motor will beep and spin briefly.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 items-end">
            <div className="space-y-1.5">
              <label htmlFor="detect-current" className="text-sm font-medium">Detection current (A)</label>
              <Input id="detect-current" type="number" min={1} max={100} step="any" value={detectCurrent}
                onChange={event => setDetectCurrent(event.currentTarget.value)} aria-describedby="detect-current-help" />
              <ControlHelp id="detect-current-help">Use 5–15 A for typical hub/outrunner motors.</ControlHelp>
            </div>
            <label className="flex items-center gap-2.5 pb-2 text-sm font-medium">
              <Checkbox checked={spinConfirmed} onChange={event => setSpinConfirmed(event.currentTarget.checked)} />
              Wheel / motor is clear to spin safely
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={pending || !spinConfirmed}
              onClick={() => void perform(async () => {
                const currentA = Number(detectCurrent) || 10;
                const measured = await detect({ currentA, erpmPerSec: 1500, duty: 0.3 });
                await previewMeasurements(measured);
              })}>
              <Radio aria-hidden="true" />{pending ? "Detecting motor…" : "Run FOC R/L & flux detection"}
            </Button>
            {detectHall ? (
              <Button type="button" variant="outline" disabled={pending || !spinConfirmed}
                onClick={() => void perform(async () => setHallResult(await detectHall(Number(detectCurrent) || 10)))}>
                Detect Hall sensors
              </Button>
            ) : null}
            {detectEncoder ? (
              <Button type="button" variant="outline" disabled={pending || !spinConfirmed}
                onClick={() => void perform(async () => setEncoderResult(await detectEncoder(Number(detectCurrent) || 10)))}>
                Detect encoder
              </Button>
            ) : null}
          </div>
          {hallResult ? <p role="status" className="rounded-lg border border-border bg-card px-3 py-2 text-xs font-mono">
            Hall table ({hallResult.ok ? "OK" : "Failed"}): [{hallResult.table.join(", ")}]
          </p> : null}
          {encoderResult ? <p role="status" className="rounded-lg border border-border bg-card px-3 py-2 text-xs font-mono">
            Encoder: offset {encoderResult.offset.toFixed(2)}° · ratio {encoderResult.ratio.toFixed(2)} · {encoderResult.inverted ? "inverted" : "normal"}
          </p> : null}
        </div> : <form className="space-y-4" onSubmit={enterMeasurements}>
          <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-3">
            <NumberEntry name="resistance" label="Motor resistance (mΩ)" initial={measurements?.resistance_mohm}
              description="Phase resistance from VESC FOC measurement." />
            <NumberEntry name="inductance" label="Motor inductance (µH)" initial={measurements?.inductance_uh}
              description="Phase inductance in microhenries." />
            <NumberEntry name="flux" label="Flux linkage (mWb)" initial={measurements?.flux_linkage_mwb}
              description="Permanent magnet flux linkage in milliwebers." />
          </fieldset>
          <Button type="submit" disabled={pending}><ArrowRight aria-hidden="true" />Preview motor setup</Button>
        </form>}
      </div> : null}

      {step === 3 && review ? <div className="space-y-4">
        <p className="studio-prose">Reviewed settings quantized to firmware {target?.version} wire precision. Open Configuration Review to verify and write to the controller with automatic backup and readback verification.</p>
        {review.result.changes.length ? <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {review.result.changes.map(({ key, before, after }) => {
            const parameter = review.result.schema.parameters.find(parameter => parameter.key === key);
            return <div key={key} className="min-w-0 space-y-1 rounded-lg border border-border bg-background p-3">
              <dt className="text-xs text-muted-foreground">{parameter?.label ?? key}</dt>
              <dd className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
                <span className="text-muted-foreground">{formattedValue(parameter, before)}</span>
                <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="font-semibold">{formattedValue(parameter, after)}</span>
              </dd>
            </div>;
          })}
        </dl> : <p className="text-sm text-muted-foreground">The controller configuration already matches these values.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={pending} onClick={() => void perform(() => openReview(review.input))}>
            <ClipboardCheck aria-hidden="true" />Open configuration review
          </Button>
          {spinDirectionTest ? (
            <Button type="button" variant="outline" disabled={pending || !spinConfirmed}
              onClick={() => void perform(async () => {
                await spinDirectionTest(0.05);
                setDirectionNotice("Spinning motor at 5% duty for direction check.");
              })}>
              Test spin (5%)
            </Button>
          ) : null}
          {stopMotor ? (
            <Button type="button" variant="destructive" disabled={pending}
              onClick={() => void perform(async () => {
                await stopMotor();
                setDirectionNotice("Motor stopped.");
              })}>
              <Square aria-hidden="true" />Stop
            </Button>
          ) : null}
          {invertDirection ? (
            <Button type="button" variant="outline" disabled={pending}
              onClick={() => void perform(async () => {
                await invertDirection();
                setDirectionNotice("Inverted m_invert_direction in draft.");
              })}>
              <RefreshCw aria-hidden="true" />Invert direction
            </Button>
          ) : null}
        </div>
        {directionNotice ? <p role="status" className="text-xs text-muted-foreground">{directionNotice}</p> : null}
      </div> : null}

      {step > 0 ? <div className="border-t border-border pt-3">
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => advance(step - 1)}>
          <ArrowLeft aria-hidden="true" />Back
        </Button>
      </div> : null}
    </div>
  </Modal>;
}
