import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function WorkspaceHeading({ id, title, description, children, actionsClassName }: {
  id?: string;
  title: string;
  description: string;
  children?: ReactNode;
  actionsClassName?: string;
}) {
  return <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-border pb-5">
    <div className="min-w-0 flex-1 basis-64 space-y-2">
      <h1 id={id} className="studio-page-heading">{title}</h1>
      <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{description}</p>
    </div>
    {children ? <div className={cn("min-w-0 max-w-full sm:max-w-[42%]", actionsClassName)}>{children}</div> : null}
  </header>;
}
