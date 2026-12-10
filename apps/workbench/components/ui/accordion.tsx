import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function Accordion({ title, detail, open, children, className }: {
  title: ReactNode;
  detail?: ReactNode;
  open?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return <details open={open} className={cn("studio-accordion min-w-0", className)}>
    <summary className="flex min-h-11 items-center gap-2 rounded-md px-3 py-2 text-sm font-medium hover:bg-muted">
      <ChevronRight className="studio-accordion-chevron size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
      {detail ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{detail}</span> : null}
    </summary>
    {children}
  </details>;
}
