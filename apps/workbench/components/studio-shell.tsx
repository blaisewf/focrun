"use client";

import {
  Activity, Cable, Calculator, ChevronRight, ClipboardList, FileChartColumn, Gauge,
  HardDrive, Menu, Microchip, Network, Package, SlidersHorizontal, Wrench, X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

const navigation = [
  {
    label: "Controller",
    items: [
      { id: "dashboard", title: "Dashboard", description: "See live speed, current and battery", icon: Gauge },
      { id: "device-setup", title: "New Device Setup", description: "Walk through initial motor setup", icon: Wrench },
      { id: "configuration", title: "Configuration", description: "Edit and review settings", icon: SlidersHorizontal },
      { id: "setup", title: "Setup calculators", description: "Calculate battery and drivetrain settings", icon: Calculator },
      { id: "telemetry", title: "Telemetry", description: "Plot live measurements", icon: Activity },
      { id: "diagnostics", title: "Diagnostics", description: "Read device snapshots", icon: Gauge },
      { id: "can", title: "CAN bus", description: "Discover and select controllers", icon: Network },
    ],
  },
  {
    label: "Tools",
    items: [
      { id: "firmware", title: "Firmware", description: "Inspect and simulate updates", icon: Microchip },
      { id: "logs", title: "Logs", description: "Analyze a recording", icon: FileChartColumn },
      { id: "device-files", title: "Device files", description: "Browse the controller’s SD card", icon: HardDrive },
      { id: "packages", title: "Packages", description: "Inspect package files", icon: Package },
    ],
  },
] as const;

export type StudioView = (typeof navigation)[number]["items"][number]["id"];

const quickNavigation = [
  { id: "dashboard", title: "Dashboard", label: "Dashboard", icon: Gauge },
  { id: "configuration", title: "Configuration", label: "Configure", icon: SlidersHorizontal },
  { id: "telemetry", title: "Telemetry", label: "Telemetry", icon: Activity },
] as const;

type SidebarProps = {
  view: StudioView;
  ready: boolean;
  onNavigate: (view: StudioView) => void;
};

function Brand() {
  return <div className="flex items-center gap-3">
    <img src="/app-icon.svg" alt="" width={40} height={40} aria-hidden="true"
      className="size-10 shrink-0 rounded-lg border border-white/10" />
    <div className="min-w-0 text-[15px] leading-5 font-semibold tracking-[-0.035em]">Controller Studio</div>
  </div>;
}

function StudioNavigation({ view, ready, onNavigate }: SidebarProps) {
  const hintId = useId();
  return <>
    <nav aria-label="Studio navigation" className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
      {navigation.map(({ label, items }) => <div key={label} className="space-y-2">
        <h2 className="px-3 text-xs font-medium text-muted-foreground">{label}</h2>
        <ul className="space-y-1">
          {items.map(({ id, title, description, icon: Icon }) => (
            <li key={id}>
              <button type="button" className="studio-nav-item w-full" aria-current={view === id ? "page" : undefined}
                aria-label={title} aria-describedby={hintId + id} disabled={id !== "configuration" && !ready}
                onClick={() => onNavigate(id)}>
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{title}</span>
                  <span id={hintId + id} className="block text-[11px] leading-relaxed text-muted-foreground">{description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>)}
    </nav>
    <div className="border-t border-border px-4 py-3">
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Compatible with VESC® Software<br /><a href="/LICENSE.txt" className="underline underline-offset-2 hover:text-foreground">GPL-3.0-or-later</a>
      </p>
    </div>
  </>;
}

export function StudioShell({
  children, view, ready, connected, simulated, connectionOpen, onNavigate, onConnect,
}: SidebarProps & {
  children: ReactNode;
  connected: string;
  simulated: boolean;
  connectionOpen: boolean;
  onConnect: () => void;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  const main = useRef<HTMLElement>(null);
  const previousView = useRef(view);
  const title = navigation.flatMap(section => [...section.items]).find(item => item.id === view)?.title;
  useEffect(() => {
    const desktop = matchMedia("(min-width: 768px)");
    function closeDrawer() {
      if (desktop.matches) drawer.current?.close();
    }
    desktop.addEventListener("change", closeDrawer);
    return () => desktop.removeEventListener("change", closeDrawer);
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
  const sidebar = { view, ready, onNavigate: navigate };

  return <div className="studio-shell">
    <a className="sr-only z-50 rounded-md bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2" href="#studio-main">
      Skip to workspace
    </a>
    <aside aria-label="Studio sidebar" className="hidden border-r border-border bg-sidebar md:sticky md:top-0 md:flex md:h-dvh md:flex-col">
      <div className="border-b border-border px-4 py-4"><Brand /></div>
      <StudioNavigation {...sidebar} />
    </aside>
    <dialog ref={drawer} aria-label="Studio navigation menu" className="studio-drawer border-r border-border bg-sidebar text-foreground md:hidden"
      onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
      <div className="flex min-h-full flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-border p-4">
          <Brand />
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close navigation" onClick={() => drawer.current?.close()}><X aria-hidden="true" /></Button>
        </div>
        <StudioNavigation {...sidebar} />
      </div>
    </dialog>
    <div className="min-w-0">
      <header className="studio-topbar sticky top-0 z-30 border-b border-border">
        <div className="studio-inset flex min-h-15 items-center justify-between gap-2 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <img src="/app-icon.svg" alt="" width={28} height={28} className="size-7 shrink-0 rounded-md md:hidden" />
            <ClipboardList size={16} aria-hidden="true" className="hidden text-muted-foreground md:block" />
            <span className="hidden text-sm text-muted-foreground md:block">Workspace</span>
            <ChevronRight className="hidden size-3.5 text-muted-foreground md:block" aria-hidden="true" />
            <span className="truncate text-sm font-medium">{title}</span>
          </div>
          <div className="flex min-w-0 max-w-full items-center gap-2 sm:gap-3">
            <span className="inline-flex min-w-0 items-center gap-2 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground">
              <span className={connected ? "size-1.5 shrink-0 rounded-full bg-foreground" : "size-1.5 shrink-0 rounded-full border border-muted-foreground"} aria-hidden="true" />
              <span className="max-w-13 truncate min-[390px]:max-w-28 sm:max-w-36">
                {connected ? (simulated ? "Simulator" : connected) : view === "dashboard" ? "Demo" : "Offline"}
              </span>
            </span>
            <div className="space-y-0.5">
              <Button type="button" size="sm" className="h-11 md:h-9" disabled={!ready} aria-expanded={connectionOpen} aria-haspopup="dialog"
                aria-describedby="studio-connect-help" onClick={onConnect}><Cable aria-hidden="true" />Connect</Button>
              <p id="studio-connect-help" className="text-center text-[10px] leading-none text-muted-foreground">Device or simulator</p>
            </div>
          </div>
        </div>
      </header>
      <main ref={main} id="studio-main" tabIndex={-1} aria-label={title} className="studio-main studio-inset pt-5 focus:outline-none sm:pt-7">
        {children}
      </main>
    </div>
    <nav aria-label="Quick navigation" className="studio-mobile-nav fixed inset-x-0 bottom-0 z-30 border-t border-border text-muted-foreground">
      {quickNavigation.map(({ id, title, label, icon: Icon }) => (
        <button key={id} type="button" aria-label={title} aria-current={view === id ? "page" : undefined}
          disabled={id !== "configuration" && !ready} onClick={() => navigate(id)}
          className="flex min-h-15 min-w-0 flex-col items-center justify-center gap-0.5 rounded px-1 text-[11px] font-medium disabled:opacity-45">
          <span className="studio-mobile-icon rounded-md px-2.5 py-1"><Icon className="size-4" aria-hidden="true" /></span>{label}
        </button>
      ))}
      <button type="button" aria-label="Open navigation" aria-haspopup="dialog"
        data-selected={!quickNavigation.some(({ id }) => view === id)} onClick={() => drawer.current?.showModal()}
        className="flex min-h-15 flex-col items-center justify-center gap-0.5 rounded px-1 text-[11px] font-medium">
        <span className="studio-mobile-icon rounded-md px-2.5 py-1"><Menu className="size-4" aria-hidden="true" /></span>More
      </button>
    </nav>
  </div>;
}
