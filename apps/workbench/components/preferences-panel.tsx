import { Activity, Gauge, LayoutDashboard, RotateCcw } from "lucide-react";
import { useId, type ReactNode } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { dashboardIntervals, defaultPreferences, type Preferences } from "@/lib/preferences";
import { useStudioMessages } from "@/lib/studio-language";

export function PreferencesPanel({ preferences, onChange, storageWarning }: {
  preferences: Preferences;
  onChange: (preferences: Preferences) => void;
  storageWarning: boolean;
}) {
  const { settings: copy, views } = useStudioMessages();
  return <section className="space-y-5" aria-labelledby="app-settings-title">
    <WorkspaceHeading id="app-settings-title" title={views.settings.title} description={copy.description}>
      <DescribedButton variant="outline" description={copy.resetHelp} onClick={() => onChange(defaultPreferences)}>
        <RotateCcw aria-hidden="true" />{copy.reset}
      </DescribedButton>
    </WorkspaceHeading>
    {storageWarning ? <p role="status" className="text-sm text-muted-foreground">{copy.storageWarning}</p> : null}
    <div className="studio-setting-grid">
      <Preference icon={<Gauge />} label={copy.units} help={copy.unitsHelp}>
        {(id, helpId) => <Select id={id} aria-describedby={helpId} value={preferences.speedUnits}
          onChange={event => onChange({ ...preferences, speedUnits: event.currentTarget.value === "imperial" ? "imperial" : "metric" })}>
          <option value="metric">{copy.metric}</option>
          <option value="imperial">{copy.imperial}</option>
        </Select>}
      </Preference>
      <Preference icon={<Activity />} label={copy.refresh} help={copy.refreshHelp}>
        {(id, helpId) => <Select id={id} aria-describedby={helpId} value={preferences.dashboardInterval}
          onChange={event => {
            const interval = dashboardIntervals.find(value => String(value) === event.currentTarget.value);
            if (interval !== undefined) onChange({ ...preferences, dashboardInterval: interval });
          }}>
          {dashboardIntervals.map(interval => <option key={interval} value={interval}>{interval} ms</option>)}
        </Select>}
      </Preference>
      <Preference icon={<LayoutDashboard />} label={copy.startup} help={copy.startupHelp}>
        {(id, helpId) => <Select id={id} aria-describedby={helpId} value={preferences.startupView}
          onChange={event => onChange({ ...preferences, startupView: event.currentTarget.value === "configuration" ? "configuration" : "dashboard" })}>
          <option value="dashboard">{views.dashboard.title}</option>
          <option value="configuration">{views.configuration.title}</option>
        </Select>}
      </Preference>
    </div>
  </section>;
}

function Preference({ icon, label, help, children }: {
  icon: ReactNode;
  label: string;
  help: string;
  children: (id: string, helpId: string) => ReactNode;
}) {
  const id = useId();
  return <div className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4">
    <label htmlFor={id} className="flex items-center gap-2 text-sm font-semibold">
      <span aria-hidden="true" className="text-muted-foreground [&>svg]:size-4">{icon}</span>{label}
    </label>
    {children(id, id + "-help")}
    <ControlHelp id={id + "-help"}>{help}</ControlHelp>
  </div>;
}
