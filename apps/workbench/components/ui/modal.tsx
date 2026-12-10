"use client";

import { X } from "lucide-react";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

export function Modal({ title, description, closeLabel, onClose, busy, compact, children }: {
  title: string;
  description: string;
  closeLabel?: string;
  onClose: () => void;
  busy?: boolean;
  compact?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => { if (element.open) element.close(); };
  }, []);

  return <dialog ref={dialog} className={compact ? "studio-dialog studio-dialog-compact" : "studio-dialog"}
    aria-labelledby={id} aria-describedby={id + "-help"}
    onCancel={(event) => {
      event.preventDefault();
      if (!busy) onClose();
    }}>
    <div className="studio-dialog-frame">
      <header className="flex items-start justify-between gap-3 border-b border-border p-4 sm:px-5">
        <div className="min-w-0">
          <h2 ref={heading} id={id} className="text-lg font-semibold tracking-tight focus:outline-none" tabIndex={-1}>{title}</h2>
          <p id={id + "-help"} className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>
        </div>
        <Button type="button" variant="ghost" size="icon" aria-label={closeLabel ?? "Close dialog"} disabled={busy}
          onClick={onClose}><X aria-hidden="true" /></Button>
      </header>
      <div className="studio-dialog-content">{children}</div>
    </div>
  </dialog>;
}
