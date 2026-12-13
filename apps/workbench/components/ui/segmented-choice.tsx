"use client";

import { useId, type ReactNode } from "react";

export function SegmentedChoice<Value extends string>({ label, value, options, onChange, helpId, hideLegend = false }: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: ReactNode }[];
  onChange: (value: Value) => void;
  helpId?: string;
  hideLegend?: boolean;
}) {
  const name = useId();
  return <fieldset aria-describedby={helpId} className={hideLegend ? "min-w-0" : "min-w-0 space-y-1"}>
    <legend className={hideLegend ? "sr-only" : "text-sm font-medium"}>{label}</legend>
    <div className="studio-segmented">
      {options.map(option => <label key={option.value}>
        <input className="sr-only" type="radio" name={name} value={option.value}
          checked={option.value === value} onChange={() => onChange(option.value)} />
        <span>{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}
