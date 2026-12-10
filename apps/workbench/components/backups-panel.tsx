import { ArrowDownToLine } from "lucide-react";

import { DescribedButton } from "@/components/control-help";
import type { Backup } from "@/lib/drafts";

export function BackupsPanel({ backups, busy, onRestore }: {
  backups: Backup[];
  busy: boolean;
  onRestore: (backup: Backup) => void;
}) {
  return (
    <div>
      {backups.length ? (
        <ul>
          {backups.map((backup) => (
            <li key={backup.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 last:border-0">
              <div>
                <div className="text-sm font-medium">{backup.kind === "motor" ? "Motor" : "Application"} · {backup.version}</div>
                <div className="mt-1 text-xs text-muted-foreground">{backup.source} · {new Date(backup.created).toLocaleString()}</div>
              </div>
              <DescribedButton description="Load these values into a draft and open change review." variant="outline" size="sm" disabled={busy} onClick={() => onRestore(backup)}>
                <ArrowDownToLine aria-hidden="true" /> Restore as draft
              </DescribedButton>
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-4 text-sm text-muted-foreground">No backups saved on this device.</p>}
    </div>
  );
}
