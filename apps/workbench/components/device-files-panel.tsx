"use client";

import { ArrowDownToLine, ArrowUp, ChartNoAxesCombined, File as FileIcon, Folder, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { DescribedButton } from "@/components/control-help";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { downloadDeviceFile, listDeviceFiles, type DeviceRead } from "@/lib/device-files";
import type { DeviceFileEntry, WorkspaceWorker } from "@/lib/workspace";

const FILE_LIMIT = 64 * 1024 * 1024;
const CSV_LIMIT = 48 * 1024 * 1024;

function filePath(parent: string, name: string) {
  return (parent === "/" ? "" : parent) + "/" + name;
}

export function DeviceFilesPanel({ worker, source, createReader, onAnalyze }: {
  worker: WorkspaceWorker | null;
  source: string;
  createReader: () => DeviceRead;
  onAnalyze: (file: File) => void;
}) {
  const operation = useRef<AbortController | null>(null);
  const [directory, setDirectory] = useState<{ path: string; entries: DeviceFileEntry[] } | null>(null);
  const [task, setTask] = useState<{ name: string; received?: number; size?: number } | null>(null);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const path = directory?.path ?? "/";

  useEffect(() => () => { operation.current?.abort(); }, []);

  async function run(name: string, execute: (worker: WorkspaceWorker, read: DeviceRead, signal: AbortSignal) => Promise<void>) {
    if (!worker || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setTask({ name });
    setError("");
    setResult("");
    try {
      await execute(worker, createReader(), controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setTask(null);
      }
    }
  }

  async function browse(nextPath: string) {
    await run("Reading " + nextPath, async (worker, read, signal) => {
      const entries = await listDeviceFiles(worker, read, nextPath, signal);
      setDirectory({ path: nextPath, entries });
    });
  }

  async function fetchFile(entry: DeviceFileEntry, analyze: boolean) {
    const name = "Reading " + entry.name;
    await run(name, async (worker, read, signal) => {
      const bytes = await downloadDeviceFile(worker, read, filePath(path, entry.name), entry.size, signal,
        received => setTask({ name, received, size: entry.size }));
      if (analyze) {
        onAnalyze(new File([bytes], entry.name, { type: "text/csv" }));
        return;
      }
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = entry.name;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setResult("Downloaded " + entry.name + ".");
    });
  }

  return <section aria-labelledby="device-files-title" className="space-y-4">
    <WorkspaceHeading id="device-files-title" title="Device files" description="Browse a controller’s SD card, download files, or open a CSV in Log analysis.">
      <DescribedButton description="Read the current folder from the selected source." disabled={!worker || Boolean(task)}
        onClick={() => void browse(path)}><RefreshCw aria-hidden="true" />{directory ? "Refresh directory" : "Read SD card"}</DescribedButton>
    </WorkspaceHeading>
    <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <dt className="text-muted-foreground">Data source</dt><dd className="font-medium">{source}</dd>
    </dl>
    {task ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
      <div role="status" className="min-w-0 break-all text-sm">
        {task.name}{task.received !== undefined ? " · " + task.received.toLocaleString() + " of " + task.size?.toLocaleString() + " bytes" : "…"}
      </div>
      <DescribedButton variant="outline" size="sm" description="Stop after the request already sent to the device finishes." onClick={() => {
        operation.current?.abort();
        setResult("Read cancelled. The active request may take a moment to finish.");
      }}>Cancel read</DescribedButton>
    </div> : null}
    {result ? <p role="status" className="text-sm text-muted-foreground">{result}</p> : null}
    {error ? <p role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</p> : null}
    {directory ? <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
        <h2 className="min-w-0 break-all font-mono text-sm">{directory.path}</h2>
        {directory.path !== "/" ? <DescribedButton variant="outline" size="sm" disabled={Boolean(task)}
          description="Go up one level on the device’s SD card."
          onClick={() => void browse(path.slice(0, path.lastIndexOf("/")) || "/")}><ArrowUp aria-hidden="true" />Parent folder</DescribedButton> : null}
      </div>
      {directory.entries.length ? <ul>
        {directory.entries.map(entry => (
          <li key={entry.name} className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-4 last:border-b-0">
            <div className="flex min-w-0 items-start gap-2">
              {entry.directory ? <Folder size={17} className="mt-0.5 shrink-0" aria-hidden="true" /> : <FileIcon size={17} className="mt-0.5 shrink-0" aria-hidden="true" />}
              <div className="min-w-0 break-all text-sm">
                <p className="font-medium">{entry.name}</p>
                <p className="mt-1 text-xs text-muted-foreground">{entry.directory ? "Directory" : entry.size.toLocaleString() + " bytes"}</p>
              </div>
            </div>
            {entry.directory ? <DescribedButton description="List the files in this folder." variant="outline" size="sm" disabled={Boolean(task)}
              aria-label={"Open " + entry.name} onClick={() => void browse(filePath(path, entry.name))}>Open folder</DescribedButton> :
              <div className="flex flex-wrap gap-3">
                <DescribedButton description={entry.size > FILE_LIMIT ? "This file exceeds the 64 MiB download limit." : "Save a verified-length copy on this device."}
                  aria-label={"Download " + entry.name} variant="outline" size="sm" disabled={Boolean(task) || entry.size > FILE_LIMIT}
                  onClick={() => void fetchFile(entry, false)}><ArrowDownToLine aria-hidden="true" />Download</DescribedButton>
                {/\.csv$/i.test(entry.name) ? (
                  <DescribedButton description={entry.size === 0 ? "This CSV is empty."
                    : entry.size > CSV_LIMIT ? "Log analysis supports CSV files up to 48 MiB." : "Open the CSV directly in Log analysis."}
                    aria-label={"Analyze " + entry.name} variant="secondary" size="sm"
                    disabled={Boolean(task) || entry.size === 0 || entry.size > CSV_LIMIT}
                    onClick={() => void fetchFile(entry, true)}><ChartNoAxesCombined aria-hidden="true" />Analyze CSV</DescribedButton>
                ) : null}
              </div>}
          </li>
        ))}
      </ul> : <p className="p-4 text-sm text-muted-foreground">The controller reported no files in this folder.</p>}
    </div> : null}
  </section>;
}
