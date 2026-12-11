import { FileUp } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Select } from "@/components/ui/select";
import type { ConfigKind, LegacyBackupEntry, WorkspaceWorker } from "@/lib/workspace";

export function LegacyBackupsPanel({ worker, kind, schema, busy, onImport }: {
  worker: WorkspaceWorker;
  kind: ConfigKind;
  schema: string;
  busy: boolean;
  onImport: (xml: string) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const archive = useRef<number | null>(null);
  const generation = useRef(0);
  const [entries, setEntries] = useState<LegacyBackupEntry[] | null>(null);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const release = useCallback(() => {
    const id = archive.current;
    archive.current = null;
    if (id !== null) void worker.call("closeLegacyBackups", { id }).catch(() => undefined);
  }, [worker]);

  useEffect(() => () => { generation.current += 1; release(); }, [release]);

  async function open(file: File) {
    const request = ++generation.current;
    setError("");
    setLoading(true);
    release();
    setEntries(null);
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error("Choose a settings file no larger than 64 MiB.");
      const input = new Uint8Array(await file.arrayBuffer());
      if (request !== generation.current) return;
      const loaded = await worker.call("openLegacyBackups", { input });
      if (request !== generation.current) {
        await worker.call("closeLegacyBackups", { id: loaded.id });
        return;
      }
      archive.current = loaded.id;
      setEntries(loaded.entries);
      setIndex(loaded.entries.find(entry => kind !== "custom" || entry.has_custom)?.index ?? 0);
    } catch (reason) {
      if (request === generation.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }

  async function restore() {
    const id = archive.current;
    if (id === null || !index) return;
    const request = generation.current;
    setError("");
    setLoading(true);
    try {
      const xml = await worker.call("legacyBackupXml", { id, index, kind });
      if (request === generation.current) await onImport(xml);
    } catch (reason) {
      if (request === generation.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }

  return <section aria-label="VESC Tool backup recovery" className="space-y-3 border-b border-border p-4">
    <input ref={input} type="file" className="hidden" accept=".conf,.ini" aria-label="VESC Tool settings file" onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file) void open(file);
    }} />
    <DescribedButton variant="outline" disabled={busy || loading} onClick={() => input.current?.click()}
      description="Read backups from a local VESC Tool INI settings file. Choose the matching firmware or custom schema in Configuration before restoring.">
      <FileUp aria-hidden="true" />Open VESC Tool settings
    </DescribedButton>
    {loading ? <p role="status" className="text-sm text-muted-foreground">Reading VESC Tool backup…</p> : null}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {entries?.length ? <div className="space-y-2 rounded-lg bg-muted p-3">
      <label className="grid max-w-md gap-1.5 text-sm font-medium">VESC Tool backup
        <Select disabled={busy || loading} value={index} aria-describedby="legacy-backup-help" onChange={event => setIndex(Number(event.currentTarget.value))}>
          {!index ? <option value={0} disabled>Choose an entry with this configuration type</option> : null}
          {entries.map(entry => <option key={entry.index} value={entry.index} disabled={kind === "custom" && !entry.has_custom}>
            {entry.index} · {entry.name || entry.uuid || "Unnamed controller"}
          </option>)}
        </Select>
      </label>
      <ControlHelp id="legacy-backup-help">Draft schema · {schema}. Legacy settings files do not record the firmware version.</ControlHelp>
      <DescribedButton variant="outline" disabled={busy || loading || !index} onClick={() => void restore()}
        description="Add the saved values to the current draft and open change review. Settings absent from the backup keep their current values.">
        Restore VESC Tool backup
      </DescribedButton>
    </div> : entries ? <p className="text-sm text-muted-foreground">There are no configuration backups in this file.</p> : null}
  </section>;
}
