"use client";

import {
  Activity, Cable, Calculator, ClipboardPlus, FileChartColumn, FileCode2, Gauge,
  HardDrive, HeartPulse, Menu, Microchip, Network, Package, Search, Settings, SlidersHorizontal, Terminal, X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { publicUrl } from "@/lib/public-url";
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
      { id: "terminal", icon: Terminal },
      { id: "can", icon: Network },
      { id: "firmware", icon: Microchip },
      { id: "device-files", icon: HardDrive },
      { id: "lisp", icon: FileCode2 },
      { id: "packages", icon: Package },
    ],
  },
  { label: "appGroup", items: [{ id: "settings", icon: Settings }] },
] as const;

const mobileQuickNav = [
  { id: "dashboard", icon: Gauge, short: "Dashboard" },
  { id: "configuration", icon: SlidersHorizontal, short: "Config" },
  { id: "diagnostics", icon: HeartPulse, short: "Diag" },
] as const;

export type StudioView = (typeof navigation)[number]["items"][number]["id"];

type NavigationProps = {
  view: StudioView;
  onNavigate: (view: StudioView) => void;
};

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="flex min-w-0 items-center gap-2.5">
    <img src={publicUrl("/app-icon.svg")} alt="Focrun" width={34} height={34} className="studio-brand" />
    <div className="min-w-0 leading-tight">
      <span className="block truncate text-[15px] font-semibold tracking-[-0.025em] text-foreground">Focrun</span>
      {!compact ? <span className="block truncate font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Workbench</span> : null}
    </div>
  </div>;
}

function StudioNavigation({ view, draftChangeCount = 0, onNavigate }: NavigationProps & { draftChangeCount?: number }) {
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
              onClick={() => onNavigate(id)}>
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 wrap-anywhere">{messages.views[id].title}</span>
              {id === "configuration" && draftChangeCount > 0 ? (
                <span className="studio-nav-badge" aria-hidden="true">{draftChangeCount}</span>
              ) : null}
              <span id={hintId + id} className="sr-only">{messages.views[id].description}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>)}
  </nav>;
}

function SetupButton({ ready, open, onClick, onQuickSearch }: { ready: boolean; open: boolean; onClick: () => void; onQuickSearch?: () => void }) {
  const { views } = useStudioMessages();
  return <div className="studio-sidebar-setup space-y-2">
    {onQuickSearch ? (
      <button type="button" className="studio-quick-search" disabled={!ready} onClick={onQuickSearch}>
        <span className="inline-flex min-w-0 items-center gap-2">
          <Search className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">Find parameter…</span>
        </span>
        <kbd aria-hidden="true" className="rounded-lg border border-border bg-background/70 px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
      </button>
    ) : null}
    <Button type="button" variant="outline" className="h-9 w-full justify-start bg-transparent hover:bg-muted" disabled={!ready}
      title={views["device-setup"].description}
      aria-haspopup="dialog" aria-expanded={open} onClick={onClick}>
      <ClipboardPlus aria-hidden="true" />{views["device-setup"].title}
    </Button>
  </div>;
}

function Connection({ connected, ready, open, onConnect, onDisconnect, variant = "sidebar" }: {
  connected: string; ready: boolean; open: boolean; onConnect: () => void; onDisconnect: () => void; variant?: "sidebar" | "mobile";
}) {
  const { connection: copy } = useStudioMessages();
  const current = connected || copy.disconnected;
  if (variant === "mobile") {
    return <div className="studio-connection">
      <span className="studio-connection-status" data-connected={Boolean(connected)}>
        <span className="min-w-0 truncate">{current}</span>
      </span>
      <div className="flex items-center gap-1.5">
        <Button type="button" size="sm" variant={connected ? "outline" : "default"} className="h-8.5 rounded-lg" disabled={!ready}
          aria-expanded={open} aria-haspopup="dialog" onClick={onConnect}>
          <Cable aria-hidden="true" />{copy.connect}
        </Button>
        {connected ? <Button type="button" size="icon-sm" variant="outline" disabled={!ready}
          aria-label={copy.disconnect} title={copy.disconnect} onClick={onDisconnect}>
          <X aria-hidden="true" />
        </Button> : null}
      </div>
    </div>;
  }
  return <div className="studio-connection studio-connection-card">
    <span className="studio-connection-status" data-connected={Boolean(connected)}>
      <span className="min-w-0 truncate font-medium text-foreground/90">{current}</span>
    </span>
    <div className="flex items-center gap-1.5">
      <Button type="button" size="sm" variant={connected ? "outline" : "secondary"} className="h-8 flex-1 rounded-lg border border-input/70" disabled={!ready}
        aria-expanded={open} aria-haspopup="dialog" onClick={onConnect}>
        <Cable aria-hidden="true" />{copy.connect}
      </Button>
      {connected ? <Button type="button" size="icon-sm" variant="outline" disabled={!ready}
        aria-label={copy.disconnect} title={copy.disconnect} onClick={onDisconnect}>
        <X aria-hidden="true" />
      </Button> : null}
    </div>
  </div>;
}

