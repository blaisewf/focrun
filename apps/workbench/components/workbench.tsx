"use client";

import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, DatabaseBackup, FileCode2, Search, SlidersHorizontal } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { BackupsPanel } from "@/components/backups-panel";
import { LegacyBackupsPanel } from "@/components/legacy-backups-panel";
import { ProfilesPanel } from "@/components/profiles-panel";
import { PreferencesPanel } from "@/components/preferences-panel";
import { ConnectionPanel } from "@/components/connection-panel";
import { DashboardPanel } from "@/components/dashboard-panel";
import { DeviceSetupPanel } from "@/components/device-setup-panel";
import { ControlHelp, DescribedButton } from "@/components/control-help";
import { detectHostPlatform, openLink, readDevice, simulatorLink, type DeviceLink, type HostPlatform, type Route } from "@/lib/device-link";
import { DeviceQmlPanel } from "@/components/device-qml-panel";
import { CanBusPanel } from "@/components/can-bus-panel";
import { FirmwareBackupPanel } from "@/components/firmware-backup-panel";
import { ParameterField } from "@/components/parameter-field";
import { ParameterDescription } from "@/components/parameter-description";
import { StudioShell, type StudioView } from "@/components/studio-shell";
import { Accordion } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { DraftToolsPopover } from "@/components/ui/popover";
import { NoticeToast } from "@/components/ui/toast";
import type { SimulatedDeviceWrite } from "@/lib/device-files";
import { captureCanBackups, captureFirmwareBackup, type FirmwareBackup } from "@/lib/firmware-backup";
import { readCustomSchema } from "@/lib/read-custom-schema";
import { missingParameterDescription, parameterGuidance } from "@/lib/parameter-guidance";
import { helpExcerpt, parseParameterHelp, type ParameterHelp } from "@/lib/parameter-help";
import { defaultPreferences, readPreferences, writePreferences, type Preferences } from "@/lib/preferences";
import { deleteProfile, savedBackups, savedDraft, savedProfiles, saveBackup, saveDraft, saveProfileConfiguration, type Backup, type ProfileKind, type VehicleProfile } from "@/lib/drafts";
import { formattedValue, identityVersion, schemaAsset, WorkspaceWorker, type ConfigCommand, type ConfigKind, type DiagnosticKind, type Draft, type Group, type GroupItem, type Identity, type InputMapping, type NewMotorSetup, type OpenWorkspace, type Parameter, type SetupInput } from "@/lib/workspace";

function LoadingWorkspace() {
  return <p role="status" className="text-sm text-muted-foreground">Loading workspace…</p>;
}

const TelemetryPanel = dynamic(() => import("@/components/telemetry-panel").then(module => module.TelemetryPanel), { loading: LoadingWorkspace });
const DiagnosticsPanel = dynamic(() => import("@/components/diagnostics-panel").then(module => module.DiagnosticsPanel), { loading: LoadingWorkspace });
const LogPanel = dynamic(() => import("@/components/log-panel").then(module => module.LogPanel), { loading: LoadingWorkspace });
const DeviceFilesPanel = dynamic(() => import("@/components/device-files-panel").then(module => module.DeviceFilesPanel), { loading: LoadingWorkspace });
const PackagePanel = dynamic(() => import("@/components/package-panel").then(module => module.PackagePanel), { loading: LoadingWorkspace });
const LispPanel = dynamic(() => import("@/components/lisp-panel").then(module => module.LispPanel), { loading: LoadingWorkspace });
const FirmwarePanel = dynamic(() => import("@/components/firmware-panel").then(module => module.FirmwarePanel), { loading: LoadingWorkspace });
const SetupPanel = dynamic(() => import("@/components/setup-panel").then(module => module.SetupPanel), { loading: LoadingWorkspace });

const DEFAULT_VERSION = "8.00";
const CONTROLS = [
  { id: "motor", label: "Motor", description: "Motor behavior, current and voltage limits, and position sensors." },
  { id: "application", label: "Application", description: "Control inputs, communication, CAN addressing and timeout behavior." },
] as const;
type Confirmation = { title: string; description: string; action: string };
type MotorSetupSession = {
  connection: DeviceLink | null;
  target: DeviceLink;
  identity: Identity;
  identityReply: Uint8Array;
  path: string;
  reply: Uint8Array;
};

function identicalReply(left: Uint8Array, right: Uint8Array) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function searchEntry(parameter: Parameter, help: ParameterHelp | undefined) {
  return {
    key: parameter.key,
    label: parameter.label,
    help,
    terms: [parameter.label, parameter.key, ...(parameter.options ?? []), help?.text].join(" ").toLowerCase(),
  };
}

