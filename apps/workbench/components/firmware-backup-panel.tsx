"use client";

import { ArrowDownToLine, DatabaseBackup, FileUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { DescribedButton } from "@/components/control-help";
import { latestFirmwareBackup, saveFirmwareBackup } from "@/lib/drafts";
import { downloadFirmwareBackup, readFirmwareBackup, type FirmwareBackup } from "@/lib/firmware-backup";
import { identityVersion, type WorkspaceWorker } from "@/lib/workspace";

export function FirmwareBackupPanel({ source, ready, capture, worker }: {
  source: string;
  ready: boolean;
  capture: (signal: AbortSignal) => Promise<FirmwareBackup>;
  worker: WorkspaceWorker | null;
}) {
  const [backup, setBackup] = useState<FirmwareBackup | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const operation = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void latestFirmwareBackup().then(saved => {
      if (active && !operation.current) setBackup(saved);
    }).catch(reason => {
      if (active && !operation.current) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { active = false; operation.current?.abort(); };
  }, []);

  async function save(read: (signal: AbortSignal) => Promise<FirmwareBackup>, success: string) {
    if (!ready || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const saved = await read(controller.signal);
      await saveFirmwareBackup(saved, controller.signal);
      if (controller.signal.aborted) return;
      setBackup(saved);
      setStatus(success);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  return <section aria-labelledby="firmware-backup-title" className="space-y-4 rounded-lg border border-border bg-card p-4">
    <div>
      <h2 id="firmware-backup-title" className="font-semibold">Controller backup</h2>
      <p className="mt-1 break-words text-sm text-muted-foreground">Source · {source}</p>
    </div>
    <input ref={fileInput} type="file" className="hidden" accept=".json,application/json" aria-label="Controller backup file"
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file && worker) void save(signal => readFirmwareBackup(worker, file, signal), "Controller backup imported. Open Configuration → Backups to review or restore a draft.");
      }} />
    <div className="flex flex-wrap gap-3">
      <DescribedButton variant="outline" disabled={!ready || busy} onClick={() => void save(capture, "Verified controller backup saved on this device.")}
        description="Read motor, application and advertised custom settings twice. Save the verified snapshot locally before preparing a firmware update.">
        <DatabaseBackup aria-hidden="true" />Create controller backup
      </DescribedButton>
      <DescribedButton variant="outline" disabled={!ready || !worker || busy} onClick={() => fileInput.current?.click()}
        description="Open a Controller Studio archive and check that its XML and schema signatures match the saved replies. Import saves a local copy for draft review without connecting to a controller.">
        <FileUp aria-hidden="true" />Import controller backup
      </DescribedButton>
      {busy ? <DescribedButton variant="ghost" onClick={() => { operation.current?.abort(); setStatus("Backup canceled."); }}
        description="Stop the current backup operation and discard any partial snapshot.">Cancel backup</DescribedButton> : null}
    </div>
    {status ? <p role="status" className="text-sm text-muted-foreground">{status}</p> : null}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {backup ? <div className="space-y-2 border-t border-border pt-3">
      <h3 className="text-sm font-semibold">Latest saved backup</h3>
      <p className="break-words text-sm text-muted-foreground">{backup.identity.hardware_name} · Firmware {identityVersion(backup.identity)}
        {backup.canId === null ? " · Direct controller" : ` · CAN node ${backup.canId}`} · {new Date(backup.created).toLocaleString()}</p>
      <DescribedButton variant="outline" onClick={() => downloadFirmwareBackup(backup)} disabled={busy}
        description="Export the complete snapshot with schema signatures, original replies and custom schema data. Motor and application XML can also be opened from Configuration → Backups.">
        <ArrowDownToLine aria-hidden="true" />Download controller backup
      </DescribedButton>
    </div> : null}
  </section>;
}