export function StudioShell({
  children, hardwareStrip, view, ready, connected, draftChangeCount = 0, connectionOpen, setupOpen, onNavigate, onConnect, onDisconnect, onSetup, onQuickSearch,
}: NavigationProps & {
  children: ReactNode;
  hardwareStrip?: ReactNode;
  ready: boolean;
  connected: string;
  draftChangeCount?: number;
  connectionOpen: boolean;
  setupOpen: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onSetup: () => void;
  onQuickSearch?: () => void;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  const main = useRef<HTMLElement>(null);
  const previousView = useRef(view);
  const messages = useStudioMessages();
  const title = messages.views[view].title;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const titleId = useId();
  const drawerId = useId();
  const connection = { connected, ready, open: connectionOpen, onConnect, onDisconnect };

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
      <SetupButton ready={ready} open={setupOpen} onClick={onSetup} onQuickSearch={onQuickSearch} />
      <StudioNavigation view={view} draftChangeCount={draftChangeCount} onNavigate={navigate} />
      <footer className="studio-sidebar-footer">
        <Connection {...connection} variant="sidebar" />
        <p className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground/80">
          <span className="truncate">VESC® compatible</span>
          <a href={publicUrl("/LICENSE.txt")} className="shrink-0 underline underline-offset-2 hover:text-foreground">GPL-3.0</a>
        </p>
      </footer>
    </aside>
    <dialog ref={drawer} id={drawerId} aria-labelledby={titleId} className="studio-dialog studio-nav-drawer"
      onClose={() => setDrawerOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
      <div className="studio-dialog-frame">
        <header className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Brand compact />
            <h2 id={titleId} className="sr-only">{messages.navigation.launcherTitle}</h2>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label={messages.navigation.close} onClick={() => drawer.current?.close()}>
            <X aria-hidden="true" />
          </Button>
        </header>
        <div className="studio-dialog-content">
          <SetupButton ready={ready} open={setupOpen} onClick={() => { drawer.current?.close(); onSetup(); }}
            onQuickSearch={onQuickSearch ? () => { drawer.current?.close(); onQuickSearch(); } : undefined} />
          <StudioNavigation view={view} draftChangeCount={draftChangeCount} onNavigate={navigate} />
        </div>
        <footer className="studio-sidebar-footer">
          <Connection {...connection} variant="sidebar" />
        </footer>
      </div>
    </dialog>
    <main ref={main} id="studio-main" tabIndex={-1} aria-label={title} className="studio-main rounded-lg focus:outline-none">
      {hardwareStrip}
      {children}
    </main>
    <nav aria-label="Quick navigation" className="studio-mobile-nav">
      {mobileQuickNav.map(({ id, icon: Icon, short }) => (
        <button key={id} type="button" className="studio-mobile-nav-item"
          aria-current={view === id ? "page" : undefined} onClick={() => navigate(id)}>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          <span>{short}</span>
        </button>
      ))}
      <button type="button" className="studio-mobile-nav-item" disabled={!ready}
        aria-label={messages.connection.connect} aria-haspopup="dialog" aria-expanded={connectionOpen}
        data-connected={Boolean(connected)} onClick={onConnect}>
        <span className="relative inline-flex">
          <Cable className="size-4 shrink-0" aria-hidden="true" />
          {connected ? <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-[var(--success)]" aria-hidden="true" /> : null}
        </span>
        <span>{messages.connection.connect}</span>
      </button>
      <button type="button" className="studio-mobile-nav-item"
        aria-label={messages.navigation.openNavigation} aria-haspopup="dialog" aria-controls={drawerId} aria-expanded={drawerOpen}
        aria-current={!mobileQuickNav.some(item => item.id === view) ? "page" : undefined}
        onClick={() => { drawer.current?.showModal(); setDrawerOpen(true); }}>
        <Menu className="size-4 shrink-0" aria-hidden="true" />
        <span>More</span>
      </button>
    </nav>
  </div>;
}
