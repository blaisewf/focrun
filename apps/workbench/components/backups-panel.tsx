import { ArrowDownToLine, ListTree } from "lucide-react";
import { useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Select } from "@/components/ui/select";
import { savedFirmwareBackup, type Backup } from "@/lib/drafts";
import { downloadFirmwareBackup, type FirmwareBackup } from "@/lib/firmware-backup";

export function BackupsPanel({ backups, busy, onRestore, onRestoreCustom }: {
  backups: Backup[];
  busy: boolean;
  onRestore: (backup: Backup) => void;
  onRestoreCustom: (backup: FirmwareBackup, index: number) => void;
}) {
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [archive, setArchive] = useState<{ id: number; backup: FirmwareBackup } | null>(null);
  const [slot, setSlot] = useState(0);

  async function open(id: number, download: boolean) {
    setError("");
    setOpening(true);
    try {
      const backup = await savedFirmwareBackup(id);
      if (!backup) throw new Error("This controller archive is unavailable.");
      if (download) downloadFirmwareBackup(backup);
      else {
        setSlot(0);
        setArchive({ id, backup });
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setOpening(false); }
  }

  const customSlots = archive?.backup.configurations.filter(entry => entry.kind === "custom") ?? [];

  return (
    <div>
      {error ? <p role="alert" className="px-4 py-2 text-sm text-destructive">{error}</p> : null}
      {backups.length ? (
        <ul>
          {backups.map((backup) => (
            <li key={backup.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 last:border-0">
              <div>
                <div className="text-sm font-medium">{backup.kind === "motor" ? "Motor" : "Application"} · {backup.version}</div>
                <div className="mt-1 text-xs text-muted-foreground">{backup.source} · {new Date(backup.created).toLocaleString()}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                <DescribedButton description="Load these values into a draft and open change review." variant="outline" size="sm" disabled={busy} onClick={() => onRestore(backup)}>
                  <ArrowDownToLine aria-hidden="true" /> Restore as draft
                </DescribedButton>
                {backup.kind === "motor" && backup.firmwareBackupId !== undefined ? <>
                  <DescribedButton description="Export the paired motor, application and any custom settings from this snapshot."
                    variant="outline" size="sm" disabled={busy || opening} onClick={open.bind(null, backup.firmwareBackupId, true)}>Download full snapshot</DescribedButton>
                  {backup.customCount !== 0 ? <DescribedButton description="Choose a saved custom configuration and use its stored schema to open an offline draft."
                    variant="outline" size="sm" disabled={busy || opening} onClick={open.bind(null, backup.firmwareBackupId, false)}>
                    <ListTree aria-hidden="true" />Custom settings
                  </DescribedButton> : null}
                </> : null}
              </div>
              {archive && backup.kind === "motor" && archive.id === backup.firmwareBackupId ? <div className="w-full space-y-3 rounded-lg bg-muted p-3">
                {customSlots.length ? <>
                  <label className="grid max-w-sm gap-1.5 text-sm font-medium">Archived custom configuration
                    <Select value={slot} aria-describedby="archive-slot-help" disabled={busy || opening}
                      onChange={event => setSlot(Number(event.currentTarget.value))}>
                      {customSlots.map(entry => <option key={entry.customIndex} value={entry.customIndex}>Custom slot {(entry.customIndex ?? 0) + 1}</option>)}
                    </Select>
                  </label>
                  <ControlHelp id="archive-slot-help">Choose the slot whose saved values you want to inspect or edit.</ControlHelp>
                  <DescribedButton description="Use the archived values as the starting point for an editable draft. Configuration changes stay local."
                    variant="outline" size="sm" disabled={busy || opening} onClick={() => onRestoreCustom(archive.backup, slot)}>Restore custom draft</DescribedButton>
                </> : <p className="text-sm text-muted-foreground">This archive contains no custom configurations.</p>}
              </div> : null}
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-4 text-sm text-muted-foreground">No backups saved on this device.</p>}
    </div>
  );
}
