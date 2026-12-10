import type { ConfigKind } from "@/lib/workspace";

let database: Promise<IDBDatabase> | undefined;

export function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("controller-workbench", 4);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("drafts")) db.createObjectStore("drafts");
      if (!db.objectStoreNames.contains("backups")) db.createObjectStore("backups", { keyPath: "id", autoIncrement: true });
      if (!db.objectStoreNames.contains("profiles")) db.createObjectStore("profiles", { keyPath: "id", autoIncrement: true });
      if (!db.objectStoreNames.contains("recordings")) db.createObjectStore("recordings", { keyPath: "id", autoIncrement: true });
      if (!db.objectStoreNames.contains("recording_chunks")) db.createObjectStore("recording_chunks", { keyPath: ["id", "sequence"] });
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
    request.onblocked = () => {
      blocked = true;
      database = undefined;
      reject(new Error("Close other workbench tabs to upgrade local storage"));
    };
    request.onerror = () => {
      if (!blocked) database = undefined;
      reject(request.error);
    };
  });
  return database;
}

export async function savedDraft(key: string) {
  const db = await openDatabase();
  return new Promise<string | undefined>((resolve, reject) => {
    const request = db.transaction("drafts").objectStore("drafts").get(key);
    request.onsuccess = () => resolve(typeof request.result === "string" ? request.result : undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function saveDraft(key: string, xml: string | undefined) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("drafts", "readwrite");
    const drafts = transaction.objectStore("drafts");
    if (xml === undefined) drafts.delete(key);
    else drafts.put(xml, key);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export type Backup = {
  id: number;
  created: number;
  version: string;
  kind: Exclude<ConfigKind, "custom">;
  signature: number;
  source: string;
  xml: string;
};

export async function saveBackup(backup: Omit<Backup, "id">) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("backups", "readwrite");
    transaction.objectStore("backups").add(backup);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function savedBackups() {
  const db = await openDatabase();
  return new Promise<Backup[]>((resolve, reject) => {
    const request = db.transaction("backups").objectStore("backups").getAll();
    request.onsuccess = () => resolve((request.result as Backup[]).reverse());
    request.onerror = () => reject(request.error);
  });
}

export type ProfileKind = Exclude<ConfigKind, "custom">;
export type ProfileSlot = { signature: number; xml: string };
export type VehicleProfile = {
  id: number;
  name: string;
  version: string;
  updated: number;
  configurations: Partial<Record<ProfileKind, ProfileSlot>>;
};

export async function savedProfiles() {
  const db = await openDatabase();
  return new Promise<VehicleProfile[]>((resolve, reject) => {
    const request = db.transaction("profiles").objectStore("profiles").getAll();
    request.onsuccess = () => resolve((request.result as VehicleProfile[]).sort((a, b) => b.updated - a.updated || b.id - a.id));
    request.onerror = () => reject(request.error);
  });
}

export async function saveProfileConfiguration(
  target: { name: string } | { id: number },
  version: string,
  kind: ProfileKind,
  slot: ProfileSlot,
) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("profiles", "readwrite");
    const profiles = transaction.objectStore("profiles");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Unable to save vehicle profile"));
    if ("name" in target) {
      const name = target.name.trim();
      if (!name || name.length > 80) {
        reject(new Error("Enter a profile name with 1 to 80 characters"));
        return;
      }
      profiles.add({ name, version, updated: Date.now(), configurations: { [kind]: slot } });
      return;
    }
    const request = profiles.get(target.id);
    request.onsuccess = () => {
      const existing = request.result as VehicleProfile | undefined;
      if (!existing || existing.version !== version) {
        reject(new Error("This profile is unavailable for firmware " + version));
        transaction.abort();
        return;
      }
      profiles.put({ ...existing, updated: Date.now(), configurations: { ...existing.configurations, [kind]: slot } });
    };
  });
}

export async function deleteProfile(id: number) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("profiles", "readwrite");
    transaction.objectStore("profiles").delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}
