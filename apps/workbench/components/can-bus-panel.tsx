"use client";

import { Network } from "lucide-react";
import { useState } from "react";

import { DescribedButton } from "@/components/control-help";
import { WorkspaceHeading } from "@/components/workspace-heading";

export function CanBusPanel({ source, activeNode, busy, onScan, onSelect }: {
  source: string;
  activeNode: number | null;
  busy: boolean;
  onScan: () => Promise<number[]>;
  onSelect: (node: number | null) => Promise<void>;
}) {
  const [nodes, setNodes] = useState<number[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");

  async function scan() {
    setScanning(true);
    setError("");
    setNodes(null);
    try {
      setNodes(await onScan());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setScanning(false);
    }
  }

  return <section aria-labelledby="can-bus-title" className="space-y-4">
    <WorkspaceHeading id="can-bus-title" title="CAN bus" description="Discover controllers on the CAN bus and select which controller Studio reads.">
      <DescribedButton description="Ask the directly connected controller to ping its bus for other nodes." disabled={busy || scanning}
        onClick={() => void scan()}><Network aria-hidden="true" />Scan CAN bus</DescribedButton>
    </WorkspaceHeading>
    <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <dt className="text-muted-foreground">Data source</dt><dd className="font-medium">{source}</dd>
      <dt className="text-muted-foreground">Active target</dt><dd className="font-medium">{activeNode === null ? "Direct controller" : "CAN node " + activeNode}</dd>
    </dl>
    {scanning ? <p role="status" className="text-sm text-muted-foreground">Waiting for the CAN scan to finish…</p> : null}
    {error ? <p role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</p> : null}
    {nodes?.length ? <ul className="rounded-lg border border-border bg-card">
      {nodes.map(node => <li key={node} className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-4 last:border-b-0">
        <p className="font-medium">CAN node {node}</p>
        <DescribedButton variant="outline" size="sm" description="Read this node’s identity and compatible configuration over CAN."
          aria-label={"Read CAN node " + node} disabled={busy || scanning} onClick={() => void onSelect(node)}>
          Read node
        </DescribedButton>
      </li>)}
    </ul> : nodes ? <p className="text-sm text-muted-foreground">No CAN nodes responded.</p> : null}
    {activeNode !== null ? <DescribedButton variant="outline" description="Return to the directly connected controller on the same link."
      disabled={busy || scanning} onClick={() => void onSelect(null)}>Read direct controller</DescribedButton> : null}
  </section>;
}
