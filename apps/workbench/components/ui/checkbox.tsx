import type { ComponentProps } from "react";
import { Check } from "lucide-react";

export function Checkbox(props: Omit<ComponentProps<"input">, "type">) {
  return <span className="studio-checkbox">
    <input {...props} type="checkbox" data-slot="checkbox" />
    <Check aria-hidden="true" className="studio-checkbox-icon size-4" strokeWidth={2.5} />
  </span>;
}
