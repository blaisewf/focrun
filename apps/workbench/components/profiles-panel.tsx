"use client";

import { Save } from "lucide-react";
import { useState } from "react";

import { ControlHelp, DescribedButton } from "@/components/control-help";
import { Input } from "@/components/ui/input";
import type { ProfileKind, VehicleProfile } from "@/lib/drafts";

const kinds = ["motor", "application"] as const;

export function ProfilesPanel({ profiles, kind, version, busy, onSave, onLoad, onDelete }: {
  profiles: VehicleProfile[];
  kind: ProfileKind | null;
  version: string;
  busy: boolean;
  onSave: (target: { name: string } | { id: number }) => Promise<boolean>;
  onLoad: (profile: VehicleProfile, kind: ProfileKind) => void;
  onDelete: (profile: VehicleProfile) => void;
}) {
  const [name, setName] = useState("");

  return <div>
    {kind ? <form className="grid gap-3 border-b border-border px-4 py-3 sm:grid-cols-2 sm:items-end"
      onSubmit={async event => {
        event.preventDefault();
        if (await onSave({ name })) setName("");
      }}>
      <div className="space-y-1.5">
        <label className="block text-sm font-medium">
          New profile name
          <Input className="mt-1" value={name} aria-describedby="profile-name-help" onChange={event => setName(event.target.value)} maxLength={80}
            required disabled={busy} />
        </label>
        <ControlHelp id="profile-name-help">Use a vehicle or setup name you can recognize later. Maximum 80 characters.</ControlHelp>
      </div>
      <DescribedButton description="Save a local copy of the active draft for this firmware version." type="submit" variant="outline" size="sm" disabled={busy || !name.trim()}>
        <Save aria-hidden="true" /> Save {kind} draft as profile
      </DescribedButton>
    </form> : null}
    {profiles.length ? <ul>
      {profiles.map(profile => (
        <li key={profile.id} className="space-y-2 border-b border-border px-4 py-3 last:border-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h3 className="min-w-0 break-words text-sm font-semibold">{profile.name}</h3>
            <span className="text-xs text-muted-foreground">Firmware {profile.version} · {new Date(profile.updated).toLocaleString()}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {kinds.map(id => profile.configurations[id] ? (
              <DescribedButton key={id} description="Open these saved settings as a draft for comparison."
                variant="outline" size="sm" disabled={busy} onClick={() => onLoad(profile, id)}>Review {id} settings</DescribedButton>
            ) : null)}
            {kind && profile.version === version ? (
              <DescribedButton description={profile.configurations[kind]
                ? "Overwrite this profile’s saved settings of this type with the current draft."
                : "Add the current draft to this profile alongside its existing settings."} variant="secondary" size="sm" disabled={busy}
                onClick={() => void onSave({ id: profile.id })}>
                {profile.configurations[kind] ? "Replace " + kind + " settings" : "Add " + kind + " settings"}
              </DescribedButton>
            ) : null}
            <DescribedButton description="Remove the local profile and the settings it contains after confirmation."
              variant="ghost" size="sm" disabled={busy}
              aria-label={"Delete profile " + profile.name} onClick={() => onDelete(profile)}>Delete</DescribedButton>
          </div>
        </li>
      ))}
    </ul> : <p className="px-4 py-4 text-sm text-muted-foreground">No profiles saved on this device.</p>}
  </div>;
}
