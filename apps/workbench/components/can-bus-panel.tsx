"use client";

import { ArrowDownToLine, FileUp, Network, Send, Trash2 } from "lucide-react";
import { useRef, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { WorkspaceHeading } from "@/components/workspace-heading";
import type { DbcDatabase, DecodedCanFrame, VescCanStatus, WorkspaceWorker } from "@/lib/workspace";

function summarizeVescStatus(status: VescCanStatus | null) {
  if (!status) return "Non-status frame";
  switch (status.kind) {
    case "status1": return `Node ${status.node} · Status 1: ${status.erpm} eRPM · ${status.current_a.toFixed(1)} A · ${(status.duty_ratio * 100).toFixed(1)}% duty`;
    case "status2": return `Node ${status.node} · Status 2: ${status.amp_hours.toFixed(3)} Ah · ${status.amp_hours_charged.toFixed(3)} Ah chg`;
    case "status3": return `Node ${status.node} · Status 3: ${status.watt_hours.toFixed(2)} Wh · ${status.watt_hours_charged.toFixed(2)} Wh chg`;
    case "status4": return `Node ${status.node} · Status 4: FET ${status.fet_temperature_c.toFixed(1)} °C · Motor ${status.motor_temperature_c.toFixed(1)} °C · In ${status.input_current_a.toFixed(1)} A`;
    case "status5": return `Node ${status.node} · Status 5: Tacho ${status.tachometer} · ${status.input_voltage_v.toFixed(1)} V`;
    case "status6": return `Node ${status.node} · Status 6: ADC1 ${status.adc_1_v.toFixed(3)} V · PPM ${status.ppm.toFixed(3)}`;
  }
}

type CanTab = "nodes" | "analyzer" | "monitor";

export type LiveCanEntry = {
  seq: number;
  time: string;
  id: number;
  extended: boolean;
  data: number[];
  status: VescCanStatus | null;
};

export function CanBusPanel({ worker, connected, source, activeNode, busy, onScan, onSelect, onForwardFrame, liveFrames = [], onClearLiveFrames }: {
  worker: WorkspaceWorker | null;
  connected: boolean;
  source: string;
  activeNode: number | null;
  busy: boolean;
  onScan: () => Promise<number[]>;
  onSelect: (node: number | null) => Promise<void>;
  onForwardFrame?: (id: number, extended: boolean, data: number[]) => Promise<void>;
  liveFrames?: LiveCanEntry[];
  onClearLiveFrames?: () => void;
}) {
  const dbcPicker = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<CanTab>("nodes");
  const [nodes, setNodes] = useState<number[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [dbcText, setDbcText] = useState("");
  const [dbcName, setDbcName] = useState("");
  const [dbc, setDbc] = useState<DbcDatabase | null>(null);
  const [frameId, setFrameId] = useState("0x0907");
  const [frameExtended, setFrameExtended] = useState(true);
  const [frameHex, setFrameHex] = useState("00 00 0B B8 00 FA 01 F4");
  const [decoded, setDecoded] = useState<DecodedCanFrame | null>(null);

  async function scan() {
    if (!connected) return;
    setScanning(true);
    setError("");
    setNotice("");
    setNodes(null);
    try {
      const found = await onScan();
      setNodes(found);
      setNotice(found.length ? `Found ${found.length} CAN ${found.length === 1 ? "node" : "nodes"}.` : "Scan finished: no remote CAN nodes responded.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setScanning(false);
    }
  }

  async function loadDbc(file: File) {
    if (!worker) return;
    setError("");
    try {
      const text = await file.text();
      const parsed = await worker.call("parseDbc", { input: text });
      setDbcText(text);
      setDbcName(file.name);
      setDbc(parsed);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function parseFrameInputs(): { id: number; data: number[] } {
    const cleanedId = frameId.trim();
    const id = /^0x/i.test(cleanedId) ? Number.parseInt(cleanedId.slice(2), 16) : Number.parseInt(cleanedId, 10);
    if (!Number.isInteger(id) || id < 0 || (!frameExtended && id > 0x7ff) || (frameExtended && id > 0x1fff_ffff)) {
      throw new Error("Enter a valid CAN ID (11-bit 0..0x7FF or 29-bit 0..0x1FFFFFFF).");
    }
    const hex = frameHex.replace(/\s+/g, "");
    if (hex.length % 2 !== 0 || hex.length > 16 || !/^[0-9a-fA-F]*$/.test(hex)) {
      throw new Error("Enter 0 to 8 hex-encoded payload bytes.");
    }
    const data: number[] = [];
    for (let i = 0; i < hex.length; i += 2) data.push(Number.parseInt(hex.slice(i, i + 2), 16));
    return { id, data };
  }

  async function decodeManualFrame() {
    if (!worker) return;
    setError("");
    setDecoded(null);
    try {
      const { id, data } = parseFrameInputs();
      setDecoded(await worker.call("decodeCanFrame", { id, extended: frameExtended, data, dbcText: dbcText || undefined }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function transmitFrame() {
    if (!connected || !onForwardFrame) return;
    setSending(true);
    setError("");
    setNotice("");
    try {
      const { id, data } = parseFrameInputs();
      await onForwardFrame(id, frameExtended, data);
      setNotice(`Transmitted CAN frame 0x${id.toString(16).toUpperCase()} (${data.length} bytes) onto bus.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSending(false);
    }
  }

  return <section aria-labelledby="can-bus-title" className="space-y-4">
    <WorkspaceHeading id="can-bus-title" title="CAN bus" description="Discover controllers on the CAN bus, switch active targets, decode frames with DBC files, and transmit raw CAN frames.">
      <DescribedButton description="Ask the directly connected controller to ping its bus for other nodes." disabled={!connected || busy || scanning}
        onClick={() => { setTab("nodes"); void scan(); }}><Network aria-hidden="true" />Scan CAN bus</DescribedButton>
    </WorkspaceHeading>

    <div className="studio-status-bar">
      <span className="studio-status-item">Connection <strong>{source}</strong></span>
      <span className="studio-status-item">Active target <strong>{activeNode === null ? "Direct controller" : "CAN node " + activeNode}</strong></span>
    </div>

    <div role="tablist" aria-label="CAN tools" className="studio-tabs">
      <button type="button" role="tab" aria-selected={tab === "nodes"} className="studio-tab" data-active={tab === "nodes"} onClick={() => setTab("nodes")}>
        Node discovery
      </button>
      <button type="button" role="tab" aria-selected={tab === "analyzer"} className="studio-tab" data-active={tab === "analyzer"} onClick={() => setTab("analyzer")}>
        CAN analyzer &amp; DBC
      </button>
      <button type="button" role="tab" aria-selected={tab === "monitor"} className="studio-tab" data-active={tab === "monitor"} onClick={() => setTab("monitor")}>
        Live monitor ({liveFrames.length})
      </button>
    </div>

    {scanning ? <p role="status" className="text-sm text-muted-foreground">Scanning CAN bus…</p> : null}
    {notice ? <p role="status" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{notice}</p> : null}
    {error ? <p role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</p> : null}

    {tab === "nodes" ? (
      <div className="space-y-3">
        {nodes?.length ? <ul className="rounded-lg border border-border bg-card">
          {nodes.map(node => <li key={node} className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4 last:border-b-0">
            <div>
              <p className="font-medium">CAN node {node}</p>
              <p className="text-xs text-muted-foreground">{activeNode === node ? "Currently selected target" : "Available via CAN forwarding"}</p>
            </div>
            <DescribedButton variant="outline" size="sm" description="Read this node’s identity and compatible configuration over CAN."
              aria-label={"Read CAN node " + node} disabled={!connected || busy || scanning} onClick={() => void onSelect(node)}>
              Read node
            </DescribedButton>
          </li>)}
        </ul> : (
          <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            {connected ? "Click Scan CAN bus to discover other VESC controllers, BMS units, or sensors attached to this controller's CAN bus." : "Connect a controller to scan its CAN bus and switch targets."}
          </div>
        )}
        {activeNode !== null ? <DescribedButton variant="outline" description="Return to the directly connected controller on the same link."
          disabled={!connected || busy || scanning} onClick={() => void onSelect(null)}>Return to direct controller</DescribedButton> : null}
      </div>
    ) : tab === "analyzer" ? (
      <div className="space-y-4 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Frame decoder &amp; transmitter</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Decode VESC status frames or custom DBC signals, and forward raw frames onto the controller&apos;s CAN bus.</p>
          </div>
          <DescribedButton variant="outline" size="sm" disabled={!worker}
            description="Load a standard .dbc file to decode custom CAN messages and signals."
            onClick={() => dbcPicker.current?.click()}><FileUp aria-hidden="true" />Load DBC file</DescribedButton>
        </div>
        <input ref={dbcPicker} type="file" className="hidden" accept=".dbc,text/plain" aria-label="DBC file"
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void loadDbc(file);
          }} />
        {dbc ? <p role="status" className="text-xs text-muted-foreground">Loaded {dbcName} · {dbc.messages.length} message definitions</p> : null}

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label htmlFor="can-frame-id" className="text-xs font-medium">Frame ID</label>
            <Input id="can-frame-id" value={frameId} onChange={event => setFrameId(event.currentTarget.value)} aria-describedby="can-frame-id-help" />
            <ControlHelp id="can-frame-id-help">Decimal or 0x hex CAN identifier.</ControlHelp>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <label htmlFor="can-frame-data" className="text-xs font-medium">Payload bytes (hex)</label>
            <Input id="can-frame-data" value={frameHex} onChange={event => setFrameHex(event.currentTarget.value)} aria-describedby="can-frame-data-help" />
            <ControlHelp id="can-frame-data-help">0 to 8 bytes separated by spaces.</ControlHelp>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={frameExtended} onChange={event => setFrameExtended(event.currentTarget.checked)} />
            Extended 29-bit CAN ID
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <DescribedButton variant="outline" size="sm" disabled={!worker}
              description="Decode the entered CAN frame using VESC status rules and any loaded DBC file."
              onClick={() => void decodeManualFrame()}>Decode frame</DescribedButton>
            {onForwardFrame ? <DescribedButton size="sm" disabled={!connected || sending}
              description="Send this raw frame onto the controller's CAN bus via COMM_CAN_FWD_FRAME."
              onClick={() => void transmitFrame()}><Send aria-hidden="true" />Transmit on bus</DescribedButton> : null}
          </div>
        </div>
        {decoded ? <div className="space-y-2 rounded-lg border border-border bg-background p-3 text-sm">
          <p className="font-medium">{decoded.vesc ? summarizeVescStatus(decoded.vesc) : "No built-in VESC status match."}</p>
          {decoded.dbc ? <div>
            <p className="text-xs font-semibold text-muted-foreground">DBC message: {decoded.dbc.name}</p>
            <dl className="mt-1 grid gap-2 sm:grid-cols-3">
              {decoded.dbc.signals.map(sig => (
                <div key={sig.name} className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
                  <dt className="text-muted-foreground">{sig.name}</dt>
                  <dd className="font-mono font-medium tabular-nums">{sig.value.toLocaleString(undefined, { maximumFractionDigits: 4 })}{sig.unit ? " " + sig.unit : ""}</dd>
                </div>
              ))}
            </dl>
          </div> : null}
        </div> : null}
      </div>
    ) : (
      <div className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Live CAN Bus Monitor</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Captures incoming <code className="text-foreground">COMM_CAN_FWD_FRAME</code> packets on streaming links (Web Serial, BLE, WebSocket) and exports CSV traces.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <DescribedButton variant="outline" size="sm" disabled={!liveFrames.length}
              description="Export captured CAN frames as CSV."
              onClick={() => {
                const header = "time,id_hex,extended,dlc,data_hex,summary\n";
                const rows = liveFrames.map(f => {
                  const hexId = "0x" + f.id.toString(16).toUpperCase();
                  const hexData = f.data.map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
                  const sum = summarizeVescStatus(f.status).replaceAll('"', '""');
                  return `${f.time},${hexId},${f.extended},${f.data.length},"${hexData}","${sum}"`;
                }).join("\n");
                const url = URL.createObjectURL(new Blob([header + rows + "\n"], { type: "text/csv;charset=utf-8" }));
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.download = "can-bus-trace.csv";
                anchor.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}>
              <ArrowDownToLine aria-hidden="true" />Export CSV
            </DescribedButton>
            {onClearLiveFrames ? (
              <DescribedButton variant="outline" size="sm" disabled={!liveFrames.length}
                description="Clear captured CAN frames."
                onClick={onClearLiveFrames}>
                <Trash2 aria-hidden="true" />Clear
              </DescribedButton>
            ) : null}
          </div>
        </div>
        {liveFrames.length ? (
          <div className="max-h-72 overflow-auto rounded-lg border border-border bg-background">
            <table className="w-full text-left font-mono text-xs">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">ID</th>
                  <th className="px-3 py-2">Data</th>
                  <th className="px-3 py-2">Decoded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {liveFrames.map(frame => (
                  <tr key={frame.seq}>
                    <td className="px-3 py-1.5 text-muted-foreground">{frame.time}</td>
                    <td className="px-3 py-1.5 text-foreground">0x{frame.id.toString(16).toUpperCase()}{frame.extended ? " (29b)" : ""}</td>
                    <td className="px-3 py-1.5 text-foreground">{frame.data.map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}</td>
                    <td className="px-3 py-1.5 font-sans text-muted-foreground">{summarizeVescStatus(frame.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-background p-4 text-sm text-muted-foreground">
            No forwarded CAN frames captured yet. Enable CAN forwarding on your controller or transmit a frame in the Analyzer tab.
          </p>
        )}
      </div>
    )}
  </section>;
}
