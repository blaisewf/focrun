"use client";

import { ChevronDown, FolderCog } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

export function DraftToolsPopover({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  function close() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }

  return <div ref={root} className="relative min-w-0" onKeyDown={(event) => {
    if (open && event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  }}>
    <Button ref={button} type="button" variant="outline" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-describedby={id + "-help"} onClick={() => setOpen(!open)}>
      <FolderCog aria-hidden="true" />Draft tools<ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
    </Button>
    <p id={id + "-help"} className="mt-1 text-xs text-muted-foreground">Profiles, backups and files</p>
    {open ? <section id={id} aria-label="Draft tools" className="studio-popover">
      {children(close)}
    </section> : null}
  </div>;
}
