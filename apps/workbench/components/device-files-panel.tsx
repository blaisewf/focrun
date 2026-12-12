"use client";

import { ArrowDownToLine, ArrowUp, ArrowUpToLine, ChartNoAxesCombined, File as FileIcon, Folder, FolderPlus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { ControlHelp } from "@/components/control-help";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { downloadDeviceFile, listDeviceFiles, type DeviceRead } from "@/lib/device-files";
import { DEVICE_UPLOAD_LIMIT } from "@/lib/device-ops";
import type { DeviceFileEntry, WorkspaceWorker } from "@/lib/workspace";

const FILE_LIMIT = 64 * 1024 * 1024;
const CSV_LIMIT = 48 * 1024 * 1024;

type FileAction = { type: "mkdir" } | { type: "upload"; file: File } | { type: "remove"; entry: DeviceFileEntry };

function filePath(parent: string, name: string) {
  return (parent === "/" ? "" : parent) + "/" + name;
}

export function DeviceFilesPanel({ worker, connected, source, createReader, onMkdir, onRemove, onUpload, onAnalyze }: {
  worker: WorkspaceWorker | null;
  connected: boolean;
  source: string;
  createReader: () => DeviceRead;
  onMkdir?: (path: string) => Promise<void>;
  onRemove?: (path: string) => Promise<void>;
  onUpload?: (path: string, file: File, signal: AbortSignal, onProgress: (written: number) => void) => Promise<void>;
  onAnalyze: (file: File) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [action, setAction] = useState<FileAction | null>(null);
  const operation = useRef<AbortController | null>(null);
  const [directory, setDirectory] = useState<{ path: string; entries: DeviceFileEntry[] } | null>(null);
  const [task, setTask] = useState<{ name: string; received?: number; size?: number; writing?: boolean } | null>(null);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const path = directory?.path ?? "/";
  const canWrite = connected && Boolean(onMkdir && onRemove && onUpload);

  useEffect(() => () => { operation.current?.abort(); }, []);

  async function run(name: string, execute: (worker: WorkspaceWorker, read: DeviceRead, signal: AbortSignal) => Promise<void>, mutation?: { uploadSize: number | undefined }) {
    if (!worker || !connected || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setTask({ name, writing: Boolean(mutation), size: mutation?.uploadSize, received: mutation?.uploadSize === undefined ? undefined : 0 });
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

  function submitMutation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || !canWrite) return;
    const draft = action;
    const item = draft.type === "mkdir" ? String(new FormData(event.currentTarget).get("folder") ?? "").trim()
      : draft.type === "upload" ? draft.file.name : draft.entry.name;
    if (!item || /[\\/]/.test(item)) {
      const field = event.currentTarget.elements.namedItem("folder");
      if (field instanceof HTMLInputElement) {
        field.setCustomValidity("Enter a folder name without a slash.");
        field.reportValidity();
      }
      return;
    }
    setAction(null);

    const destination = filePath(path, item);
    const name = draft.type === "mkdir" ? "Creating " + item : draft.type === "upload" ? "Uploading " + item : "Deleting " + item;
    void run(name, async (worker, read, signal) => {
      if (draft.type === "mkdir") {
        await onMkdir!(destination);
      } else if (draft.type === "remove") {
        await onRemove!(destination);
      } else {
        await onUpload!(destination, draft.file, signal,
          received => setTask({ name, writing: true, received, size: draft.file.size }));
      }
      const entries = await listDeviceFiles(worker, read, path, signal);
      setDirectory({ path, entries });
      const entry = entries.find(candidate => candidate.name === item);
      const verified = draft.type === "mkdir" ? entry?.directory
        : draft.type === "remove" ? !entry : entry && !entry.directory && entry.size === draft.file.size;
      if (!verified) {
        throw new Error("The directory did not reflect the requested change.");
      }
      setResult(draft.type === "mkdir" ? "Created " + item + "." : draft.type === "remove" ? "Deleted " + item + "."
        : "Uploaded " + item + " and verified contents.");
    }, { uploadSize: draft.type === "upload" ? draft.file.size : undefined });
  }

  const uploadEntry = action?.type === "upload" ? directory?.entries.find(entry => entry.name === action.file.name) : undefined;
  const actionDescription = action?.type === "mkdir" ? "Create a folder in " + path + " on the controller SD card."
    : action?.type === "upload" ? (uploadEntry?.directory ? "A folder with this name already exists."
      : (uploadEntry ? "Replace " : "Upload to ") + filePath(path, action.file.name) + " and verify bytes by readback.")
    : action?.type === "remove" ? "Delete " + filePath(path, action.entry.name)
      + (action.entry.directory ? " and everything inside it from the SD card." : " from the SD card.") : "";

  return <section aria-labelledby="device-files-title" className="space-y-4">
    <WorkspaceHeading id="device-files-title" title="Device files" description="Browse, upload, download, and manage files on the controller’s SD card.">
      <Button type="button" disabled={!worker || !connected || Boolean(task)} onClick={() => void browse(path)}>
        <RefreshCw aria-hidden="true" />{directory ? "Refresh directory" : "Read SD card"}
      </Button>
    </WorkspaceHeading>
    <div className="studio-status-bar">
      <span className="text-muted-foreground">Target: <strong className="text-foreground">{connected ? source : "Not connected"}</strong></span>
      {directory ? <span className="font-mono text-muted-foreground">{directory.path}</span> : null}
    </div>
    {!connected ? <p className="text-sm text-muted-foreground">Connect a VESC controller with SD card support (such as VESC Express) to browse and manage device files.</p> : null}
    {canWrite ? <input ref={picker} type="file" className="hidden" aria-label="SD upload file"
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file || task) return;
        if (file.size > DEVICE_UPLOAD_LIMIT) {
          setResult("");
          setError("SD card uploads are limited to 16 MiB.");
          return;
        }
        setAction({ type: "upload", file });
      }} /> : null}
    {action && canWrite ? <Modal compact title={action.type === "mkdir" ? "New folder"
      : action.type === "remove" ? "Delete " + action.entry.name + "?" : uploadEntry ? "Replace file?" : "Upload to SD card?"}
      description={actionDescription} onClose={() => setAction(null)}>
      <form className="space-y-4 p-4 sm:px-5" onSubmit={submitMutation}>
        {action.type === "mkdir" ? <div className="space-y-1.5">
          <label htmlFor="sd-folder-name" className="text-sm font-medium">Folder name</label>
          <Input id="sd-folder-name" name="folder" required maxLength={255} aria-describedby="sd-folder-help"
            onChange={event => event.currentTarget.setCustomValidity("")} />
          <ControlHelp id="sd-folder-help">Enter one folder name without slashes.</ControlHelp>
        </div> : null}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" variant={action.type === "remove" || uploadEntry ? "destructive" : "default"} disabled={Boolean(uploadEntry?.directory)}>
            {action.type === "mkdir" ? "Create folder" : action.type === "remove" ? "Delete" : uploadEntry ? "Replace file" : "Upload file"}
          </Button>
          <Button type="button" variant="outline" onClick={() => setAction(null)}>Cancel</Button>
        </div>
      </form>
    </Modal> : null}
    {task ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
      <div role="status" className="min-w-0 break-all text-sm">
        {task.name}{task.received !== undefined ? " · " + task.received.toLocaleString() + " / " + task.size?.toLocaleString() + " B" : "…"}
      </div>
      {task.writing && task.size ? <progress className="studio-battery-progress" value={task.received} max={task.size} aria-label="Upload progress" /> : null}
      <Button type="button" variant="outline" size="sm" onClick={() => {
        operation.current?.abort();
        setResult(task.writing ? "Upload cancelled." : "Read cancelled.");
      }}>Cancel</Button>
    </div> : null}
    {result ? <p role="status" className="text-sm text-muted-foreground">{result}</p> : null}
    {error ? <p role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</p> : null}
    {directory ? <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {directory.path !== "/" ? <Button type="button" variant="outline" size="sm" disabled={Boolean(task)}
            onClick={() => void browse(path.slice(0, path.lastIndexOf("/")) || "/")}><ArrowUp aria-hidden="true" />Up</Button> : null}
          <h2 className="min-w-0 break-all font-mono text-sm font-medium">{directory.path}</h2>
        </div>
        {canWrite ? <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" disabled={Boolean(task)} onClick={() => setAction({ type: "mkdir" })}>
            <FolderPlus aria-hidden="true" />New folder
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={Boolean(task)} onClick={() => picker.current?.click()}>
            <ArrowUpToLine aria-hidden="true" />Upload file
          </Button>
        </div> : null}
      </div>
      {directory.entries.length ? <ul>
        {directory.entries.map(entry => (
          <li key={entry.name} className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 last:border-b-0">
            <div className="flex min-w-0 items-center gap-2.5">
              {entry.directory ? <Folder size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" /> : <FileIcon size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />}
              <div className="min-w-0 break-all text-sm">
                <p className="font-medium">{entry.name}</p>
                <p className="text-xs text-muted-foreground">{entry.directory ? "Directory" : entry.size.toLocaleString() + " bytes"}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {entry.directory ? <Button type="button" variant="outline" size="sm" disabled={Boolean(task)}
                aria-label={"Open " + entry.name} onClick={() => void browse(filePath(path, entry.name))}>Open</Button> : <>
                <Button type="button" variant="outline" size="sm" disabled={Boolean(task) || entry.size > FILE_LIMIT}
                  aria-label={"Download " + entry.name} onClick={() => void fetchFile(entry, false)}><ArrowDownToLine aria-hidden="true" />Download</Button>
                {/\.csv$/i.test(entry.name) ? (
                  <Button type="button" variant="secondary" size="sm" disabled={Boolean(task) || entry.size === 0 || entry.size > CSV_LIMIT}
                    aria-label={"Analyze " + entry.name} onClick={() => void fetchFile(entry, true)}><ChartNoAxesCombined aria-hidden="true" />Analyze</Button>
                ) : null}
              </>}
              {canWrite ? <Button type="button" variant="ghost" size="sm" disabled={Boolean(task)}
                aria-label={"Delete " + entry.name} onClick={() => setAction({ type: "remove", entry })}><Trash2 aria-hidden="true" /></Button> : null}
            </div>
          </li>
        ))}
      </ul> : <p className="p-4 text-sm text-muted-foreground">This folder is empty.</p>}
    </div> : null}
  </section>;
}
