import { useId, type ComponentProps, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function ControlHelp({ id, children }: { id: string; children: ReactNode }) {
  return <p id={id} className="max-w-prose whitespace-pre-line wrap-anywhere text-xs leading-relaxed text-muted-foreground">{children}</p>;
}

export function DescribedButton({ description, inlineHelp = false, type = "button", "aria-describedby": context, ...props }: ComponentProps<typeof Button> & {
  description: string;
  inlineHelp?: boolean;
}) {
  const hint = useId();
  if (!inlineHelp) {
    return <Button {...props} type={type} title={description}
      className={cn("h-9 max-w-full whitespace-nowrap", props.className)}
      aria-describedby={context} />;
  }
  return <div className="min-w-0 space-y-1.5">
    <Button {...props} type={type} className={cn("h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left", props.className)}
      aria-describedby={context ? hint + " " + context : hint} />
    <ControlHelp id={hint}>{description}</ControlHelp>
  </div>;
}
