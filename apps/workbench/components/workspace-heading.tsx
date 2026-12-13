import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function WorkspaceHeading({ id, title, description, children, actionsClassName }: {
  id?: string;
  title: string;
  description: string;
  children?: ReactNode;
  actionsClassName?: string;
}) {
  return <header className="studio-workspace-heading">
    <div className="min-w-0 flex-1 basis-56 space-y-1">
      <h1 id={id} className="studio-page-heading">{title}</h1>
      <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{description}</p>
    </div>
    {children ? <div className={cn("ml-auto flex min-w-0 flex-wrap items-center gap-2", actionsClassName)}>{children}</div> : null}
  </header>;
}