export function Workbench() {
  const client = useRef<WorkspaceWorker | null>(null);
  const configurationFile = useRef<HTMLInputElement>(null);
  const schemaFile = useRef<HTMLInputElement>(null);
  const parameterSearch = useRef<HTMLInputElement>(null);
  const [focusSearch, setFocusSearch] = useState(false);
  const [view, setView] = useState<StudioView>("dashboard");
  const [preferences, setPreferences] = useState(defaultPreferences);
  const [storageWarning, setStorageWarning] = useState(false);
  const link = useRef<DeviceLink | null>(null);
  const pendingMeasurement = useRef<Promise<Uint8Array> | null>(null);
  const motorSetup = useRef<MotorSetupSession | null>(null);
  const [virtualThrottle, setVirtualThrottle] = useState<Partial<Record<number, number | null>>>({});
  const throttleRequests = useRef(new Map<number, number>());
  const [liveSource, setLiveSource] = useState("Virtual controller");
  const [sampleInterval, setSampleInterval] = useState(100);
  const [workspace, setWorkspace] = useState<OpenWorkspace | null>(null);
  const [version, setVersion] = useState(DEFAULT_VERSION);
  const [versions, setVersions] = useState<string[]>([]);
  const [kind, setKind] = useState<ConfigKind>("motor");
  const [group, setGroup] = useState("");
  const [search, setSearch] = useState("");
  const [relatedSearch, setRelatedSearch] = useState<{ path: string; entries: ReturnType<typeof searchEntry>[] | null } | null>(null);
  const [showConnect, setShowConnect] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const [review, setReview] = useState(false);
  const [isSimulatedSnapshot, setIsSimulatedSnapshot] = useState(false);
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [profiles, setProfiles] = useState<VehicleProfile[] | null>(null);
  const [status, setStatus] = useState("");
  const dismissNotice = useCallback(() => setStatus(""), []);
  const [source, setSource] = useState("Schema defaults");
  const [connected, setConnected] = useState("");
  const [connectedIdentity, setConnectedIdentity] = useState<Identity | null>(null);
  const [connectionGeneration, setConnectionGeneration] = useState(0);
  const [deviceLog, setDeviceLog] = useState<File | null>(null);
  const consumeDeviceLog = useCallback(() => setDeviceLog(null), []);
  const [customConfigs, setCustomConfigs] = useState(0);
  const [hostPlatform, setHostPlatform] = useState<HostPlatform>("web");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const pendingConfirmation = useRef<((accepted: boolean) => void) | null>(null);
  const [localVersion, setLocalVersion] = useState<string | null>(DEFAULT_VERSION);
  const deferredSearch = useDeferredValue(search.trim().toLowerCase());
  const searching = Boolean(deferredSearch);
  const dialogOpen = showConnect || Boolean(profiles) || Boolean(backups);
  const relatedKind = kind === "motor" ? "application" : "motor";
  const relatedPath = kind === "custom" ? null : schemaAsset(version, relatedKind);

  useEffect(() => {
    try {
      const saved = readPreferences();
      setPreferences(saved);
      setView(saved.startupView);
    } catch { setStorageWarning(true); }
  }, []);

  function changePreferences(next: Preferences) {
    setPreferences(next);
    try {
      writePreferences(next);
      setStorageWarning(false);
    } catch { setStorageWarning(true); }
  }

  useEffect(() => {
    let disposed = false;
    let instance: WorkspaceWorker | undefined;

    async function initialize() {
      try {
        const host = await detectHostPlatform();
        if (disposed) return;
        setHostPlatform(host);
        // WKWebView's bundled app uses a custom scheme on iOS, which cannot
        // reliably start the module worker. Use the same serialized WASM runtime.
        instance = new WorkspaceWorker(host === "ios" ? "local" : "worker");
        client.current = instance;
        if (host === "web" && process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
          void navigator.serviceWorker.register("/offline-worker.js").catch(() => undefined);
        }
        const version = DEFAULT_VERSION;
        const path = schemaAsset(version, "motor");
        const [catalog, xml] = await Promise.all([
          instance.call("catalog", undefined),
          savedDraft(path).catch(() => undefined),
        ]);
        const initial = await instance.call("open", { kind: "motor", path, xml });
        if (disposed) return;
        const available = catalog.schemas.flatMap(({ path }) => path.endsWith("/parameters_mcconf.xml.qz") ? [path.split("/")[0]] : []);
        setVersions(available.sort((left, right) => right.localeCompare(left, undefined, { numeric: true })));
        setWorkspace(initial);
      } catch (error) {
        if (!disposed) setError(message(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    }
    void initialize();
    return () => {
      disposed = true;
      pendingConfirmation.current?.(false);
      pendingConfirmation.current = null;
      client.current = null;
      const current = link.current;
      link.current = null;
      if (current) void current.close().catch(() => undefined);
      instance?.close();
    };
  }, []);

  useEffect(() => {
    const worker = client.current;
    if (!worker || !searching || !relatedPath) return;
    let active = true;
    void worker.call("readSchema", { path: relatedPath, kind: relatedKind }).then(({ parameters }) => {
      if (active) setRelatedSearch({ path: relatedPath, entries: parameters.map(parameter => searchEntry(parameter, parseParameterHelp(parameter.description))) });
    }, () => {
      if (active) setRelatedSearch({ path: relatedPath, entries: null });
    });
    return () => { active = false; };
  }, [relatedKind, relatedPath, searching]);

  useEffect(() => {
    function jumpToSearch(event: KeyboardEvent) {
      if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      if (busy || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (view === "configuration") {
        parameterSearch.current?.focus();
        return;
      }
      setFocusSearch(true);
      setView("configuration");
    }
    window.addEventListener("keydown", jumpToSearch);
    return () => window.removeEventListener("keydown", jumpToSearch);
  }, [busy, view]);

  useLayoutEffect(() => {
    if (!focusSearch || view !== "configuration") return;
    parameterSearch.current?.focus();
    setFocusSearch(false);
  }, [focusSearch, view]);

  const schema = workspace?.schema;
  const editorSchema = view === "configuration" ? schema : undefined;
  const parameters = useMemo(() => new Map(editorSchema?.parameters.map((parameter) => [parameter.key, parameter])), [editorSchema]);
  const [helpCache] = useState(() => new WeakMap<Parameter, ParameterHelp>());
  const helpFor = useCallback((parameter: Parameter) => {
    let help = helpCache.get(parameter);
    if (!help) {
      help = parseParameterHelp(parameter.description);
      helpCache.set(parameter, help);
    }
    return help;
  }, [helpCache]);
  const searchIndex = useMemo(() => searching && editorSchema
    ? editorSchema.parameters.map(parameter => searchEntry(parameter, helpFor(parameter))) : [], [editorSchema, helpFor, searching]);
  const groups = useMemo(() => groupsFor(editorSchema?.groups ?? [], editorSchema?.parameters ?? []), [editorSchema]);
  const currentGroup = groups.find(({ name }) => name === group) ?? groups[0];
  const tokens = deferredSearch.split(/\s+/);
  const matches = ({ terms }: ReturnType<typeof searchEntry>) => tokens.every(token => terms.includes(token));
  const matched = searching ? searchIndex.filter(matches) : null;
  const relatedIndex = relatedSearch && relatedSearch.path === relatedPath ? relatedSearch.entries : undefined;
  const relatedMatches = relatedIndex?.filter(matches) ?? [];
  const relatedLabel = relatedKind === "motor" ? "Motor" : "Application";
  const changeCount = workspace?.changes.length ?? 0;
  const unmappedFields = Object.entries(workspace?.draft.unrecognized_xml ?? {});
  const draftChangeCount = changeCount + unmappedFields.length;
  const edited = useMemo(() => new Set(workspace?.changes.map(({ key }) => key)), [workspace?.changes]);
  const currentPath = localVersion ? schemaAsset(localVersion, kind) : null;

  function accept(next: OpenWorkspace, nextKind: ConfigKind, label: string) {
    setWorkspace(next);
    setKind(nextKind);
    setSource(label);
    setGroup("");
    setSearch("");
    setReview(false);
  }

  async function perform(task: (instance: WorkspaceWorker) => Promise<void>) {
    const instance = client.current;
    if (!instance) return;
    setBusy(true);
    setError("");
    setStatus("");
    try { await task(instance); }
    catch (error) { setError(message(error)); }
    finally { setBusy(false); }
  }

  function confirm(options: Confirmation) {
    if (pendingConfirmation.current) return Promise.resolve(false);
    setConfirmation(options);
    return new Promise<boolean>(resolve => { pendingConfirmation.current = resolve; });
  }

  function answerConfirmation(accepted: boolean) {
    const resolve = pendingConfirmation.current;
    pendingConfirmation.current = null;
    setConfirmation(null);
    resolve?.(accepted);
  }

  function canReplace() {
    return Boolean(currentPath) || draftChangeCount === 0 || confirm({
      title: "Replace this draft?",
      description: "The current draft has unsaved changes. Cancel and export XML if you want to keep a copy.",
      action: "Replace draft",
    });
  }

  async function openCatalog(nextVersion: string, nextKind: ConfigKind, parameter?: string) {
    if (!await canReplace()) return;
    await perform(async (instance) => {
      const path = schemaAsset(nextVersion, nextKind);
      const xml = await savedDraft(path).catch(() => undefined);
      const next = await instance.call("open", { kind: nextKind, path, xml });
      accept(next, nextKind, "Schema defaults");
      setVersion(nextVersion);
      setLocalVersion(nextVersion);
      setIsSimulatedSnapshot(false);
      if (parameter) setSearch(parameter);
    });
  }

  async function connect(route: Route, readSettings: boolean) {
    if (readSettings && !await canReplace()) return;
    await perform(async (instance) => {
      const previous = link.current;
      link.current = null;
      setConnected("");
      setConnectedIdentity(null);
      setCustomConfigs(0);
      setIsSimulatedSnapshot(false);
      setLiveSource("Virtual controller");
      setSampleInterval(100);
      // Start a browser chooser within the submit gesture. Native serial
      // needs the preceding connection to release its port first.
      const browserChooser = route.type === "web_serial" || route.type === "web_ble";
      const pending = browserChooser ? openLink(instance, route) : undefined;
      if (pending) void pending.catch(() => undefined);
      if (previous) await previous.close().catch(() => undefined);
      const nextLink = await (pending ?? openLink(instance, route));
      try {
        await selectDeviceLink(instance, nextLink, readSettings);
      } catch (error) {
        await nextLink.close().catch(() => undefined);
        throw error;
      }
    });
  }

  async function selectDeviceLink(instance: WorkspaceWorker, target: DeviceLink, readSettings: boolean) {
    const identity = await instance.call("identify", { payload: await readDevice(target, "firmware_version") });
    const targetVersion = identityVersion(identity);
    const isMotorController = identity.hardware_type === null || identity.hardware_type === 0;
    if (readSettings && isMotorController && versions.includes(targetVersion)) {
      const nextKind = kind === "custom" ? "motor" : kind;
      const configCommand = nextKind === "motor" ? "motor_config" : "application_config";
      const reply = await readDevice(target, configCommand);
      const next = await instance.call("open", { kind: nextKind, path: schemaAsset(targetVersion, nextKind), reply,
        simulated: target.simulated ? target.canId !== null : undefined });
      accept(next, nextKind, target.simulated ? "Virtual controller" : "Device snapshot");
      setVersion(targetVersion);
      setLocalVersion(null);
      setIsSimulatedSnapshot(target.simulated);
    } else {
      const identityLabel = identity.hardware_name + " · firmware " + targetVersion;
      setStatus(readSettings && isMotorController
        ? "Connected to " + identityLabel + ". The firmware has no bundled configuration schema."
        : "Connected to " + identityLabel + " for device tools.");
      setIsSimulatedSnapshot(false);
    }
    recordConnection(target, identity);
    setShowConnect(false);
  }

  function recordConnection(target: DeviceLink, identity: Identity) {
    if (link.current !== target) setConnectionGeneration(previous => previous + 1);
    link.current = target;
    const node = target.canId === null ? "" : " · CAN node " + target.canId;
    setLiveSource(target.source + " · " + identity.hardware_name + node + " · firmware " + identityVersion(identity));
    setSampleInterval(target.interval);
    setConnected(identity.hardware_name);
    setConnectedIdentity(identity);
    setCustomConfigs(identity.custom_configs ?? 0);
  }

  async function scanCanBus() {
    const instance = client.current;
    if (!instance) throw new Error("The workspace has closed");
    const direct = (link.current ?? simulatorLink(instance)).readAt("can_scan", null);
    return instance.call("canScan", { payload: await direct });
  }

  async function selectCanTarget(canId: number | null) {
    if (!await canReplace()) return;
    await perform(async instance => {
      const current = link.current ?? simulatorLink(instance);
      await selectDeviceLink(instance, { ...current, canId }, true);
      setView("configuration");
    });
  }

  async function readCustomConfig(index: number) {
    const current = link.current;
    if (!current || !await canReplace()) return;
    await perform(async (instance) => {
      const read = createFileReader();
      const bytes = await readCustomSchema(instance, read, index);
      const reply = await read({ custom_config: { index, defaults: false } });
      const next = await instance.call("open", { kind: "custom", bytes, reply, customIndex: index });
      accept(next, "custom", "Custom configuration " + String(index + 1));
      setLocalVersion(null);
      setIsSimulatedSnapshot(false);
    });
  }

  async function readMeasurement(command: ConfigCommand, parkSimulator = false) {
    const instance = client.current;
    if (!instance) throw new Error("The workspace has closed");
    const target = link.current;
    const previous = pendingMeasurement.current;
    // A view change can stop polling while its last read is still in flight.
    const next = (async () => {
      await previous?.catch(() => undefined);
      if (client.current !== instance || link.current !== target) throw new Error("The selected device changed during the read");
      const active = target ?? simulatorLink(instance);
      if (parkSimulator && active.simulated && !throttleRequests.current.has(active.canId ?? -1)) {
        return instance.call("simulatorRead", { command, canId: active.canId, park: true });
      }
      return readDevice(active, command);
    })();
    pendingMeasurement.current = next;
    try { return { instance, payload: await next }; }
    finally { if (pendingMeasurement.current === next) pendingMeasurement.current = null; }
  }

  function createFileReader() {
    const worker = client.current;
    const target = link.current;
    if (!worker) throw new Error("The workspace has closed");
    const device = target ?? simulatorLink(worker);
    return (command: ConfigCommand) => {
      if (client.current !== worker || link.current !== target) throw new Error("The selected device changed during the read");
      return readDevice(device, command);
    };
  }

  async function readBackupTargets<T>(capture: (instance: WorkspaceWorker, readAt: DeviceLink["readAt"], target: DeviceLink) => Promise<T>) {
    const instance = client.current;
    if (!instance || busy) throw new Error("Wait for the current operation before creating a backup.");
    const active = link.current;
    const target = active ?? simulatorLink(instance);
    const readAt: DeviceLink["readAt"] = (command, canId) => {
      if (client.current !== instance || link.current !== active) throw new Error("The selected device changed during backup.");
      return target.readAt(command, canId);
    };
    setBusy(true);
    try {
      await pendingMeasurement.current?.catch(() => undefined);
      return await capture(instance, readAt, target);
    } finally {
      setBusy(false);
    }
  }

  function backupFirmwareTarget(signal: AbortSignal) {
    return readBackupTargets((instance, readAt, target) =>
      captureFirmwareBackup(instance, command => readAt(command, target.canId), signal, liveSource, target.canId, connectedIdentity));
  }

  function backupCanTargets(signal: AbortSignal) {
    return readBackupTargets((instance, readAt, target) =>
      captureCanBackups(instance, readAt, signal, target.source, target.canId, connectedIdentity));
  }

  function createSimulatedFileWriter(): SimulatedDeviceWrite {
    const worker = client.current;
    const target = link.current;
    if (!worker || (target && (!target.simulated || target.canId !== null))) {
      throw new Error("Select the local virtual controller to manage its files");
    }
    return mutation => {
      if (client.current !== worker || link.current !== target) throw new Error("The selected device changed during the operation");
      return worker.call("simulatorFileMutation", mutation);
    };
  }

  async function readTelemetry() {
    const { instance, payload } = await readMeasurement("motor_telemetry");
    return instance.call("telemetry", { payload });
  }

  const legacyDashboard = Boolean(connectedIdentity && (connectedIdentity.major < 3
    || connectedIdentity.major === 3 && connectedIdentity.minor < 47));
  const motorConnected = connectedIdentity?.hardware_type == null || connectedIdentity.hardware_type === 0;
  const simulatedDashboard = link.current?.simulated ?? true;
  const virtualCan = link.current?.canId ?? null;
  const parkedDashboard = simulatedDashboard && virtualThrottle[virtualCan ?? -1] === undefined;

  async function readDashboard() {
    const { instance, payload } = await readMeasurement(legacyDashboard ? "motor_telemetry" : "setup_telemetry", parkedDashboard);
    return instance.call("dashboardTelemetry", { payload, legacy: legacyDashboard });
  }

  async function changeVirtualThrottle(percent: number | null) {
    const instance = client.current;
    if (!instance || (link.current && !link.current.simulated)) throw new Error("Virtual throttle requires the simulator");
    const canId = link.current?.canId ?? null;
    const key = canId ?? -1;
    const request = (throttleRequests.current.get(key) ?? 0) + 1;
    throttleRequests.current.set(key, request);
    setVirtualThrottle(previous => ({ ...previous, [key]: percent }));
    try { await instance.call("simulatorThrottle", { canId, percent }); }
    catch (reason) {
      if (throttleRequests.current.get(key) === request) {
        if (virtualThrottle[key] === undefined) throttleRequests.current.delete(key);
        setVirtualThrottle(previous => ({ ...previous, [key]: virtualThrottle[key] }));
      }
      throw reason;
    }
  }

  function wizardSession() {
    const instance = client.current;
    const session = motorSetup.current;
    if (!instance || !session || session.connection !== link.current) {
      throw new Error("The selected connection changed. Return to Connection and read the motor settings again.");
    }
    return { instance, session };
  }

  async function readWizardTarget() {
    const instance = client.current;
    if (!instance) throw new Error("The workspace has closed");
    const connection = link.current;
    const target = connection ?? simulatorLink(instance);
    setBusy(true);
    try {
      const identityReply = await readDevice(target, "firmware_version");
      const identity = await instance.call("identify", { payload: identityReply });
      if (identity.hardware_type != null && identity.hardware_type !== 0) throw new Error("Choose a motor controller for this wizard.");
      const version = identityVersion(identity);
      if (!versions.includes(version)) throw new Error("Studio has no bundled motor schema for firmware " + version + ".");
      const reply = await readDevice(target, "motor_config");
      const path = schemaAsset(version, "motor");
      const geometry = await instance.call("readMotorSetup", { path, reply });
      if (link.current !== connection) throw new Error("The selected connection changed during the read.");
      motorSetup.current = { connection, target, identity, identityReply, path, reply };
      return { label: identity.hardware_name + (target.canId === null ? "" : " · CAN node " + target.canId), version, simulated: target.simulated, geometry };
    } finally { setBusy(false); }
  }

  async function detectWizardMotor() {
    const { instance, session } = wizardSession();
    if (!session.target.simulated) throw new Error("Virtual detection requires a simulated controller.");
    return instance.call("simulatorMotorMeasurements", { canId: session.target.canId });
  }

  async function previewWizardMotor(input: NewMotorSetup) {
    const { instance, session } = wizardSession();
    return instance.call("previewMotorSetup", { path: session.path, reply: session.reply, input });
  }

  async function openWizardReview(input: NewMotorSetup) {
    if (!await canReplace()) return;
    const { instance, session } = wizardSession();
    setBusy(true);
    try {
      const identityReply = await readDevice(session.target, "firmware_version");
      if (!identicalReply(identityReply, session.identityReply)) {
        throw new Error("The controller identity changed during setup. Read the current controller from step one.");
      }
      const latest = await readDevice(session.target, "motor_config");
      if (!identicalReply(latest, session.reply)) {
        throw new Error("The motor settings changed during setup. Read the current settings from step one.");
      }
      const next = await instance.call("open", { kind: "motor", path: session.path, reply: latest,
        simulated: session.target.simulated ? session.target.canId !== null : undefined, motorSetup: input });
      accept(next, "motor", session.target.simulated ? "Virtual controller" : "Device snapshot");
      recordConnection(session.target, session.identity);
      setVersion(identityVersion(session.identity));
      setLocalVersion(null);
      setIsSimulatedSnapshot(session.target.simulated);
      setReview(true);
      setShowSetup(false);
      setView("configuration");
    } finally { setBusy(false); }
  }

  async function readDiagnostics(kind: DiagnosticKind) {
    const { instance, payload } = await readMeasurement({ diagnostics: kind });
    return instance.call("diagnostics", { payload });
  }

  async function applyDraft(next: Draft) {
    setWorkspace((previous) => previous ? { ...previous, ...next } : previous);
    if (currentPath) {
      const hasDraft = next.changes.length || Object.keys(next.draft.unrecognized_xml).length;
      await saveDraft(currentPath, hasDraft ? next.xml : undefined).catch(() => setError("Local draft storage is unavailable. Export XML to keep a copy."));
    }
  }

  function setupStageMessage(calculator: SetupInput["kind"]) {
    if (busy) return "Wait for the current operation to finish.";
    if (kind !== "motor") return "Open a motor configuration to review these settings in a draft.";
    const keys = calculator === "battery" ? ["l_battery_cut_start", "l_battery_cut_end"]
      : ["si_motor_poles", "si_gear_ratio", "si_wheel_diameter"];
    if (keys.some(key => !workspace?.schema.wire_order.includes(key))) return "Firmware " + version + " does not expose all of these settings.";
    return null;
  }

  async function stageSetup(input: SetupInput) {
    if (setupStageMessage(input.kind)) return;
    await perform(async instance => reviewStagedDraft(await instance.call("stageSetup", input)));
  }

  function mappingStageMessage(input: InputMapping["kind"], secondary: boolean) {
    if (busy) return "Wait for the current operation to finish.";
    if (kind !== "application") return "Select Application in Configuration before starting a capture you want to add to a draft.";
    const keys = input === "ppm" ? ["app_ppm_conf.pulse_start", "app_ppm_conf.pulse_end", "app_ppm_conf.pulse_center"]
      : ["app_adc_conf.voltage_start", "app_adc_conf.voltage_end", "app_adc_conf.voltage_center"];
    if (secondary) keys.push("app_adc_conf.voltage2_start", "app_adc_conf.voltage2_end");
    if (keys.some(key => !workspace?.schema.wire_order.includes(key))) return "Firmware " + version + " does not expose all of these settings.";
    return null;
  }

  async function stageMapping(input: InputMapping) {
    if (mappingStageMessage(input.kind, input.kind === "adc" && input.second_channel !== null)) return;
    await perform(async instance => reviewStagedDraft(await instance.call("stageInputMapping", input)));
  }

  async function reviewStagedDraft(next: Draft) {
    await applyDraft(next);
    setSearch("");
    setReview(true);
    setView("configuration");
    window.scrollTo({ top: 0 });
  }

  async function commit(key: string, value: string) {
    const instance = client.current;
    if (!instance) throw new Error("The workspace has closed");
    await applyDraft(await instance.call("edit", { key, value }));
  }

  async function readFile(file: File | undefined, customSchema: boolean) {
    if (!file || (customSchema && !await canReplace())) return;
    await perform(async (instance) => {
      if (file.size > 2 * 1024 * 1024) throw new Error("Choose a configuration file smaller than 2 MiB");
      if (customSchema) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        accept(await instance.call("open", { kind: "custom", bytes }), "custom", file.name);
        setLocalVersion(null);
        setIsSimulatedSnapshot(false);
      } else {
        const xml = await file.text();
        await applyDraft(await instance.call("importXml", { xml }));
        setStatus("XML settings added to the draft.");
      }
    });
  }

  async function showBackups() {
    await perform(async () => {
      setBackups(await savedBackups());
      setProfiles(null);
    });
  }

  async function showProfiles() {
    await perform(async () => {
      setProfiles(await savedProfiles());
      setBackups(null);
    });
  }

  async function saveProfile(target: { name: string } | { id: number }) {
    if (!workspace || kind === "custom") return false;
    let saved = false;
    await perform(async instance => {
      const xml = await instance.call("exportXml", undefined);
      await saveProfileConfiguration(target, version, kind, { xml, signature: workspace.schema.signature });
      saved = true;
      setProfiles(await savedProfiles());
      setStatus("Vehicle profile saved on this device.");
    });
    return saved;
  }

  async function loadProfile(profile: VehicleProfile, nextKind: ProfileKind) {
    const settings = profile.configurations[nextKind];
    if (!settings) return;
    const useCurrent = workspace?.schema.signature === settings.signature && kind === nextKind && version === profile.version;
    if (draftChangeCount > 0 && (useCurrent || !currentPath) && !await confirm({
      title: "Replace the current draft?",
      description: "Open “" + profile.name + "” as your working draft. Cancel and export XML if you want to keep your current edits.",
      action: "Use profile",
    })) return;
    await perform(async instance => {
      if (useCurrent) {
        await applyDraft(await instance.call("replaceDraft", { xml: settings.xml }));
      } else {
        const path = schemaAsset(profile.version, nextKind);
        const next = await instance.call("open", { kind: nextKind, path, xml: settings.xml, expectedSignature: settings.signature });
        accept(next, nextKind, "Vehicle profile · " + profile.name);
        setVersion(profile.version);
        setLocalVersion(null);
        setIsSimulatedSnapshot(false);
      }
      setProfiles(null);
      setReview(true);
      setStatus("Vehicle profile loaded for review.");
    });
  }

  async function removeProfile(profile: VehicleProfile) {
    if (!await confirm({
      title: "Delete vehicle profile?",
      description: "This removes “" + profile.name + "” and all settings saved in it from this device.",
      action: "Delete profile",
    })) return;
    await perform(async () => {
      await deleteProfile(profile.id);
      setProfiles(await savedProfiles());
      setStatus("Vehicle profile deleted.");
    });
  }

  async function storeBackup(xml: string) {
    if (!workspace || kind === "custom") throw new Error("Export XML to back up a custom schema");
    await saveBackup({ version, kind, xml, created: Date.now(), signature: workspace.schema.signature,
      source: connected && source !== "Schema defaults" ? connected : source });
    if (backups) setBackups(await savedBackups());
  }

  async function saveSnapshot() {
    await perform(async (instance) => {
      await storeBackup(await instance.call("snapshot", undefined));
      setStatus("Backup saved on this device.");
    });
  }

  async function restoreBackup(backup: Backup) {
    if (!await canReplace()) return;
    await perform(async (instance) => {
      if (workspace?.schema.signature === backup.signature && version === backup.version && kind === backup.kind) {
        await applyDraft(await instance.call("importXml", { xml: backup.xml }));
      } else {
        const path = schemaAsset(backup.version, backup.kind);
        const snapshot = await instance.call("open", { kind: backup.kind, path, xml: backup.xml, expectedSignature: backup.signature });
        accept(snapshot, backup.kind, "Restored backup");
        setVersion(backup.version);
        setLocalVersion(backup.version);
        setIsSimulatedSnapshot(false);
        await saveDraft(path, snapshot.xml);
      }
      setBackups(null);
      setReview(true);
      setStatus("Backup restored as a draft.");
    });
  }

  async function restoreCustomBackup(backup: FirmwareBackup, index: number) {
    if (!await canReplace()) return;
    await perform(async instance => {
      const slot = backup.configurations.find(entry => entry.kind === "custom" && entry.customIndex === index);
      if (!slot?.schema) throw new Error("The backup does not contain this custom schema.");
      const snapshot = await instance.call("open", { kind: "custom", bytes: slot.schema, reply: slot.reply,
        customIndex: index, expectedSignature: slot.signature });
      accept(snapshot, "custom", `Restored custom slot ${index + 1}`);
      setVersion(identityVersion(backup.identity));
      setLocalVersion(null);
      setIsSimulatedSnapshot(false);
      setBackups(null);
      setStatus("Custom settings restored as a draft.");
    });
  }

  async function restoreLegacyBackup(xml: string) {
    await perform(async instance => {
      await applyDraft(await instance.call("importXml", { xml }));
      setBackups(null);
      setSearch("");
      setReview(true);
      setStatus("VESC Tool backup recovered into the draft.");
    });
  }

  async function applyToSimulator() {
    await perform(async (instance) => {
      const { revision, xml } = await instance.call("prepareSimulatedWrite", undefined);
      await storeBackup(xml);
      await applyDraft(await instance.call("applySimulatedWrite", { revision }));
      setStatus("Virtual controller acknowledged the write and readback matched.");
    });
  }

  async function exportFile() {
    await perform(async (instance) => {
      const xml = await instance.call("exportXml", undefined);
      const url = URL.createObjectURL(new Blob([xml], { type: "application/xml" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = kind === "custom" ? "custom-configuration.xml" : kind + "-" + version + ".xml";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus("Configuration XML exported.");
    });
  }

  async function resetDraft() {
    if (!await confirm({
      title: "Reset this draft?",
      description: "Discard the draft edits and restore the starting configuration. Cancel and export XML to keep your edits.",
      action: "Discard edits",
    })) return;
    await perform(async instance => {
      await applyDraft(await instance.call("reset", undefined));
      setStatus("Draft reset to its starting values.");
    });
  }

  function showGroup(name: string) {
    setGroup(name);
    setSearch("");
    setReview(false);
  }

  function jumpToParameterSection(index: number) {
    const section = document.getElementById("configuration-section-" + index);
    if (!(section instanceof HTMLDetailsElement)) return;
    section.open = true;
    section.querySelector("summary")?.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start" });
  }

  function fields(items: GroupItem[]) {
    return items.map(({ type, value }, index) => {
      if (type === "separator") {
        return <div key={index} className="border-b border-border bg-muted/50 px-4 py-2 text-xs font-medium text-muted-foreground sm:px-5">{value}</div>;
      }
      const parameter = parameters.get(value);
      return parameter && <ParameterField key={parameter.key} parameter={parameter} value={workspace?.draft.values[value]} changed={edited.has(value)}
        catalog={kind !== "custom"} help={helpFor(parameter)} disabled={busy} onCommit={commit} />;
    });
  }

  const errorMessage = error ? <div role="alert" className="m-4 rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null;
  const dialogFeedback = <>
    {errorMessage}
    <NoticeToast message={status} onDismiss={dismissNotice} inDialog />
  </>;

  return (
    <StudioShell view={view} ready={!busy && Boolean(workspace)} connected={connected} simulated={link.current?.simulated ?? false}
      connectionOpen={showConnect} setupOpen={showSetup} onSetup={() => setShowSetup(true)} onNavigate={next => {
        setShowConnect(false);
        setView(next);
      }} onConnect={() => setShowConnect(open => !open)}>
        {!dialogOpen ? <>{errorMessage}<NoticeToast message={status} onDismiss={dismissNotice} /></> : null}
        {showSetup ? <DeviceSetupPanel key={"setup-" + connectionGeneration} source={liveSource} ready={!busy && Boolean(workspace)}
          onConnect={() => setShowConnect(true)} onClose={() => {
            motorSetup.current = null;
            setShowSetup(false);
          }} readTarget={readWizardTarget} detect={detectWizardMotor} preview={previewWizardMotor} openReview={openWizardReview} /> : null}
        {showConnect ? <Modal title="Connect" description="Choose a controller connection or use the simulator." closeLabel="Close connection panel"
          onClose={() => setShowConnect(false)} busy={busy}>
          {dialogFeedback}
          <ConnectionPanel host={hostPlatform} busy={busy} onConnect={connect} />
        </Modal> : null}
        <div hidden={view !== "dashboard"}>
          <DashboardPanel key={connectionGeneration} source={liveSource} interval={Math.max(sampleInterval, preferences.dashboardInterval)} read={readDashboard}
            enabled={view === "dashboard" && !busy && !showConnect && !showSetup && motorConnected} legacy={legacyDashboard}
            parked={parkedDashboard}
            units={preferences.speedUnits} onUnitsChange={speedUnits => changePreferences({ ...preferences, speedUnits })}
            virtualThrottle={parkedDashboard ? 0 : virtualThrottle[virtualCan ?? -1] ?? null}
            setVirtualThrottle={simulatedDashboard ? changeVirtualThrottle : undefined} />
        </div>
        {view === "dashboard" ? null
          : view === "settings" ? <PreferencesPanel preferences={preferences} onChange={changePreferences} storageWarning={storageWarning} />
          : view === "setup" ? client.current ? <SetupPanel worker={client.current} stageMessage={setupStageMessage} onStage={stageSetup} />
            : <p role="status">Loading setup calculators…</p>
          : view === "telemetry" ? <TelemetryPanel key={"telemetry-" + connectionGeneration} read={readTelemetry}
          source={liveSource} interval={sampleInterval} suspended={showSetup || showConnect || busy} />
          : view === "diagnostics" ? <DiagnosticsPanel key={"diagnostics-" + connectionGeneration} read={readDiagnostics} source={liveSource} suspended={showSetup || showConnect || busy}
            mappingMessage={mappingStageMessage} onStageMapping={stageMapping} />
          : view === "firmware" ? <div className="space-y-5">
            <FirmwarePanel worker={client.current} />
            <FirmwareBackupPanel key={connectionGeneration} source={liveSource} ready={!busy && Boolean(client.current)}
              capture={backupFirmwareTarget} captureCan={backupCanTargets} worker={client.current} />
          </div>
          : view === "logs" ? <LogPanel worker={client.current} pendingFile={deviceLog} onConsume={consumeDeviceLog} />
          : view === "can" ? <CanBusPanel source={liveSource} activeNode={link.current?.canId ?? null} busy={busy} onScan={scanCanBus} onSelect={selectCanTarget} />
          : view === "device-files" ? <DeviceFilesPanel key={liveSource} worker={client.current} source={liveSource}
            createReader={createFileReader} createWriter={simulatedDashboard && virtualCan === null ? createSimulatedFileWriter : undefined}
            onAnalyze={file => { setDeviceLog(file); setView("logs"); }} />
          : view === "lisp" ? <LispPanel key={"lisp-" + connectionGeneration} worker={client.current} source={liveSource}
            supported={!connectedIdentity || connectedIdentity.major >= 6} createReader={createFileReader} />
          : view === "packages" ? <div className="space-y-5">
            <PackagePanel worker={client.current} />
            <DeviceQmlPanel key={connectionGeneration} worker={client.current} source={liveSource}
              modes={connectedIdentity ? connectedIdentity.qml_modes : [1, 2]} createReader={createFileReader} />
          </div> : <>
        <div className="mb-5">
          <WorkspaceHeading title="Configuration" description="Edit settings, compare your draft with its starting values and verify changes in the simulator." actionsClassName="ml-auto">
            <DraftToolsPopover>{close => <div className="grid gap-1">
              <DescribedButton description="Load a saved baseline as a draft." variant="ghost" disabled={busy || !workspace} onClick={() => { close(); void showBackups(); }}><DatabaseBackup aria-hidden="true" />Backups</DescribedButton>
              <DescribedButton description="Group saved motor and application settings by vehicle." variant="ghost" disabled={busy || !workspace} onClick={() => { close(); void showProfiles(); }}><SlidersHorizontal aria-hidden="true" />Profiles</DescribedButton>
              <DescribedButton description="Merge a local file into this draft. Unlisted values stay as they are." variant="ghost" disabled={busy || !workspace} onClick={() => { close(); configurationFile.current?.click(); }}><ArrowUpFromLine aria-hidden="true" />Import XML</DescribedButton>
              <DescribedButton description="Download the draft and its edits." variant="ghost" disabled={busy || !workspace} onClick={() => { close(); void exportFile(); }}><ArrowDownToLine aria-hidden="true" />Export XML</DescribedButton>
              <DescribedButton description="Inspect the fields in a local schema file." variant="ghost" disabled={busy} onClick={() => { close(); schemaFile.current?.click(); }}><FileCode2 aria-hidden="true" />Open schema</DescribedButton>
            </div>}</DraftToolsPopover>
          </WorkspaceHeading>
        </div>

        <input ref={configurationFile} className="hidden" type="file" accept=".xml" aria-label="Import XML file"
          onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void readFile(file, false); }} />
        <input ref={schemaFile} className="hidden" type="file" accept=".xml,.qz" aria-label="Open custom schema file"
          onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void readFile(file, true); }} />

        {backups ? <Modal title="Local backups" description="Select a saved baseline to load into a draft." closeLabel="Close backups"
          onClose={() => setBackups(null)} busy={busy}>
          {dialogFeedback}
          {client.current ? <LegacyBackupsPanel worker={client.current} kind={kind}
            schema={kind === "custom" ? source : `${kind === "motor" ? "Motor" : "Application"} · ${version}`} busy={busy} onImport={restoreLegacyBackup} /> : null}
          <BackupsPanel backups={backups} busy={busy} onRestore={backup => void restoreBackup(backup)}
            onRestoreCustom={(backup, index) => void restoreCustomBackup(backup, index)} />
        </Modal> : null}
        {profiles ? <Modal title="Vehicle profiles" description="Save and compare local vehicle setups. To save a different configuration type, switch it in Configuration first."
          closeLabel="Close profiles" onClose={() => setProfiles(null)} busy={busy}>
          {dialogFeedback}
          <ProfilesPanel profiles={profiles} kind={kind === "custom" ? null : kind} version={version} busy={busy}
            onSave={saveProfile} onLoad={(profile, nextKind) => void loadProfile(profile, nextKind)} onDelete={profile => void removeProfile(profile)} />
        </Modal> : null}

        <section className="studio-config-controls" aria-label="Configuration workspace">
          <div className="studio-config-modes">
            <h2 className="studio-kicker">Configuration type</h2>
            <div className="grid grid-cols-2 gap-2.5" aria-label="Configuration type" role="group">
              {CONTROLS.map(({ id, label, description }) => (
                <button key={id} type="button" className="studio-config-mode" aria-label={label} aria-describedby={id + "-mode-help"}
                  aria-pressed={kind === id} disabled={busy || !workspace} onClick={() => void openCatalog(version, id)}>
                  <span className="block text-base font-semibold">{label}</span>
                  <span id={id + "-mode-help"} className="mt-1 block text-xs leading-relaxed text-muted-foreground">{description}</span>
                </button>
              ))}
            </div>
            {kind === "custom" ? <p className="text-xs text-muted-foreground">Editing a custom configuration.</p> : null}
            {customConfigs > 0 ? <div className="space-y-1.5 border-t border-border pt-3">
              <label className="grid gap-1 text-sm font-medium">Custom device configuration
                <Select aria-describedby="device-schema-help" className="w-fit max-w-full"
                  value="" disabled={busy} onChange={(event) => void readCustomConfig(Number(event.currentTarget.value))}>
                  <option value="" disabled>Read custom config</option>
                  {Array.from({ length: customConfigs }, (_, index) => <option key={index} value={index}>Custom config {index + 1}</option>)}
                </Select>
              </label>
              <ControlHelp id="device-schema-help">Read the selected configuration slot and its schema from the connected device.</ControlHelp>
            </div> : null}
          </div>
          <div className="studio-config-schema">
            <div className="space-y-1.5">
              <label className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium" htmlFor="firmware-schema">
                Firmware schema
                <Select id="firmware-schema" className="w-fit max-w-full"
                  aria-describedby="firmware-schema-help" value={kind === "custom" ? "" : version} disabled={busy || !workspace}
                  onChange={(event) => void openCatalog(event.currentTarget.value, kind === "custom" ? "motor" : kind)}>
                  {!versions.length ? <option value={DEFAULT_VERSION}>{DEFAULT_VERSION}</option> : null}
                  {kind === "custom" ? <option value="" disabled>Custom</option> : null}
                  {versions.map((item) => <option key={item} value={item}>{item}</option>)}
                </Select>
              </label>
              <ControlHelp id="firmware-schema-help">Changing the version opens an offline workspace with that firmware’s settings. Use your hardware ratings to establish safe operating limits.</ControlHelp>
            </div>
            {schema ? <dl aria-label="Configuration source" className="space-y-1.5 border-t border-border pt-3 text-xs">
              <div className="flex flex-wrap justify-between gap-x-3"><dt className="text-muted-foreground">Source</dt><dd className="break-all font-medium">{source}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Wire signature</dt><dd className="tabular-nums">{schema.signature.toString(16).padStart(8, "0").toUpperCase()}</dd></div>
              {connected ? <div className="flex flex-wrap justify-between gap-x-3"><dt className="text-muted-foreground">Hardware</dt><dd className="break-all font-medium">{connected}</dd></div> : null}
            </dl> : null}
          </div>
        </section>

        {workspace ? (
          <section aria-label="Configuration values" className="min-w-0">
            <div className="studio-config-actions">
              <div className="relative min-w-0 space-y-1.5">
                <Search aria-hidden="true" size={16} className="pointer-events-none absolute left-3 top-3.5 text-muted-foreground md:top-2.5" />
                <Input ref={parameterSearch} type="search" aria-label="Search parameters" aria-keyshortcuts="Control+K Meta+K"
                  placeholder="Search parameters" className="bg-card pl-9 md:pr-18"
                  aria-describedby="parameter-search-help" value={search} disabled={busy} onChange={(event) => { setSearch(event.currentTarget.value); setReview(false); }} />
                <kbd aria-hidden="true" className="pointer-events-none absolute top-1.5 right-2 hidden rounded-lg border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground md:block">Ctrl / ⌘ K</kbd>
                <ControlHelp id="parameter-search-help">Search by name, parameter ID or description across the current firmware schemas.</ControlHelp>
              </div>
              <DescribedButton description="Compare your draft with its starting configuration." variant={review ? "secondary" : "default"} onClick={() => setReview(!review)} aria-pressed={review}>
                Review changes <span className="min-w-5 rounded-lg border border-current/20 px-1 text-center text-xs">{draftChangeCount}</span>
              </DescribedButton>
            </div>

            <div className="mb-4 space-y-1.5 border-b border-border pb-3 md:hidden">
              <label className="grid gap-1.5 text-sm font-medium">Parameter group
                <Select className="w-full"
                  value={currentGroup?.name ?? ""} aria-describedby="mobile-group-help"
                  onChange={event => showGroup(event.currentTarget.value)}>
                  {groups.map(({ name }) => <option key={name}>{name}</option>)}
                </Select>
              </label>
              <ControlHelp id="mobile-group-help">Jump to a category of settings in this configuration.</ControlHelp>
            </div>
            <nav aria-label="Parameter groups" className="studio-parameter-groups mb-5">
              <span className="studio-kicker">Parameter groups</span>
              <div>
                {groups.map(({ name }) => (
                  <button type="button" key={name} onClick={() => showGroup(name)}
                    aria-current={currentGroup?.name === name && !matched && !review ? "true" : undefined}>{name}</button>
                ))}
              </div>
            </nav>

            {review ? (
              <div className="rounded-lg border border-border bg-card">
                <div className="space-y-3 border-b border-border px-4 py-3 sm:px-5">
                  <h2 className="text-sm font-semibold">Change review</h2>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <DescribedButton description="Save the starting configuration to local backups." variant="outline" size="sm" disabled={kind === "custom" || busy} onClick={() => void saveSnapshot()}>Back up baseline</DescribedButton>
                    <DescribedButton description="Discard the current edits and restore the starting values after confirmation." variant="outline" size="sm" disabled={!draftChangeCount || busy}
                      onClick={() => void resetDraft()}>Reset draft</DescribedButton>
                    {isSimulatedSnapshot ? <DescribedButton description="Save a backup, apply the draft to the virtual controller and verify the settings by reading them back." size="sm" disabled={!changeCount || Boolean(unmappedFields.length) || busy} onClick={() => void applyToSimulator()}>Write to simulator</DescribedButton> : null}
                  </div>
                </div>
                {unmappedFields.length ? <div className="border-b border-border px-4 py-3 text-sm sm:px-5">
                  <p className="font-medium">Fields outside the active schema</p>
                  <p className="mt-1 text-muted-foreground">These imported fields are preserved in XML exports. Applying the draft requires a schema that defines them.</p>
                  <dl className="mt-2 space-y-1">
                    {unmappedFields.map(([key, value]) => <div key={key} className="flex flex-wrap gap-x-3 break-all text-xs">
                      <dt className="font-medium">{key}</dt>
                      <dd className="whitespace-pre-wrap text-muted-foreground">{value || "Empty"}</dd>
                    </div>)}
                  </dl>
                </div> : null}
                {!changeCount ? <p className="px-4 py-5 text-sm text-muted-foreground sm:px-5">No parameter changes.</p> : (
                  <ul>
                    {workspace.changes.map(({ key, before, after }) => {
                      const checks = kind === "custom" ? undefined : parameterGuidance(key)?.checks;
                      const parameter = parameters.get(key);
                      return (
                        <li key={key} className="space-y-2 border-b border-border px-4 py-3 text-sm last:border-0 sm:px-5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium">{parameter?.label ?? key}</span>
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <span className="sr-only">Starting value</span>
                              <span className="break-all text-muted-foreground">{formattedValue(parameter, before)}</span>
                              <ArrowRight size={15} aria-hidden="true" />
                              <span className="sr-only">Draft value</span>
                              <span className="break-all">{formattedValue(parameter, after)}</span>
                            </div>
                          </div>
                          <ParameterDescription help={parameter && helpFor(parameter)} compact
                            selected={after?.type === "choice" ? parameter?.options[after.value] : undefined} />
                          {checks ? <div className="studio-option-note"><p className="font-semibold">Before changing</p><p className="studio-prose">{checks}</p></div> : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : matched ? (
              <section className="rounded-lg border border-border bg-card" aria-label="Search results">
                <h2 className="border-b border-border px-4 py-3 text-sm font-semibold sm:px-5">Search results</h2>
                {matched.length ? <div className="studio-parameter-list">{fields(matched.map(({ key }) => ({ type: "parameter", value: key })))}</div> : null}
                {relatedMatches.length ? <ul>
                  {relatedMatches.map(({ key, label, help }) => <li key={key} className="border-b border-border px-4 py-3 last:border-0 sm:px-5">
                    <DescribedButton description={helpExcerpt(help) || missingParameterDescription} className="h-auto min-h-8 whitespace-normal text-left" variant="ghost" size="sm" disabled={busy}
                      onClick={() => void openCatalog(version, relatedKind, key)}>
                      <span className="text-muted-foreground">{relatedLabel}</span> {label} <ArrowRight aria-hidden="true" />
                    </DescribedButton>
                  </li>)}
                </ul> : null}
                {!matched.length && !relatedMatches.length ? <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">
                  {relatedPath && relatedIndex === undefined ? "Searching both schemas…" : "No parameters match your search."}
                </p> : null}
                {relatedIndex === null ? <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">{relatedLabel} schema is unavailable.</p> : null}
              </section>
            ) : (
              <div key={currentGroup?.name} className="space-y-3">
                {currentGroup && currentGroup.subgroups.length > 1 ? <nav aria-label={currentGroup.name + " parameter sections"}
                  className="flex flex-wrap items-center gap-1.5">
                  {currentGroup.subgroups.map((subgroup, index) => (
                    <Button key={index} type="button" size="sm" variant="outline" aria-controls={"configuration-section-" + index}
                      onClick={() => jumpToParameterSection(index)}>{subgroup.name || currentGroup.name}</Button>
                  ))}
                </nav> : null}
                {currentGroup?.subgroups.map((subgroup, index) => (
                  <Accordion key={index} id={"configuration-section-" + index} title={subgroup.name || currentGroup.name} open={index === 0}
                    detail={subgroup.items.filter(item => item.type === "parameter").length + " settings"}
                    className="rounded-lg border border-border bg-card">
                    <div className="studio-parameter-list border-t border-border">{fields(subgroup.items)}</div>
                  </Accordion>
                ))}
              </div>
            )}
          </section>
        ) : busy ? <p role="status" className="p-5 text-sm text-muted-foreground">Loading configuration workspace…</p> : null}
        </>}
        {confirmation ? <Modal title={confirmation.title} description={confirmation.description} compact onClose={() => answerConfirmation(false)}>
          <div className="grid gap-2 p-4 sm:grid-cols-2 sm:px-5">
            <DescribedButton description="Return to the current workspace." variant="outline"
              onClick={() => answerConfirmation(false)}>Cancel</DescribedButton>
            <DescribedButton description="Confirm this change to local data." variant="destructive"
              onClick={() => answerConfirmation(true)}>{confirmation.action}</DescribedButton>
          </div>
        </Modal> : null}
    </StudioShell>
  );
}

function groupsFor(groups: Group[], parameters: Parameter[]): Group[] {
  const grouped = new Set(groups.flatMap(({ subgroups }) => subgroups.flatMap(({ items }) => items
    .filter(({ type }) => type === "parameter").map(({ value }) => value))));
  const extra: GroupItem[] = parameters.filter(({ key }) => !grouped.has(key)).map(({ key }) => ({ type: "parameter", value: key }));
  return extra.length ? [...groups, { name: groups.length ? "Ungrouped" : "Parameters", subgroups: [{ name: "Parameters", items: extra }] }] : groups;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
