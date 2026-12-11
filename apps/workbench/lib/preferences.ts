export const dashboardIntervals = [100, 250, 500, 1000] as const;

export type Preferences = {
  speedUnits: "metric" | "imperial";
  dashboardInterval: (typeof dashboardIntervals)[number];
  startupView: "dashboard" | "configuration";
};

export const defaultPreferences: Preferences = {
  speedUnits: "metric",
  dashboardInterval: 100,
  startupView: "dashboard",
};

const storageKey = "controller-studio-preferences";

export function readPreferences(): Preferences {
  const saved = localStorage.getItem(storageKey);
  if (!saved) return defaultPreferences;
  const parsed = JSON.parse(saved) as Partial<Preferences> | null;
  return {
    speedUnits: parsed?.speedUnits === "imperial" ? "imperial" : "metric",
    dashboardInterval: dashboardIntervals.find(interval => interval === parsed?.dashboardInterval) ?? defaultPreferences.dashboardInterval,
    startupView: parsed?.startupView === "configuration" ? "configuration" : "dashboard",
  };
}

export function writePreferences(preferences: Preferences) {
  localStorage.setItem(storageKey, JSON.stringify(preferences));
}
