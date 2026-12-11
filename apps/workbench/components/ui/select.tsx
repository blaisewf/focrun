import type { ComponentProps } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export function Select({ className, ...props }: ComponentProps<"select">) {
  return <span className={cn("studio-select", className)}>
    <select data-slot="select" {...props} />
    <ChevronDown aria-hidden="true" className="studio-select-icon size-4" />
  </span>;
}
