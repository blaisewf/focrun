"use client";

import { RotateCcw } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { useId, useState } from "react";

import { ParameterDescription } from "@/components/parameter-description";
import { Accordion } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parameterGuidance } from "@/lib/parameter-guidance";
import type { ParameterHelp } from "@/lib/parameter-help";
import { formattedValue, presentation, type Parameter, type Value } from "@/lib/workspace";

type Props = {
  parameter: Parameter;
  value: Value | undefined;
  baselineValue?: Value | undefined;
  changed: boolean;
  help: ParameterHelp | undefined;
  catalog: boolean;
  disabled: boolean;
  onCommit: (key: string, value: string) => Promise<void>;
};

export function ParameterField({ parameter, value, baselineValue, changed, help, catalog, disabled, onCommit }: Props) {
  const id = useId();
  const [error, setError] = useState("");
  const display = presentation(parameter);
  const realValue = display && typeof value?.value === "number"
    ? String(Number((value.value * display.factor).toFixed(Math.min(display.decimals, 15))))
    : String(value?.value ?? "");
  const editor = parameter.editor;
  const guidance = catalog ? parameterGuidance(parameter.key) : undefined;
  const choices = editor.type === "choice" && guidance?.choices
    ? parameter.options.flatMap(option => {
      const meaning = guidance.choices?.[option];
      return meaning ? [{ option, meaning }] : [];
    }) : [];
  const selected = value?.type === "choice" ? parameter.options[value.value] : undefined;
  const selectedMeaning = choices.find(entry => entry.option === selected);
  const otherChoices = choices.filter(entry => entry !== selectedMeaning);
  const limits = display
    ? formatLimit(display.min, display.decimals) + " to " + formatLimit(display.max, display.decimals)
      + (display.unit ? " " + display.unit : "")
    : editor.type === "bits" && !parameter.options.length ? "0 to 255"
    : editor.type === "text" && editor.max_length ? "Up to " + editor.max_length + " characters"
    : null;
  const describedBy = [id + "-description", guidance?.checks && id + "-checks", selectedMeaning && id + "-meaning",
    (parameter.default || limits) && id + "-limits", error && id + "-error"].filter(Boolean).join(" ");

  async function commit(text: string) {
    if (text === realValue) return;
    try {
      if (display && (!text.trim() || !Number.isFinite(Number(text)))) {
        throw new Error("Enter a number within the displayed range");
      }
      const raw = display ? Number(text) / display.factor : undefined;
      const canonical = raw === undefined ? text : String(editor.type === "integer" ? Math.round(raw) : raw);
      await onCommit(parameter.key, canonical);
      setError("");
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <article className="studio-parameter rounded-lg border border-border" data-changed={changed ? "true" : undefined}>
      <div className="studio-parameter-label min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {changed ? <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-[var(--warning)]" /> : null}
          {editor.type === "help" || (editor.type === "bits" && parameter.options.length > 0) ? (
            <p className="text-base font-semibold">{parameter.label}</p>
          ) : <label className="text-base font-semibold" htmlFor={id}>{parameter.label}</label>}
          {changed ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning)]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--warning)]">
                Edited{baselineValue ? ` · Was ${formattedValue(parameter, baselineValue)}` : ""}
              </span>
              {baselineValue !== undefined ? (
                <Button type="button" variant="ghost" size="icon-xs" disabled={disabled}
                  title={`Revert ${parameter.label}`} aria-label={`Revert ${parameter.label}`}
                  onClick={() => void onCommit(parameter.key, String(baselineValue.value))}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                </Button>
              ) : null}
            </span>
          ) : null}
        </div>
        <div className="mt-1 wrap-anywhere font-mono text-xs text-muted-foreground">{parameter.key}</div>
      </div>
      {editor.type === "help" ? null : (
        <div className="studio-parameter-control min-w-0">
          {editor.type === "boolean" ? (
            <div className="inline-flex min-h-11 items-center gap-2.5 text-sm font-medium text-foreground">
              <Checkbox id={id} role="switch"
                disabled={disabled} aria-describedby={describedBy} aria-invalid={Boolean(error)}
                checked={value?.type === "boolean" && value.value} onChange={(event) => void commit(String(event.currentTarget.checked))} />
              <span aria-hidden="true">{value?.value ? "On" : "Off"}</span>
            </div>
          ) : editor.type === "choice" ? (
            <Select id={id} className="w-full" value={realValue}
              disabled={disabled} aria-describedby={describedBy} aria-invalid={Boolean(error)}
              onChange={(event) => void commit(event.currentTarget.value)}>
              {value?.type === "choice" && parameter.options[value.value] === undefined
                ? <option value={value.value}>Unknown ({value.value})</option> : null}
              {parameter.options.map((option, index) => <option key={index} value={index}>{option}</option>)}
            </Select>
          ) : editor.type === "bits" && parameter.options.length > 0 ? (
            <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-1" aria-describedby={describedBy}>
              <legend className="sr-only">{parameter.label}</legend>
              {parameter.options.slice(0, 8).map((label, bit) => (
                <label key={bit} className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={(Number(value?.value ?? 0) & (1 << bit)) !== 0}
                    onChange={() => void commit(String(Number(value?.value ?? 0) ^ (1 << bit)))} />
                  {label}
                </label>
              ))}
            </fieldset>
          ) : (
            <div className="relative">
              <Input key={realValue} id={id} type={editor.type === "text" ? "text" : "number"}
                className={display?.unit ? "h-9 pr-14 text-base tabular-nums sm:text-sm" : "h-9 text-base tabular-nums sm:text-sm"}
                maxLength={editor.type === "text" ? editor.max_length || undefined : undefined}
                min={editor.type === "bits" ? 0 : display?.min} max={editor.type === "bits" ? 255 : display?.max}
                step={display?.step ?? (editor.type === "bits" ? 1 : undefined)}
                defaultValue={realValue} disabled={disabled} aria-invalid={Boolean(error)} aria-describedby={describedBy}
                onBlur={(event) => void commit(event.currentTarget.value)}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
              {display?.unit ? <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-2.5 flex max-w-12 items-center overflow-hidden font-mono text-xs font-medium text-muted-foreground">{display.unit}</span> : null}
            </div>
          )}
          {error ? <div id={id + "-error"} role="alert" className="mt-1 text-xs text-destructive">{error}</div> : null}
        </div>
      )}
      <div className="studio-parameter-help min-w-0 space-y-3">
        <ParameterDescription help={help} selected={selected} id={id + "-description"} />
        {selectedMeaning ? <p id={id + "-meaning"} className="studio-prose">{selectedMeaning.meaning}</p> : null}
        {guidance?.checks ? (
          <div id={id + "-checks"} className="studio-option-note">
            <p className="font-semibold">Before changing</p>
            <p className="studio-prose">{guidance.checks}</p>
          </div>
        ) : null}
        {otherChoices.length ? <Accordion title="Compare available values" detail={otherChoices.length} className="rounded-lg border border-border">
          <dl className="studio-help-sections border-t border-border p-3 sm:p-4">
            {otherChoices.map(({ option, meaning }) => <div key={option} className="min-w-0 space-y-1 rounded-lg border border-border bg-background/45 p-3">
              <dt className="text-sm font-semibold">{option}</dt>
              <dd className="studio-prose">{meaning}</dd>
            </div>)}
          </dl>
        </Accordion> : null}
        {parameter.default || limits ? <dl id={id + "-limits"} className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {parameter.default ? <div className="flex gap-2">
            <dt className="text-muted-foreground">Schema default</dt>
            <dd className="break-all font-medium">{formattedValue(parameter, parameter.default)}</dd>
          </div> : null}
          {limits ? <div className="flex gap-2">
            <dt className="text-muted-foreground">Editor range</dt>
            <dd className="font-medium">{limits}</dd>
          </div> : null}
        </dl> : null}
      </div>
    </article>
  );
}

function formatLimit(value: number, decimals: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: Math.min(decimals, 15) });
}
