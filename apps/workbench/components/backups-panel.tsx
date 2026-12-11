import { ArrowDownToLine } from "lucide-react";
import { useState } from "react";

import { DescribedButton } from "@/components/control-help";
import { savedFirmwareBackup, type Backup } from "@/lib/drafts";
import { downloadFirmwareBackup } from "@/lib/firmware-backup";

export function BackupsPanel({ backups, busy, onRestore }: {
  backups: Backup[];
  busy: boolean;
  onRestore: (backup: Backup) => void;
}) {
  const [error, setError] = useState("");

  async function download(id: number) {
    setError("");
    try {
      const backup = await savedFirmwareBackup(id);
      if (!backup) throw new Error("This controller archive is unavailable.");
      downloadFirmwareBackup(backup);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }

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
                {backup.kind === "motor" && backup.firmwareBackupId !== undefined ? <DescribedButton
                  description="Export the paired motor, application and any custom settings from this snapshot."
                  variant="outline" size="sm" disabled={busy} onClick={download.bind(null, backup.firmwareBackupId)}>Download full snapshot</DescribedButton> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-4 text-sm text-muted-foreground">No backups saved on this device.</p>}
    </div>
  );
}
