"use client";

import {
  Activity, Cable, Calculator, ChevronRight, ClipboardPlus, FileChartColumn, FileCode2, Gauge,
  HardDrive, HeartPulse, Menu, Microchip, Network, Package, SlidersHorizontal, X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useStudioMessages } from "@/lib/studio-language";

const navigation = [
  {
    label: "workspaceGroup",
    items: [
      { id: "dashboard", icon: Gauge },
      { id: "configuration", icon: SlidersHorizontal },
    ],
  },
  {
    label: "monitorGroup",
    items: [
      { id: "telemetry", icon: Activity },
      { id: "diagnostics", icon: HeartPulse },
      { id: "logs", icon: FileChartColumn },
    ],
  },
  {
    label: "tools",
    items: [
      { id: "setup", icon: Calculator },
      { id: "can", icon: Network },
      { id: "firmware", icon: Microchip },
      { id: "device-files", icon: HardDrive },
      { id: "lisp", icon: FileCode2 },
      { id: "packages", icon: Package },
    ],
  },
] as const;

export type StudioView = (typeof navigation)[number]["items"][number]["id"];

type NavigationProps = {
  view: StudioView;
  ready: boolean;
  onNavigate: (view: StudioView) => void;
};

function Brand() {
  return <img src="/app-icon.svg" alt="Controller Studio" width={52} height={52} className="studio-brand" />;
}

function StudioNavigation({ view, ready, onNavigate }: NavigationProps) {
  const hintId = useId();
  const messages = useStudioMessages();
  return <nav aria-label={messages.navigation.workspace} className="studio-sidebar-nav">
    {navigation.map(({ label, items }) => <section key={label} aria-label={messages.navigation[label]}>
      <h2 className="studio-kicker px-2.5">{messages.navigation[label]}</h2>
      <ul className="mt-1">
        {items.map(({ id, icon: Icon }) => (
          <li key={id}>
            <button type="button" className="studio-nav-item w-full rounded-lg"
              aria-current={view === id ? "page" : undefined} aria-label={messages.views[id].title} aria-describedby={hintId + id}
              disabled={id !== "configuration" && !ready} onClick={() => onNavigate(id)}>
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 wrap-anywhere">{messages.views[id].title}</span>
              <span id={hintId + id} className="sr-only">{messages.views[id].description}</span>
              {view === id ? <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" /> : null}
            </button>
          </li>
        ))}
      </ul>
    </section>)}
  </nav>;
}

function SetupButton({ ready, open, onClick }: { ready: boolean; open: boolean; onClick: () => void }) {
  const { views } = useStudioMessages();
  const hint = useId();
  return <div className="studio-sidebar-setup">
    <Button type="button" variant="outline" className="min-h-10 w-full justify-start" disabled={!ready}
      aria-haspopup="dialog" aria-expanded={open} aria-describedby={hint} onClick={onClick}>
      <ClipboardPlus aria-hidden="true" />{views["device-setup"].title}
    </Button>
    <p id={hint} className="mt-1.5 px-0.5 text-xs leading-relaxed text-muted-foreground">{views["device-setup"].description}</p>
  </div>;
}

function Connection({ connected, simulated, ready, open, onConnect }: {
  connected: string; simulated: boolean; ready: boolean; open: boolean; onConnect: () => void;
}) {
  const { connection: copy } = useStudioMessages();
  const hint = useId();
  const current = connected ? (simulated ? copy.simulator : connected) : copy.demo;
  return <div className="studio-connection">
    <span className="studio-connection-status" data-connected={Boolean(connected)}>
      <span className="min-w-0 break-words">{current}</span>
    </span>
    <div className="space-y-1">
      <Button type="button" size="sm" className="h-10 w-full rounded-lg" disabled={!ready}
        aria-expanded={open} aria-haspopup="dialog" aria-describedby={hint} onClick={onConnect}>
        <Cable aria-hidden="true" />{copy.connect}
      </Button>
      <p id={hint} className="text-center text-[10px] leading-none text-muted-foreground">{copy.connectHelp}</p>
    </div>
  </div>;
}

export function StudioShell({
  children, view, ready, connected, simulated, connectionOpen, setupOpen, onNavigate, onConnect, onSetup,
}: NavigationProps & {
  children: ReactNode;
  connected: string;
  simulated: boolean;
  connectionOpen: boolean;
  setupOpen: boolean;
  onConnect: () => void;
  onSetup: () => void;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  const main = useRef<HTMLElement>(null);
  const previousView = useRef(view);
  const messages = useStudioMessages();
  const title = messages.views[view].title;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const titleId = useId();
  const drawerId = useId();
  const connection = { connected, simulated, ready, open: connectionOpen, onConnect };

  useEffect(() => {
    const desktop = matchMedia("(min-width: 860px)");
    const closeOnDesktop = () => { if (desktop.matches) drawer.current?.close(); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  useLayoutEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    window.scrollTo({ top: 0 });
    main.current?.focus({ preventScroll: true });
  }, [view]);

  function navigate(next: StudioView) {
    drawer.current?.close();
    onNavigate(next);
  }

  return <div className="studio-shell">
    <a className="sr-only z-50 rounded-lg bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2" href="#studio-main">
      {messages.navigation.skip}
    </a>
    <aside aria-label={messages.navigation.sidebar} className="studio-sidebar">
      <header className="studio-sidebar-brand"><Brand /></header>
      <SetupButton ready={ready} open={setupOpen} onClick={onSetup} />
      <StudioNavigation view={view} ready={ready} onNavigate={navigate} />
      <footer className="studio-sidebar-footer">
        <Connection {...connection} />
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {messages.navigation.license} · <a href="/LICENSE.txt" className="underline underline-offset-2">GPL-3.0-or-later</a>
        </p>
      </footer>
    </aside>
    <div className="studio-mobile-header">
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="icon" className="size-11" aria-label={messages.navigation.openNavigation}
          aria-haspopup="dialog" aria-controls={drawerId} aria-expanded={drawerOpen}
          onClick={() => { drawer.current?.showModal(); setDrawerOpen(true); }}>
          <Menu aria-hidden="true" />
        </Button>
        <Brand />
      </div>
      <Connection {...connection} />
    </div>
    <dialog ref={drawer} id={drawerId} aria-labelledby={titleId} className="studio-dialog studio-nav-drawer"
      onClose={() => setDrawerOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
      <div className="studio-dialog-frame">
        <header className="flex items-center justify-between gap-2 border-b border-border p-3">
          <h2 id={titleId} className="font-semibold">{messages.navigation.launcherTitle}</h2>
          <Button type="button" variant="ghost" size="icon" aria-label={messages.navigation.close} onClick={() => drawer.current?.close()}>
            <X aria-hidden="true" />
          </Button>
        </header>
        <div className="studio-dialog-content">
          <SetupButton ready={ready} open={setupOpen} onClick={() => { drawer.current?.close(); onSetup(); }} />
          <StudioNavigation view={view} ready={ready} onNavigate={navigate} />
        </div>
      </div>
    </dialog>
    <main ref={main} id="studio-main" tabIndex={-1} aria-label={title} className="studio-main rounded-lg focus:outline-none">
      {children}
    </main>
  </div>;
}
