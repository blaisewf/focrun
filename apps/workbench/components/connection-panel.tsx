"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Bluetooth, Cable, Radio } from "lucide-react";
import { useEffect, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Input } from "@/components/ui/input";
import { nativeSerialPorts, type HostPlatform, type Route } from "@/lib/device-link";

export function ConnectionPanel({ host, busy, onConnect }: {
  host: HostPlatform;
  busy: boolean;
  onConnect: (route: Route, readSettings: boolean) => Promise<void>;
}) {
  const [mode, setMode] = useState<Route["type"]>("simulator");
  const mobile = host === "android" || host === "ios";
  const [address, setAddress] = useState(mobile ? "" : "127.0.0.1:65102");
  const [path, setPath] = useState("");
  const [ports, setPorts] = useState<[string, string | null][] | null>(null);
  const [baud, setBaud] = useState("115200");
  const [can, setCan] = useState("");
  const [forwarded, setForwarded] = useState(false);
  const web = host === "web";
  const browserSerial = web && isSecureContext && typeof navigator.serial?.requestPort === "function";
  const browserBle = web && isSecureContext && typeof navigator.bluetooth?.requestDevice === "function";

  useEffect(() => {
    if (host !== "desktop") return;
    let active = true;
    void nativeSerialPorts().then((items) => {
      if (!active) return;
      setPorts(items);
      setPath((previous) => previous || items[0]?.[0] || "");
    }).catch(() => undefined);
    return () => { active = false; };
  }, [host]);

  const choices = [
    { type: "simulator", label: "Simulator", description: "Use a virtual controller to try reads, draft writes and readback.", icon: Radio, enabled: true },
    { type: "tcp", label: "TCP", description: "Read a controller or bridge over a TCP connection to its numeric network address.", icon: Cable, enabled: !web },
    { type: "udp", label: "UDP", description: "Send read requests as datagrams to a controller or bridge configured for UDP.", icon: Cable, enabled: !web },
    { type: "native_serial", label: "USB / serial", description: "Use an operating-system serial port, including a USB device that exposes a serial port.", icon: Cable, enabled: ports !== null },
    { type: "web_serial", label: "Web Serial", description: "Grant this page access to a serial device through the browser’s device picker.", icon: Cable, enabled: browserSerial },
    { type: "web_ble", label: "Bluetooth", description: "Choose a nearby Bluetooth Low Energy device that exposes VESC’s BLE UART service.", icon: Bluetooth, enabled: browserBle },
  ] as const;
  const hasBaud = mode === "native_serial" || mode === "web_serial";

  function submit(readSettings: boolean) {
    if (!choices.some(choice => choice.type === mode && choice.enabled)) return;
    const canId = can === "" ? null : Number(can);
    const baudRate = Number(baud);
    switch (mode) {
      case "simulator": return onConnect({ type: mode, forwarded }, readSettings);
      case "tcp":
      case "udp": return onConnect({ type: mode, address: address.trim(), canId }, readSettings);
      case "native_serial": return onConnect({ type: mode, path: path.trim(), baudRate, canId }, readSettings);
      case "web_serial": return onConnect({ type: mode, baudRate, canId }, readSettings);
      case "web_ble": return onConnect({ type: mode, canId }, readSettings);
    }
  }

  return (
    <form className="p-4 sm:p-5" aria-label="Connection settings"
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        void submit(!(submitter instanceof HTMLButtonElement) || submitter.value !== "tools");
      }}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {choices.filter(({ enabled }) => enabled).map(({ type, label, description, icon: Icon }) => (
          <DescribedButton key={type} description={description} size="sm" variant={mode === type ? "default" : "outline"}
            aria-pressed={mode === type} disabled={busy} onClick={() => setMode(type)}><Icon aria-hidden="true" />{label}</DescribedButton>
        ))}
      </div>
      {web && !browserSerial && !browserBle ? <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        This browser offers simulator and offline tools. Device connections require Web Serial or Web Bluetooth in a supported browser.
      </p> : null}
      {mobile ? <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Connect by network address to a controller or bridge on the same local network. Mobile Bluetooth and USB support are still in development.
      </p> : null}
      <div className="mt-4 grid gap-4 border-t border-border pt-4">
        {mode === "simulator" ? (
          <div className="space-y-1">
            <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
              <Checkbox aria-describedby="virtual-can-help" checked={forwarded} disabled={busy} onChange={(event) => setForwarded(event.currentTarget.checked)} />
              Forward to virtual CAN node 7
            </label>
            <ControlHelp id="virtual-can-help">Read the virtual controller at CAN ID 7 through the main simulator. Clear this to use the main simulator directly.</ControlHelp>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {mode === "tcp" || mode === "udp" ? (
              <div className="space-y-1">
                <label className="grid gap-1 text-sm font-medium">IP address and port
                  <Input value={address} placeholder="192.168.1.20:65102" aria-describedby="connection-address-help" required autoCapitalize="off" disabled={busy} onChange={(event) => setAddress(event.currentTarget.value)} />
                </label>
                <ControlHelp id="connection-address-help">{host === "ios" ? "Enter the controller or bridge address. Allow Local Network access if iOS prompts, then retry if needed."
                  : mobile ? "Enter the numeric address and listening port of the controller or bridge on your network."
                  : "Enter the numeric address and listening port of the controller or bridge. The default 127.0.0.1 points to this computer."}</ControlHelp>
              </div>
            ) : null}
            {mode === "native_serial" ? (
              <div className="space-y-1">
                <label className="grid gap-1 text-sm font-medium">Serial port
                  <Input value={path} aria-describedby="connection-serial-help" required list="serial-ports" disabled={busy} onChange={(event) => setPath(event.currentTarget.value)} />
                </label>
                <datalist id="serial-ports">
                  {ports?.map(([name, label]) => <option key={name} value={name} label={label ?? undefined} />)}
                </datalist>
                <ControlHelp id="connection-serial-help">Choose the port assigned to your controller or USB-to-serial adapter.</ControlHelp>
              </div>
            ) : null}
            {hasBaud ? (
              <div className="space-y-1">
                <label className="grid gap-1 text-sm font-medium">Baud rate
                  <Input type="number" aria-describedby="connection-baud-help" value={baud} required min={1} max={4_000_000} disabled={busy}
                    onChange={(event) => setBaud(event.currentTarget.value)} />
                </label>
                <ControlHelp id="connection-baud-help">Serial speed in bits per second. Match the controller’s configured speed when using UART.</ControlHelp>
              </div>
            ) : null}
            <div className="space-y-1">
              <label className="grid gap-1 text-sm font-medium">CAN node
                <Input type="number" aria-describedby="connection-can-help" value={can} min={0} max={254} placeholder="Local" disabled={busy} onChange={(event) => setCan(event.currentTarget.value)} />
              </label>
              <ControlHelp id="connection-can-help">Enter an ID from 0 to 254 to forward reads to that controller. Leave it empty to read the directly connected controller.</ControlHelp>
            </div>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <DescribedButton type="submit" disabled={busy}
            description="Read the target’s identity and configuration into the editor as a starting snapshot. This operation only reads from the device.">
            {mode === "web_serial" || mode === "web_ble" ? "Choose device and read" : "Read configuration"}
          </DescribedButton>
          <DescribedButton type="submit" value="tools" variant="outline" disabled={busy}
            description="Read identity and open the device link for tools such as diagnostics and SD files. Keep the current configuration draft in the editor.">
            Connect for tools
          </DescribedButton>
        </div>
      </div>
    </form>
  );
}
