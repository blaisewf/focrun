"use client";

import { ArrowDownToLine, ArrowUp, ArrowUpToLine, ChartNoAxesCombined, File as FileIcon, Folder, FolderPlus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { downloadDeviceFile, listDeviceFiles, SIMULATED_UPLOAD_LIMIT, uploadSimulatedFile, type DeviceRead, type SimulatedDeviceWrite } from "@/lib/device-files";
import type { DeviceFileEntry, WorkspaceWorker } from "@/lib/workspace";

const FILE_LIMIT = 64 * 1024 * 1024;
const CSV_LIMIT = 48 * 1024 * 1024;

type FileAction = { type: "mkdir" } | { type: "upload"; file: File } | { type: "remove"; entry: DeviceFileEntry };

function filePath(parent: string, name: string) {
  return (parent === "/" ? "" : parent) + "/" + name;
}

export function DeviceFilesPanel({ worker, source, createReader, createWriter, onAnalyze }: {
  worker: WorkspaceWorker | null;
  source: string;
  createReader: () => DeviceRead;
  createWriter?: () => SimulatedDeviceWrite;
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

  useEffect(() => () => { operation.current?.abort(); }, []);

  async function run(name: string, execute: (worker: WorkspaceWorker, read: DeviceRead, signal: AbortSignal) => Promise<void>, mutation?: { uploadSize: number | undefined }) {
    if (!worker || operation.current) return;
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
    if (!action || !createWriter) return;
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
      const write = createWriter();
      if (draft.type === "mkdir") {
        await write({ type: "mkdir", path: destination });
      } else if (draft.type === "remove") {
        await write({ type: "remove", path: destination });
      } else {
        await uploadSimulatedFile(worker, read, write, destination, draft.file, signal,
          received => setTask({ name, writing: true, received, size: draft.file.size }));
      }
      const entries = await listDeviceFiles(worker, read, path, signal);
      setDirectory({ path, entries });
      const entry = entries.find(candidate => candidate.name === item);
      const verified = draft.type === "mkdir" ? entry?.directory
        : draft.type === "remove" ? !entry : entry && !entry.directory && entry.size === draft.file.size;
      if (!verified) {
        throw new Error("The directory did not reflect the requested change");
      }
      setResult(draft.type === "mkdir" ? "Created " + item + "." : draft.type === "remove" ? "Deleted " + item + "."
        : "Uploaded " + item + " and verified its contents.");
    }, { uploadSize: draft.type === "upload" ? draft.file.size : undefined });
  }

  const uploadEntry = action?.type === "upload" ? directory?.entries.find(entry => entry.name === action.file.name) : undefined;
  const actionDescription = action?.type === "mkdir" ? "Create a folder in " + path + " on the virtual SD card."
    : action?.type === "upload" ? (uploadEntry?.directory ? "A folder with this name already exists."
      : (uploadEntry ? "Replace the virtual file " : "Upload to ") + filePath(path, action.file.name) + ". Studio reads it back and verifies the bytes.")
    : action?.type === "remove" ? "Delete " + filePath(path, action.entry.name)
      + (action.entry.directory ? " and everything inside it from the virtual SD card." : " from the virtual SD card.") : "";

  return <section aria-labelledby="device-files-title" className="space-y-4">
    <WorkspaceHeading id="device-files-title" title="Device files" description="Browse a controller’s SD card, download files, or open a CSV in Log analysis.">
      <DescribedButton description="Read the current folder from the selected source." disabled={!worker || Boolean(task)}
        onClick={() => void browse(path)}><RefreshCw aria-hidden="true" />{directory ? "Refresh directory" : "Read SD card"}</DescribedButton>
    </WorkspaceHeading>
    <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <dt className="text-muted-foreground">Data source</dt><dd className="font-medium">{source}</dd>
    </dl>
    {createWriter ? <input ref={picker} type="file" className="hidden" aria-label="Virtual SD upload file"
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file || task) return;
        if (file.size > SIMULATED_UPLOAD_LIMIT) {
          setResult("");
          setError("Virtual SD uploads are limited to 16 MiB.");
          return;
        }
        setAction({ type: "upload", file });
      }} /> : null}
    {action && createWriter ? <Modal compact title={action.type === "mkdir" ? "New folder"
      : action.type === "remove" ? "Delete " + action.entry.name + "?" : uploadEntry ? "Replace virtual file?" : "Upload to virtual SD?"}
      description={actionDescription} onClose={() => setAction(null)}>
      <form className="space-y-4 p-4 sm:px-5" onSubmit={submitMutation}>
        {action.type === "mkdir" ? <div className="space-y-1.5">
          <label htmlFor="virtual-folder" className="text-sm font-medium">Folder name</label>
          <Input id="virtual-folder" name="folder" required maxLength={255} aria-describedby="virtual-folder-help"
            onChange={event => event.currentTarget.setCustomValidity("")} />
          <ControlHelp id="virtual-folder-help">Enter one name for the folder inside the current directory.</ControlHelp>
        </div> : null}
        <div className="flex flex-wrap gap-3">
          <DescribedButton type="submit" variant={action.type === "remove" || uploadEntry ? "destructive" : "default"}
            disabled={Boolean(uploadEntry?.directory)} description={action.type === "remove" ? "Permanently remove the selected item from this simulation."
              : "Apply this change to the virtual SD card and refresh the directory."}>
            {action.type === "mkdir" ? "Create folder" : action.type === "remove" ? "Delete from virtual SD"
              : uploadEntry ? "Replace file" : "Upload file"}
          </DescribedButton>
          <DescribedButton variant="outline" description="Return to the directory." onClick={() => setAction(null)}>Cancel</DescribedButton>
        </div>
      </form>
    </Modal> : null}
    {task ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
      <div role="status" className="min-w-0 break-all text-sm">
        {task.name}{task.received !== undefined ? " · " + task.received.toLocaleString() + " of " + task.size?.toLocaleString() + " bytes" : "…"}
      </div>
      {task.writing && task.size ? <progress className="studio-battery-progress" value={task.received} max={task.size} aria-label="Upload progress" /> : null}
      {!task.writing || task.size !== undefined ? <DescribedButton variant="outline" size="sm"
        description={task.writing ? "Stop sending chunks. Refresh the directory to check for a partial file."
          : "Stop after the request already sent to the device finishes."} onClick={() => {
          operation.current?.abort();
          setResult(task.writing ? "Upload cancelled. Refresh the directory to check for a partial file."
            : "Read cancelled. The active request may take a moment to finish.");
        }}>{task.writing ? "Cancel upload" : "Cancel read"}</DescribedButton> : null}
    </div> : null}
    {result ? <p role="status" className="text-sm text-muted-foreground">{result}</p> : null}
    {error ? <p role="alert" className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</p> : null}
    {directory ? <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
        <h2 className="min-w-0 break-all text-sm">{directory.path}</h2>
        {directory.path !== "/" ? <DescribedButton variant="outline" size="sm" disabled={Boolean(task)}
          description="Go up one level on the device’s SD card."
          onClick={() => void browse(path.slice(0, path.lastIndexOf("/")) || "/")}><ArrowUp aria-hidden="true" />Parent folder</DescribedButton> : null}
      </div>
      {createWriter ? <div className="flex flex-wrap gap-4 border-b border-border p-4">
        <DescribedButton variant="outline" disabled={Boolean(task)} description="Create a folder on the virtual SD card."
          onClick={() => setAction({ type: "mkdir" })}><FolderPlus aria-hidden="true" />New folder</DescribedButton>
        <DescribedButton variant="outline" disabled={Boolean(task)} description="Select a local file up to 16 MiB to copy into this virtual folder."
          onClick={() => picker.current?.click()}><ArrowUpToLine aria-hidden="true" />Choose file to upload</DescribedButton>
      </div> : null}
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
            <div className="flex flex-wrap gap-3">
            {entry.directory ? <DescribedButton description="List the files in this folder." variant="outline" size="sm" disabled={Boolean(task)}
              aria-label={"Open " + entry.name} onClick={() => void browse(filePath(path, entry.name))}>Open folder</DescribedButton> : <>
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
              </>}
              {createWriter ? <DescribedButton variant="ghost" size="sm" disabled={Boolean(task)}
                aria-label={"Delete " + entry.name} description={entry.directory ? "Review deletion of this folder and its contents." : "Review deletion of this virtual file."}
                onClick={() => setAction({ type: "remove", entry })}><Trash2 aria-hidden="true" />Delete</DescribedButton> : null}
            </div>
          </li>
        ))}
      </ul> : <p className="p-4 text-sm text-muted-foreground">The controller reported no files in this folder.</p>}
    </div> : null}
  </section>;
}
