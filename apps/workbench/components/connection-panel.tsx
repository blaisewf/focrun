"use client";

import { Bluetooth, Cable, Globe, Radar, RefreshCw, Unplug, Wifi, Zap } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { ControlHelp } from "@/components/control-help";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { discoverLanControllers, nativeSerialPorts, type HostPlatform, type Route } from "@/lib/device-link";
import type { LanController } from "@/lib/workspace";

export function ConnectionPanel({ host, connected, busy, onConnect, onDisconnect, onAutoconnect }: {
  host: HostPlatform;
  connected: string;
  busy: boolean;
  onConnect: (route: Route, readSettings: boolean) => Promise<void>;
  onDisconnect: () => Promise<void>;
  onAutoconnect?: (ports: string[], baudRate: number) => Promise<void>;
}) {
  const web = host === "web";
  const mobile = host === "android" || host === "ios";
  const browserSerial = web && typeof isSecureContext !== "undefined" && isSecureContext && typeof navigator !== "undefined" && typeof navigator.serial?.requestPort === "function";
  const browserBle = web && typeof isSecureContext !== "undefined" && isSecureContext && typeof navigator !== "undefined" && typeof navigator.bluetooth?.requestDevice === "function";

  const defaultMode: Route["type"] = host === "desktop" ? "native_serial"
    : mobile ? "tcp"
    : browserSerial ? "web_serial"
    : browserBle ? "web_ble"
    : "web_socket";

  const [mode, setMode] = useState<Route["type"]>(defaultMode);
  const [address, setAddress] = useState(mobile ? "192.168.4.1:65102" : "127.0.0.1:65102");
  const [hubServer, setHubServer] = useState("hub.vesc-project.com:65101");
  const [hubVescId, setHubVescId] = useState("");
  const [hubPassword, setHubPassword] = useState("");
  const [lanControllers, setLanControllers] = useState<LanController[]>([]);
  const [discoveringLan, setDiscoveringLan] = useState(false);
  const [wsUrl, setWsUrl] = useState(typeof location !== "undefined" && location.protocol === "https:" ? "wss://192.168.4.1:65103" : "ws://192.168.4.1:65103");
  const [path, setPath] = useState("");
  const [ports, setPorts] = useState<[string, string | null][]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [baud, setBaud] = useState("115200");
  const [can, setCan] = useState("");

  const refreshPorts = useCallback(async () => {
    if (host !== "desktop") return;
    setRefreshing(true);
    try {
      const items = await nativeSerialPorts();
      setPorts(items);
      setPath(previous => previous || items[0]?.[0] || "");
    } catch {
      setPorts([]);
    } finally {
      setRefreshing(false);
    }
  }, [host]);

  useEffect(() => {
    if (host === "desktop") {
      setMode("native_serial");
      void refreshPorts();
    } else if (mobile) {
      setMode("tcp");
    } else if (browserSerial) {
      setMode("web_serial");
    } else if (browserBle) {
      setMode("web_ble");
    } else {
      setMode("web_socket");
    }
  }, [host, mobile, browserSerial, browserBle, refreshPorts]);

  const choices = [
    { type: "native_serial", label: "USB / Serial", icon: Cable, enabled: host === "desktop" },
    { type: "web_serial", label: "Web Serial", icon: Cable, enabled: browserSerial },
    { type: "web_ble", label: "Bluetooth BLE", icon: Bluetooth, enabled: browserBle },
    { type: "web_socket", label: "WebSocket Bridge", icon: Wifi, enabled: web },
    { type: "tcp", label: "TCP Network", icon: Wifi, enabled: !web },
    { type: "udp", label: "UDP Network", icon: Wifi, enabled: !web },
    { type: "tcp_hub", label: "VESC TCP Hub", icon: Globe, enabled: !web },
  ] as const;
  const availableChoices = choices.filter(c => c.enabled);
  const hasBaud = mode === "native_serial" || mode === "web_serial";

  async function scanLan() {
    if (web) return;
    setDiscoveringLan(true);
    try {
      const found = await discoverLanControllers(65102);
      setLanControllers(found);
      if (found[0]) setAddress(found[0].address);
    } catch {
      setLanControllers([]);
    } finally {
      setDiscoveringLan(false);
    }
  }

  function submit(readSettings: boolean) {
    if (!availableChoices.some(choice => choice.type === mode)) return;
    const canId = can === "" ? null : Number(can);
    const baudRate = Number(baud);
    switch (mode) {
      case "tcp":
      case "udp": return onConnect({ type: mode, address: address.trim(), canId }, readSettings);
      case "tcp_hub": return onConnect({ type: "tcp_hub", server: hubServer.trim(), vescId: hubVescId.trim(), password: hubPassword, canId }, readSettings);
      case "native_serial": return onConnect({ type: mode, path: path.trim(), baudRate, canId }, readSettings);
      case "web_serial": return onConnect({ type: mode, baudRate, canId }, readSettings);
      case "web_ble": return onConnect({ type: mode, canId }, readSettings);
      case "web_socket": return onConnect({ type: mode, url: wsUrl.trim(), canId }, readSettings);
    }
  }

  return (
    <form className="space-y-4 p-4 sm:p-5" aria-label="Connection settings"
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        void submit(!(submitter instanceof HTMLButtonElement) || submitter.value !== "tools");
      }}>
      {connected ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm">
          <span className="font-medium">Connected to {connected}</span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void onDisconnect()}>
            <Unplug aria-hidden="true" />Disconnect
          </Button>
        </div>
      ) : null}

      {availableChoices.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Connection transport">
          {availableChoices.map(({ type, label, icon: Icon }) => (
            <Button key={type} type="button" size="sm" variant={mode === type ? "default" : "outline"}
              aria-pressed={mode === type} disabled={busy} onClick={() => setMode(type)}>
              <Icon aria-hidden="true" />{label}
            </Button>
          ))}
        </div>
      ) : (
        <p className="rounded-lg border border-border bg-muted/40 p-3.5 text-sm text-muted-foreground">
          This browser does not expose Web Serial or Web Bluetooth. Use the desktop or mobile Controller Studio app, or a Chromium-based browser over HTTPS/localhost, to connect to physical hardware. Offline configuration, log analysis, firmware inspection, and package tools remain available.
        </p>
      )}

      {web && !browserSerial && !browserBle ? (
        <p className="rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
          This browser does not expose Web Serial or Web Bluetooth. Connect via a <strong className="text-foreground">WebSocket Bridge</strong> below, use <strong className="text-foreground">Chrome on Android</strong> or <strong className="text-foreground">Bluefy on iPhone</strong> for direct Bluetooth LE, or use all offline configuration, log, firmware, and package tools right here.
        </p>
      ) : null}

      {availableChoices.length > 0 ? (
        <div className="space-y-4 border-t border-border pt-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {mode === "web_socket" ? (
              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="connection-ws-url" className="text-sm font-medium">WebSocket bridge URL</label>
                <Input id="connection-ws-url" value={wsUrl} placeholder="ws://192.168.4.1:65103" aria-describedby="connection-ws-help"
                  required autoCapitalize="off" disabled={busy} onChange={(event) => setWsUrl(event.currentTarget.value)} />
                <ControlHelp id="connection-ws-help">
                  Connects to a binary VESC WebSocket bridge (works on iPhone Safari, Android browsers, and desktop browsers).
                </ControlHelp>
              </div>
            ) : null}
            {mode === "native_serial" ? (
              <div className="space-y-1.5 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="connection-serial-port" className="text-sm font-medium">Serial port</label>
                  <div className="flex items-center gap-2">
                    <Button type="button" size="sm" variant="ghost" disabled={busy || refreshing} onClick={() => void refreshPorts()}>
                      <RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />Refresh
                    </Button>
                    {onAutoconnect && ports.length > 0 ? (
                      <Button type="button" size="sm" variant="outline" disabled={busy}
                        onClick={() => void onAutoconnect(ports.map(([name]) => name), Number(baud) || 115200)}>
                        <Zap aria-hidden="true" />Autoconnect
                      </Button>
                    ) : null}
                  </div>
                </div>
                <Input id="connection-serial-port" value={path} placeholder={ports.length ? "Select or enter a serial port" : "No USB serial ports detected"}
                  aria-describedby="connection-serial-help" required list="serial-ports" disabled={busy}
                  onChange={(event) => setPath(event.currentTarget.value)} />
                <datalist id="serial-ports">
                  {ports.map(([name, label]) => <option key={name} value={name} label={label ?? undefined} />)}
                </datalist>
                <ControlHelp id="connection-serial-help">
                  {ports.length ? `${ports.length} port${ports.length === 1 ? "" : "s"} detected. Use Autoconnect to scan for a responding VESC.`
                    : "Plug in your VESC via USB and click Refresh, or enter a port path manually."}
                </ControlHelp>
              </div>
            ) : null}

            {mode === "tcp" || mode === "udp" ? (
              <div className="space-y-1.5 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="connection-address" className="text-sm font-medium">IP address and port</label>
                  <Button type="button" size="sm" variant="ghost" disabled={busy || discoveringLan} onClick={() => void scanLan()}>
                    <Radar aria-hidden="true" className={discoveringLan ? "animate-spin" : undefined} />
                    {discoveringLan ? "Scanning LAN…" : "Discover on LAN"}
                  </Button>
                </div>
                <Input id="connection-address" value={address} placeholder="192.168.4.1:65102" aria-describedby="connection-address-help"
                  required autoCapitalize="off" disabled={busy} onChange={(event) => setAddress(event.currentTarget.value)} />
                {lanControllers.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {lanControllers.map(ctrl => (
                      <Button key={ctrl.address} type="button" size="sm" variant="outline"
                        onClick={() => setAddress(ctrl.address)}>
                        {ctrl.hardware_name} ({ctrl.firmware}) · {ctrl.address}
                      </Button>
                    ))}
                  </div>
                ) : null}
                <ControlHelp id="connection-address-help">
                  {host === "ios" ? "Enter the VESC Express or bridge IP and port. Allow Local Network access if iOS prompts."
                    : "Enter the IP address and port of your VESC Express or TCP/UDP bridge (default port 65102), or click Discover on LAN."}
                </ControlHelp>
              </div>
            ) : null}

            {mode === "tcp_hub" ? (
              <>
                <div className="space-y-1.5 sm:col-span-2">
                  <label htmlFor="connection-hub-server" className="text-sm font-medium">VESC TCP Hub server</label>
                  <Input id="connection-hub-server" value={hubServer} placeholder="hub.vesc-project.com:65101" required autoCapitalize="off" disabled={busy}
                    onChange={(event) => setHubServer(event.currentTarget.value)} />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="connection-hub-id" className="text-sm font-medium">VESC Hub ID</label>
                  <Input id="connection-hub-id" value={hubVescId} placeholder="my-vesc-id" required autoCapitalize="off" disabled={busy}
                    onChange={(event) => setHubVescId(event.currentTarget.value)} />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="connection-hub-pass" className="text-sm font-medium">Hub password</label>
                  <Input id="connection-hub-pass" type="password" value={hubPassword} placeholder="Optional password" disabled={busy}
                    onChange={(event) => setHubPassword(event.currentTarget.value)} />
                </div>
              </>
            ) : null}

            {hasBaud ? (
              <div className="space-y-1.5">
                <label htmlFor="connection-baud" className="text-sm font-medium">Baud rate</label>
                <Input id="connection-baud" type="number" aria-describedby="connection-baud-help" value={baud} required min={1} max={4_000_000} disabled={busy}
                  onChange={(event) => setBaud(event.currentTarget.value)} />
                <ControlHelp id="connection-baud-help">Default is 115200 bps for VESC USB/UART.</ControlHelp>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor="connection-can" className="text-sm font-medium">CAN target node (optional)</label>
              <Input id="connection-can" type="number" aria-describedby="connection-can-help" value={can} min={0} max={254} placeholder="Direct controller" disabled={busy}
                onChange={(event) => setCan(event.currentTarget.value)} />
              <ControlHelp id="connection-can-help">Leave empty for the directly attached controller, or enter 0–254 to forward over CAN.</ControlHelp>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <Button type="submit" disabled={busy}>
              {mode === "web_serial" || mode === "web_ble" ? "Choose device and connect" : "Connect & read config"}
            </Button>
            <Button type="submit" value="tools" variant="outline" disabled={busy}>
              Connect for tools only
            </Button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
