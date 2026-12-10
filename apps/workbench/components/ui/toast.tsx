"use client";

import { Check, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

export function NoticeToast({ message, onDismiss, inDialog = false }: {
  message: string;
  onDismiss: () => void;
  inDialog?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!message || hovered || focused) return;
    const timer = setTimeout(onDismiss, 7500);
    return () => clearTimeout(timer);
  }, [focused, hovered, message, onDismiss]);

  const classes = inDialog ? "studio-toast studio-toast-inline" : "studio-toast";
  return <div className={message ? classes : "sr-only"}
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    {message ? <Check size={18} className="mt-1 shrink-0" aria-hidden="true" /> : null}
    <p role="status" className="min-w-0 flex-1 wrap-anywhere py-0.5 text-sm">{message}</p>
    {message ? <Button type="button" size="icon-sm" variant="ghost" aria-label="Dismiss notification" onClick={onDismiss}><X aria-hidden="true" /></Button> : null}
  </div>;
}
