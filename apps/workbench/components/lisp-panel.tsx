"use client";

import { ArrowDownToLine, FileCode2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { DescribedButton } from "@/components/control-help";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { downloadCode, type DeviceRead } from "@/lib/device-files";
import type { LispPreview, WorkspaceWorker } from "@/lib/workspace";

export function LispPanel({ worker, source, supported, createReader }: {
  worker: WorkspaceWorker | null;
  source: string;
  supported: boolean;
  createReader: () => DeviceRead;
}) {
  const operation = useRef<AbortController | null>(null);
  const [received, setReceived] = useState<number | null>(null);
  const [backup, setBackup] = useState<{ file: Blob; preview: LispPreview | null } | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => () => { operation.current?.abort(); }, []);

  async function readProgram() {
    if (!worker || !supported || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setReceived(0);
    setError("");
    setStatus("");
    setBackup(null);
    try {
      const file = await downloadCode(worker, createReader(), { type: "lisp" }, controller.signal, setReceived);
      const preview = file.size > 0 && file.size <= 256 * 1024
        ? await worker.call("lispPreview", { bytes: new Uint8Array(await file.arrayBuffer()) }) : null;
      controller.signal.throwIfAborted();
      if (file.size === 0) setStatus("This controller has no stored LispBM program.");
      else setBackup({ file, preview });
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      operation.current = null;
      setReceived(null);
    }
  }

  function save() {
    if (!backup) return;
    const url = URL.createObjectURL(backup.file);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "controller-program.lbm";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section aria-labelledby="lisp-title" className="space-y-4">
    <WorkspaceHeading id="lisp-title" title="LispBM" description="Read the stored program from the selected controller and save a local backup.">
      <DescribedButton disabled={!worker || !supported || received !== null} onClick={() => void readProgram()}
        description="Retrieve the program and any embedded imports. This sends a read request without starting the script.">
        <FileCode2 aria-hidden="true" />Read stored program
      </DescribedButton>
    </WorkspaceHeading>
    <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <dt className="text-muted-foreground">Data source</dt><dd className="font-medium">{source}</dd>
    </dl>
    {!supported ? <p role="status" className="text-sm text-muted-foreground">LispBM reads require firmware 6.00 or later.</p> : null}
    {received !== null ? <div className="flex flex-wrap items-start gap-4 rounded-lg border border-border p-4">
      <p className="text-sm">Reading program · {received.toLocaleString()} bytes received</p>
      <DescribedButton variant="outline" size="sm" description="Stop after the current read request. Partial bytes are discarded."
        onClick={() => { operation.current?.abort(); setStatus("Read canceled."); }}>Cancel read</DescribedButton>
    </div> : null}
    {error ? <p role="alert" className="rounded-lg border border-border bg-card p-4 text-sm text-destructive">{error}</p> : null}
    {status ? <p role="status" className="text-sm text-muted-foreground">{status}</p> : null}
    {backup ? <div className="space-y-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-semibold">Program backup</h2>
          <p role="status" className="mt-1 text-sm text-muted-foreground">{backup.file.size.toLocaleString()} bytes read from the controller</p>
        </div>
        <DescribedButton onClick={save} description="Save the original program bytes and all embedded data as a single .lbm file.">
          <ArrowDownToLine aria-hidden="true" />Download backup
        </DescribedButton>
      </div>
      {backup.preview ? <>
        <pre aria-label="LispBM source" className="max-h-96 overflow-auto rounded-lg border border-border p-4 text-sm wrap-anywhere whitespace-pre-wrap [font-family:inherit]">{backup.preview.source}</pre>
        {backup.preview.imports.length ? <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">Embedded imports ({backup.preview.imports.length})</summary>
          <ul className="mt-2 list-inside list-disc space-y-1 text-sm wrap-anywhere text-muted-foreground">
            {backup.preview.imports.map((tag, index) => <li key={index}>{tag}</li>)}
          </ul>
        </details> : null}
      </> : <p className="text-sm text-muted-foreground">A source preview is unavailable for this program. The backup contains all bytes returned by the controller.</p>}
    </div> : null}
  </section>;
}
