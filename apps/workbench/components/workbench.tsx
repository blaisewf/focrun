"use client";

import { Select } from "@/components/ui/select";
import { WorkspaceHeading } from "@/components/workspace-heading";
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, DatabaseBackup, FileCode2, OctagonAlert, Search, SlidersHorizontal, Unplug } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { BackupsPanel } from "@/components/backups-panel";
import { CanBusPanel, type LiveCanEntry } from "@/components/can-bus-panel";
import { ConnectionPanel } from "@/components/connection-panel";
import { DashboardPanel } from "@/components/dashboard-panel";
import { DeviceFilesPanel } from "@/components/device-files-panel";
import { DeviceQmlPanel } from "@/components/device-qml-panel";
import { DeviceSetupPanel } from "@/components/device-setup-panel";
import { DiagnosticsPanel } from "@/components/diagnostics-panel";
import { FirmwareBackupPanel } from "@/components/firmware-backup-panel";
import { FirmwarePanel } from "@/components/firmware-panel";
import { LegacyBackupsPanel } from "@/components/legacy-backups-panel";
import { LispPanel } from "@/components/lisp-panel";
import { LogPanel } from "@/components/log-panel";
import { PackagePanel } from "@/components/package-panel";
import { PreferencesPanel } from "@/components/preferences-panel";
import { ProfilesPanel } from "@/components/profiles-panel";
import { SetupPanel } from "@/components/setup-panel";
import { TelemetryPanel } from "@/components/telemetry-panel";
import { TerminalPanel } from "@/components/terminal-panel";
import { ControlHelp, DescribedButton } from "@/components/control-help";
import { detectHostPlatform, openLink, readDevice, simulatorLink, type DeviceLink, type HostPlatform, type Route } from "@/lib/device-link";
import {
  calibrateDeviceImu, captureDeviceSamples, detectDeviceApplyAllFoc, detectDeviceEncoder, detectDeviceHall,
  detectDeviceMotorFoc, eraseDeviceCode, flashDeviceFirmware, flashSwdImage, forwardCanFrame, mutateDeviceFile,
  readSwdMemory, runSwdAction, sendDeviceControl, setDeviceLispRunning, startDeviceNrfPairing,
  uploadDeviceCode, uploadDeviceFile, writeDeviceConfiguration,
} from "@/lib/device-ops";
import type { QmlCommandInvocation } from "@/lib/qml-runtime";
import { ParameterField } from "@/components/parameter-field";
import { ParameterDescription } from "@/components/parameter-description";
import { StudioShell, type StudioView } from "@/components/studio-shell";
import { Accordion } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { DraftToolsPopover } from "@/components/ui/popover";
import { NoticeToast } from "@/components/ui/toast";
import { captureCanBackups, captureFirmwareBackup, type FirmwareBackup } from "@/lib/firmware-backup";
import { readCustomSchema } from "@/lib/read-custom-schema";
import { missingParameterDescription, parameterGuidance } from "@/lib/parameter-guidance";
import { helpExcerpt, parseParameterHelp, type ParameterHelp } from "@/lib/parameter-help";
import { defaultPreferences, readPreferences, writePreferences, type Preferences } from "@/lib/preferences";
import { deleteProfile, savedBackups, savedDraft, savedProfiles, saveBackup, saveDraft, saveProfileConfiguration, type Backup, type ProfileKind, type VehicleProfile } from "@/lib/drafts";
import { publicUrl } from "@/lib/public-url";
import { formattedValue, identityVersion, schemaAsset, WorkspaceWorker, type ConfigCommand, type ConfigKind, type ControlCommand, type DashboardTelemetry, type DiagnosticKind, type Draft, type FirmwareFormat, type FirmwareTransferMode, type Group, type GroupItem, type Identity, type InputMapping, type NewMotorSetup, type OpenWorkspace, type Parameter, type SetupInput, type SwdActionKind } from "@/lib/workspace";

const DEFAULT_VERSION = "8.00";
const CONTROLS = [
  { id: "motor", label: "Motor", description: "Motor behavior, current and voltage limits, and position sensors." },
  { id: "application", label: "Application", description: "Control inputs, communication, CAN addressing and timeout behavior." },
] as const;
type Confirmation = { title: string; description: string; action: string };
type MotorSetupSession = {
  connection: DeviceLink;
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
  const [liveSource, setLiveSource] = useState("Not connected");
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
  const [isDeviceSnapshot, setIsDeviceSnapshot] = useState(false);
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [profiles, setProfiles] = useState<VehicleProfile[] | null>(null);
  const [status, setStatus] = useState("");
  const dismissNotice = useCallback(() => setStatus(""), []);
  const [source, setSource] = useState("Schema defaults");
  const [connected, setConnected] = useState("");
  const [connectedIdentity, setConnectedIdentity] = useState<Identity | null>(null);
  const [connectionGeneration, setConnectionGeneration] = useState(0);
  const [liveVitals, setLiveVitals] = useState<DashboardTelemetry | null>(null);
  const [terminalStream, setTerminalStream] = useState<{ id: number; time: string; text: string }[]>([]);
  const [lispStream, setLispStream] = useState<{ id: number; time: string; text: string }[]>([]);
  const [liveCanFrames, setLiveCanFrames] = useState<LiveCanEntry[]>([]);
  const streamSeq = useRef(1);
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
  const isConnected = Boolean(connected && link.current);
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
          void navigator.serviceWorker.register(publicUrl("/offline-worker.js")).catch(() => undefined);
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
        const sortedVersions = available.sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
        setVersions(sortedVersions);
        setWorkspace(initial);

        // Automated integration test bench (only enabled via explicit URL query parameter, never shown in release UI).
        if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("testbench") === "1") {
          const bench = simulatorLink(instance, null);
          const identity = await instance.call("identify", { payload: await readDevice(bench, "firmware_version") });
          if (disposed) return;
          const benchVersion = identityVersion(identity);
          if (sortedVersions.includes(benchVersion)) {
            const reply = await readDevice(bench, "motor_config");
            const opened = await instance.call("open", { kind: "motor", path: schemaAsset(benchVersion, "motor"), reply });
            if (disposed) return;
            setWorkspace(opened);
            setKind("motor");
            setSource("Device snapshot");
            setVersion(benchVersion);
            setLocalVersion(null);
            setIsDeviceSnapshot(true);
          }
          link.current = bench;
          setConnectionGeneration(previous => previous + 1);
          setLiveSource(`${bench.source} · ${identity.hardware_name} · firmware ${benchVersion}`);
          setSampleInterval(bench.interval);
          setConnected(identity.hardware_name);
          setConnectedIdentity(identity);
          setCustomConfigs(identity.custom_configs ?? 0);
        }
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
  const parameters = useMemo(() => new Map(schema?.parameters.map((parameter) => [parameter.key, parameter])), [schema]);
  const [helpCache] = useState(() => new WeakMap<Parameter, ParameterHelp>());
  const helpFor = useCallback((parameter: Parameter) => {
    let help = helpCache.get(parameter);
    if (!help) {
      help = parseParameterHelp(parameter.description);
      helpCache.set(parameter, help);
    }
    return help;
  }, [helpCache]);
  const searchIndex = useMemo(() => searching && schema
    ? schema.parameters.map(parameter => searchEntry(parameter, helpFor(parameter))) : [], [schema, helpFor, searching]);
  const groups = useMemo(() => groupsFor(schema?.groups ?? [], schema?.parameters ?? []), [schema]);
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
  const baselineByKey = useMemo(() => new Map(workspace?.changes.map(({ key, before }) => [key, before])), [workspace?.changes]);
  const currentPath = localVersion ? schemaAsset(localVersion, kind) : null;

  useEffect(() => {
    const active = link.current;
    const instance = client.current;
    if (!active?.subscribe || !instance) return;
    return active.subscribe((frame) => {
      const cmd = frame[0];
      const time = new Date().toLocaleTimeString();
      if (cmd === 21) {
        void instance.call("decodePrint", { payload: frame }).then((text) => {
          if (text) setTerminalStream(prev => [...prev.slice(-199), { id: streamSeq.current++, time, text }]);
        }, () => undefined);
      } else if (cmd === 135) {
        void instance.call("decodeLispPrint", { payload: frame }).then((text) => {
          if (text) setLispStream(prev => [...prev.slice(-199), { id: streamSeq.current++, time, text }]);
        }, () => undefined);
      } else if (cmd === 85) {
        void instance.call("decodeCanFwdFrame", { payload: frame }).then((decoded) => {
          if (decoded) {
            setLiveCanFrames(prev => [{ seq: streamSeq.current++, time, ...decoded }, ...prev].slice(0, 200));
          }
        }, () => undefined);
      }
    });
  }, [connectionGeneration]);

  function requireActiveLink() {
    const instance = client.current;
    const active = link.current;
    if (!instance) throw new Error("Workspace is not initialized.");
    if (!active) throw new Error("Connect a controller first.");
    return { instance, active };
  }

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
      setIsDeviceSnapshot(false);
      if (parameter) setSearch(parameter);
    });
  }

  async function disconnect() {
    await perform(async () => {
      const previous = link.current;
      link.current = null;
      motorSetup.current = null;
      setConnected("");
      setConnectedIdentity(null);
      setCustomConfigs(0);
      setIsDeviceSnapshot(false);
      setLiveSource("Not connected");
      setSampleInterval(100);
      setConnectionGeneration(previousGen => previousGen + 1);
      if (previous) await previous.close().catch(() => undefined);
      setStatus("Controller disconnected.");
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
      setIsDeviceSnapshot(false);
      setLiveSource("Not connected");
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

  async function autoconnect(ports: string[], baudRate: number) {
    if (!await canReplace()) return;
    await perform(async (instance) => {
      if (!ports.length) throw new Error("No serial ports detected. Connect your VESC over USB and click Refresh.");
      const previous = link.current;
      link.current = null;
      setConnected("");
      setConnectedIdentity(null);
      setCustomConfigs(0);
      setIsDeviceSnapshot(false);
      setLiveSource("Not connected");
      if (previous) await previous.close().catch(() => undefined);

      let lastError: unknown = null;
      for (const port of ports) {
        let candidate: DeviceLink | null = null;
        try {
          candidate = await openLink(instance, { type: "native_serial", path: port, baudRate, canId: null });
          await selectDeviceLink(instance, candidate, true);
          return;
        } catch (reason) {
          lastError = reason;
          if (candidate) await candidate.close().catch(() => undefined);
        }
      }
      throw new Error(`No VESC controller responded on ${ports.length} serial ${ports.length === 1 ? "port" : "ports"}${lastError instanceof Error ? ` (${lastError.message})` : ""}.`);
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
      const next = await instance.call("open", { kind: nextKind, path: schemaAsset(targetVersion, nextKind), reply });
      accept(next, nextKind, "Device snapshot");
      setVersion(targetVersion);
      setLocalVersion(null);
      setIsDeviceSnapshot(true);
    } else {
      const identityLabel = identity.hardware_name + " · firmware " + targetVersion;
      setStatus(readSettings && isMotorController
        ? "Connected to " + identityLabel + ". The firmware has no bundled configuration schema."
        : "Connected to " + identityLabel + " for device tools.");
      setIsDeviceSnapshot(false);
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
    const { instance, active } = requireActiveLink();
    const reply = await active.readAt("can_scan", null);
    return instance.call("canScan", { payload: reply });
  }

  async function selectCanTarget(canId: number | null) {
    if (!await canReplace()) return;
    await perform(async instance => {
      const current = link.current;
      if (!current) throw new Error("Connect a controller first.");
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
      setIsDeviceSnapshot(true);
    });
  }

  async function readFromController(nextKind: "motor" | "application") {
    const current = link.current;
    if (!current || !connectedIdentity) {
      await openCatalog(version, nextKind);
      return;
    }
    if (!await canReplace()) return;
    const targetVersion = identityVersion(connectedIdentity);
    const isMotorController = connectedIdentity.hardware_type === null || connectedIdentity.hardware_type === 0;
    if (!isMotorController || !versions.includes(targetVersion)) {
      await openCatalog(version, nextKind);
      return;
    }
    await perform(async (instance) => {
      const configCommand = nextKind === "motor" ? "motor_config" : "application_config";
      const reply = await readDevice(current, configCommand);
      const next = await instance.call("open", { kind: nextKind, path: schemaAsset(targetVersion, nextKind), reply });
      accept(next, nextKind, "Device snapshot");
      setVersion(targetVersion);
      setLocalVersion(null);
      setIsDeviceSnapshot(true);
    });
  }

  async function readMeasurement(command: ConfigCommand) {
    const instance = client.current;
    const target = link.current;
    if (!instance) throw new Error("The workspace has closed");
    if (!target) throw new Error("Connect a controller first.");
    const previous = pendingMeasurement.current;
    const next = (async () => {
      await previous?.catch(() => undefined);
      if (client.current !== instance || link.current !== target) throw new Error("The selected device changed during the read");
      return readDevice(target, command);
    })();
    pendingMeasurement.current = next;
    try { return { instance, payload: await next }; }
    finally { if (pendingMeasurement.current === next) pendingMeasurement.current = null; }
  }

  function createFileReader() {
    const worker = client.current;
    const target = link.current;
    if (!worker) throw new Error("The workspace has closed");
    if (!target) throw new Error("Connect a controller first.");
    return (command: ConfigCommand) => {
      if (client.current !== worker || link.current !== target) throw new Error("The selected device changed during the read");
      return readDevice(target, command);
    };
  }

  async function readBackupTargets<T>(capture: (instance: WorkspaceWorker, readAt: DeviceLink["readAt"], target: DeviceLink) => Promise<T>) {
    const instance = client.current;
    const active = link.current;
    if (!instance || busy) throw new Error("Wait for the current operation before creating a backup.");
    if (!active) throw new Error("Connect a controller before creating a backup.");
    const readAt: DeviceLink["readAt"] = (command, canId) => {
      if (client.current !== instance || link.current !== active) throw new Error("The selected device changed during backup.");
      return active.readAt(command, canId);
    };
    setBusy(true);
    try {
      await pendingMeasurement.current?.catch(() => undefined);
      return await capture(instance, readAt, active);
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

  async function readTelemetry() {
    const { instance, payload } = await readMeasurement("motor_telemetry");
    return instance.call("telemetry", { payload });
  }

  const legacyDashboard = Boolean(connectedIdentity && (connectedIdentity.major < 3
    || connectedIdentity.major === 3 && connectedIdentity.minor < 47));
  const motorConnected = connectedIdentity?.hardware_type == null || connectedIdentity.hardware_type === 0;

  async function readDashboard() {
    const { instance, payload } = await readMeasurement(legacyDashboard ? "motor_telemetry" : "setup_telemetry");
    return instance.call("dashboardTelemetry", { payload, legacy: legacyDashboard });
  }

  function wizardSession() {
    const instance = client.current;
    const session = motorSetup.current;
    if (!instance || !session || session.connection !== link.current) {
      throw new Error("The selected connection changed. Connect and read the motor settings again.");
    }
    return { instance, session };
  }

  async function readWizardTarget() {
    const { instance, active } = requireActiveLink();
    setBusy(true);
    try {
      const identityReply = await readDevice(active, "firmware_version");
      const identity = await instance.call("identify", { payload: identityReply });
      if (identity.hardware_type != null && identity.hardware_type !== 0) throw new Error("Choose a motor controller for this wizard.");
      const version = identityVersion(identity);
      if (!versions.includes(version)) throw new Error("Studio has no bundled motor schema for firmware " + version + ".");
      const reply = await readDevice(active, "motor_config");
      const path = schemaAsset(version, "motor");
      const geometry = await instance.call("readMotorSetup", { path, reply });
      if (link.current !== active) throw new Error("The selected connection changed during the read.");
      motorSetup.current = { connection: active, identity, identityReply, path, reply };
      return { label: identity.hardware_name + (active.canId === null ? "" : " · CAN node " + active.canId), version, simulated: false, geometry };
    } finally { setBusy(false); }
  }

  async function detectWizardMotor(options: { currentA: number; erpmPerSec: number; duty: number }) {
    const { instance, session } = wizardSession();
    return detectDeviceMotorFoc(instance, session.connection, options);
  }

  async function detectWizardHall(currentA: number) {
    const { instance, session } = wizardSession();
    return detectDeviceHall(instance, session.connection, currentA);
  }

  async function detectWizardEncoder(currentA: number) {
    const { instance, session } = wizardSession();
    return detectDeviceEncoder(instance, session.connection, currentA);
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
      const identityReply = await readDevice(session.connection, "firmware_version");
      if (!identicalReply(identityReply, session.identityReply)) {
        throw new Error("The controller identity changed during setup. Read the current controller from step one.");
      }
      const latest = await readDevice(session.connection, "motor_config");
      if (!identicalReply(latest, session.reply)) {
        throw new Error("The motor settings changed during setup. Read the current settings from step one.");
      }
      const next = await instance.call("open", { kind: "motor", path: session.path, reply: latest, motorSetup: input });
      accept(next, "motor", "Device snapshot");
      recordConnection(session.connection, session.identity);
      setVersion(identityVersion(session.identity));
      setLocalVersion(null);
      setIsDeviceSnapshot(true);
      setReview(true);
      setShowSetup(false);
      setView("configuration");
    } finally { setBusy(false); }
  }

  async function readDiagnostics(kind: DiagnosticKind) {
    const { instance, payload } = await readMeasurement({ diagnostics: kind });
    return instance.call("diagnostics", { payload });
  }

  async function sendTerminal(command: string) {
    const { instance, payload } = await readMeasurement({ terminal: { command, sync: true } });
    return instance.call("terminalPrint", { payload });
  }

  async function readLispStats() {
    const { instance, payload } = await readMeasurement({ lisp_stats: { all: true } });
    return instance.call("lispStats", { payload });
  }

  async function runLispRepl(expression: string) {
    const { instance, payload } = await readMeasurement({ lisp_repl: { expression } });
    return instance.call("lispPrint", { payload });
  }

  async function handleDeviceControl(command: ControlCommand) {
    const { instance, active } = requireActiveLink();
    await sendDeviceControl(instance, active, command);
  }

  async function handleImuCalibrate(yawDeg: number) {
    const { instance, active } = requireActiveLink();
    return calibrateDeviceImu(instance, active, yawDeg);
  }

  async function handleCaptureSamples(mode: number, count: number, decimation: number) {
    const { instance, active } = requireActiveLink();
    return captureDeviceSamples(instance, active, mode, count, decimation);
  }

  async function handleNrfPair(timeoutMs: number) {
    const { instance, active } = requireActiveLink();
    return startDeviceNrfPairing(instance, active, timeoutMs);
  }

  async function handleForwardCanFrame(id: number, extended: boolean, data: number[]) {
    const { instance, active } = requireActiveLink();
    await forwardCanFrame(instance, active, id, extended, data);
  }

  async function handleFirmwareFlash(
    input: Uint8Array,
    format: FirmwareFormat,
    signal: AbortSignal,
    onProgress: (written: number, total: number, phase: string) => void,
    mode: FirmwareTransferMode = "single_application",
  ) {
    const { instance, active } = requireActiveLink();
    return flashDeviceFirmware(instance, active, input, format, signal, onProgress, mode);
  }

  async function handleSwdAction(action: SwdActionKind) {
    const { instance, active } = requireActiveLink();
    return runSwdAction(instance, active, action);
  }

  async function handleSwdReadMemory(address: number, length: number) {
    const { instance, active } = requireActiveLink();
    return readSwdMemory(instance, active, address, length);
  }

  async function handleSwdFlash(
    baseAddress: number,
    bytes: Uint8Array,
    signal: AbortSignal,
    onProgress: (written: number, total: number) => void,
  ) {
    const { instance, active } = requireActiveLink();
    return flashSwdImage(instance, active, baseAddress, bytes, signal, onProgress);
  }

  async function handleDetectAllCanFoc(params: {
    detectCan: boolean;
    maxPowerLossW: number;
    minCurrentInA: number;
    maxCurrentInA: number;
    openloopRpm: number;
    slErpm: number;
  }) {
    const { instance, active } = requireActiveLink();
    return detectDeviceApplyAllFoc(instance, active, params);
  }

  async function handleSpinDirectionTest(duty: number) {
    const { instance, active } = requireActiveLink();
    await sendDeviceControl(instance, active, { kind: "duty", duty });
  }

  async function handleStopMotor() {
    const { instance, active } = requireActiveLink();
    await sendDeviceControl(instance, active, { kind: "current", current_a: 0 });
  }

  async function handleInvertDirection() {
    const instance = client.current;
    if (!instance || !workspace) throw new Error("Open a motor configuration first.");
    const current = workspace.draft.values["m_invert_direction"];
    const nextVal = current?.type === "boolean" ? !current.value : true;
    await applyDraft(await instance.call("edit", { key: "m_invert_direction", value: nextVal ? "true" : "false" }));
  }

  async function handleQmlAction(action: QmlCommandInvocation): Promise<string | void> {
    if (action.kind === "terminal") return sendTerminal(action.command);
    if (action.kind === "lisp_repl") return runLispRepl(action.expression);
    if (action.kind === "duty") {
      await handleDeviceControl({ kind: "duty", duty: action.value });
      return `Set duty ${(action.value * 100).toFixed(1)}%`;
    }
    if (action.kind === "current") {
      await handleDeviceControl({ kind: "current", current_a: action.value });
      return `Set current ${action.value.toFixed(1)} A`;
    }
    if (action.kind === "status") {
      setStatus(action.message);
      return action.message;
    }
  }

  async function handleLispUpload(lispSource: string) {
    const { instance, active } = requireActiveLink();
    await uploadDeviceCode(instance, active, { target: "lisp", source: lispSource });
  }

  async function handleLispErase() {
    const { instance, active } = requireActiveLink();
    await eraseDeviceCode(instance, active, "lisp");
  }

  async function handleLispSetRunning(running: boolean) {
    const { instance, active } = requireActiveLink();
    return setDeviceLispRunning(instance, active, running);
  }

  async function handleQmlUpload(qmlSource: string, fullscreen: boolean) {
    const { instance, active } = requireActiveLink();
    await uploadDeviceCode(instance, active, { target: "qml", source: qmlSource, fullscreen });
  }

  async function handleQmlErase() {
    const { instance, active } = requireActiveLink();
    await eraseDeviceCode(instance, active, "qml");
  }

  async function handlePackageInstall(payload: { lispBytes?: Uint8Array; qmlSource?: string; qmlFullscreen?: boolean }) {
    const { instance, active } = requireActiveLink();
    if (payload.lispBytes?.length) {
      await uploadDeviceCode(instance, active, { target: "lisp_raw", bytes: payload.lispBytes });
    }
    if (payload.qmlSource) {
      await uploadDeviceCode(instance, active, { target: "qml", source: payload.qmlSource, fullscreen: payload.qmlFullscreen });
    }
  }

  async function handleSdMkdir(path: string) {
    const { instance, active } = requireActiveLink();
    await mutateDeviceFile(instance, active, { type: "mkdir", path });
  }

  async function handleSdRemove(path: string) {
    const { instance, active } = requireActiveLink();
    await mutateDeviceFile(instance, active, { type: "remove", path });
  }

  async function handleSdUpload(path: string, file: File, signal: AbortSignal, onProgress: (written: number) => void) {
    const { instance, active } = requireActiveLink();
    await uploadDeviceFile(instance, active, path, file, signal, onProgress);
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
        setIsDeviceSnapshot(false);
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
        setIsDeviceSnapshot(false);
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
        setIsDeviceSnapshot(false);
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
      setIsDeviceSnapshot(false);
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

  async function writeToController() {
    await perform(async (instance) => {
      const active = link.current;
      if (!active) throw new Error("Connect a controller before writing settings.");
      await pendingMeasurement.current?.catch(() => undefined);
      const next = await writeDeviceConfiguration(instance, active, kind === "custom" ? undefined : storeBackup);
      await applyDraft(next);
      if (next.clamped && next.clamped.length > 0) {
        const names = next.clamped.map(c => c.key).join(", ");
        setStatus(`Controller accepted the write and clamped ${next.clamped.length} parameter${next.clamped.length === 1 ? "" : "s"} to hardware bounds (${names}).`);
      } else {
        setStatus("Controller acknowledged the write and readback verified.");
      }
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
      return parameter && <ParameterField key={parameter.key} parameter={parameter} value={workspace?.draft.values[value]}
        baselineValue={baselineByKey.get(value)} changed={edited.has(value)}
        catalog={kind !== "custom"} help={helpFor(parameter)} disabled={busy} onCommit={commit} />;
    });
  }

  const errorMessage = error ? <div role="alert" className="m-4 rounded-lg border border-border bg-card px-4 py-3 text-sm text-destructive">{error}</div> : null;
  const dialogFeedback = <>
    {errorMessage}
    <NoticeToast message={status} onDismiss={dismissNotice} inDialog />
  </>;

  const hardwareStrip = isConnected ? (
    <div role="region" aria-label="Connected controller status" className="studio-hardware-strip">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="size-2 shrink-0 rounded-full bg-[var(--success)]" aria-hidden="true" />
        <strong className="truncate font-medium text-foreground">{connected}</strong>
        <span className="hidden text-muted-foreground sm:inline">·</span>
        <span className="hidden truncate text-muted-foreground sm:inline">{liveSource}</span>
        <button type="button" onClick={() => setView("can")}
          className="rounded-lg border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground">
          {link.current?.canId != null ? `CAN ${link.current.canId}` : "Direct"}
        </button>
      </div>
      <div className="studio-hardware-vitals">
        {liveVitals ? (
          <>
            {liveVitals.input_voltage_v != null ? <span className="font-mono text-foreground">{liveVitals.input_voltage_v.toFixed(1)} V</span> : null}
            {liveVitals.fet_temperature_c != null ? (
              <span className={liveVitals.fet_temperature_c >= 85 ? "font-mono text-destructive" : liveVitals.fet_temperature_c >= 70 ? "font-mono text-[var(--warning)]" : "font-mono text-muted-foreground"}>
                {liveVitals.fet_temperature_c.toFixed(0)} °C FET
              </span>
            ) : null}
            {liveVitals.input_current_a != null ? (
              <span className={liveVitals.input_current_a < -0.2 ? "font-mono text-[var(--success)]" : "font-mono text-muted-foreground"}>
                {liveVitals.input_current_a.toFixed(1)} A
              </span>
            ) : null}
            {liveVitals.fault_code ? (
              <span className="rounded-lg border border-destructive/40 bg-destructive/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-destructive">
                Fault {liveVitals.fault_code}
              </span>
            ) : (
              <span className="hidden text-muted-foreground md:inline">No fault</span>
            )}
          </>
        ) : null}
        <Button type="button" variant="destructive" size="sm" aria-label="Global E-Stop" className="h-7 px-2.5 text-xs"
          onClick={() => void handleDeviceControl({ kind: "emergency_stop", duration_ms: 5000 }).then(() => setStatus("Emergency stop sent (5 s lockout)."), e => setError(message(e)))}>
          <OctagonAlert className="size-3.5" aria-hidden="true" />E-Stop
        </Button>
        <Button type="button" variant="outline" size="icon-xs" aria-label="Disconnect controller" title="Disconnect" onClick={() => void disconnect()}>
          <Unplug className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <StudioShell view={view} ready={!busy && Boolean(workspace)} connected={connected} draftChangeCount={draftChangeCount} hardwareStrip={hardwareStrip}
      connectionOpen={showConnect} setupOpen={showSetup} onSetup={() => setShowSetup(true)}
      onQuickSearch={() => {
        setShowConnect(false);
        setReview(false);
        if (view === "configuration") parameterSearch.current?.focus();
        else { setFocusSearch(true); setView("configuration"); }
      }}
      onNavigate={next => { setShowConnect(false); setView(next); }}
      onConnect={() => setShowConnect(open => !open)}
      onDisconnect={() => void disconnect()}>
        {!dialogOpen ? <>{errorMessage}<NoticeToast message={status} onDismiss={dismissNotice} /></> : null}
        {showSetup ? <DeviceSetupPanel key={"setup-" + connectionGeneration} connected={isConnected} source={liveSource} ready={!busy && Boolean(workspace)}
          onConnect={() => setShowConnect(true)} onClose={() => {
            motorSetup.current = null;
            setShowSetup(false);
          }} readTarget={readWizardTarget} detect={detectWizardMotor} detectAllCanFoc={handleDetectAllCanFoc}
          detectHall={detectWizardHall} detectEncoder={detectWizardEncoder}
          spinDirectionTest={handleSpinDirectionTest} stopMotor={handleStopMotor} invertDirection={handleInvertDirection}
          preview={previewWizardMotor} openReview={openWizardReview} /> : null}
        {showConnect ? <Modal title="Connect controller" description="Connect over USB serial, Bluetooth LE, or TCP/UDP." closeLabel="Close connection panel"
          onClose={() => setShowConnect(false)} busy={busy}>
          {dialogFeedback}
          <ConnectionPanel host={hostPlatform} connected={connected} busy={busy} onConnect={connect}
            onDisconnect={disconnect} onAutoconnect={hostPlatform === "desktop" ? autoconnect : undefined} />
        </Modal> : null}
        <div hidden={view !== "dashboard"}>
          <DashboardPanel key={connectionGeneration} connected={isConnected} source={liveSource}
            interval={Math.max(sampleInterval, preferences.dashboardInterval)} read={readDashboard}
            enabled={view === "dashboard" && !busy && !showConnect && !showSetup && motorConnected} legacy={legacyDashboard}
            units={preferences.speedUnits} onUnitsChange={speedUnits => changePreferences({ ...preferences, speedUnits })}
            onConnect={() => setShowConnect(true)} onSetup={() => setShowSetup(true)} onNavigate={setView}
            onSample={setLiveVitals} />
        </div>
        {view === "dashboard" ? null
          : view === "settings" ? <PreferencesPanel preferences={preferences} onChange={changePreferences} storageWarning={storageWarning} />
          : view === "setup" ? client.current ? <SetupPanel worker={client.current} connected={isConnected} stageMessage={setupStageMessage}
              onStage={stageSetup} onNrfPair={handleNrfPair} />
            : <p role="status">Loading setup calculators…</p>
          : view === "telemetry" ? <TelemetryPanel key={"telemetry-" + connectionGeneration} connected={isConnected} read={readTelemetry}
            source={liveSource} interval={sampleInterval} suspended={showSetup || showConnect || busy}
            worker={client.current} onSendControl={handleDeviceControl} onCaptureSamples={handleCaptureSamples} />
          : view === "diagnostics" ? <DiagnosticsPanel key={"diagnostics-" + connectionGeneration} connected={isConnected} read={readDiagnostics}
            source={liveSource} suspended={showSetup || showConnect || busy}
            onSendControl={handleDeviceControl} onCalibrateImu={handleImuCalibrate}
            mappingMessage={mappingStageMessage} onStageMapping={stageMapping} />
          : view === "terminal" ? <TerminalPanel key={"terminal-" + connectionGeneration} connected={isConnected} source={liveSource} busy={busy} onSend={sendTerminal} streamLines={terminalStream} />
          : view === "firmware" ? <div className="space-y-5">
            <FirmwarePanel worker={client.current} connected={isConnected} source={liveSource}
              connectedHardware={connectedIdentity?.hardware_name ?? null}
              onFlash={handleFirmwareFlash} onSwdAction={handleSwdAction}
              onSwdReadMemory={handleSwdReadMemory} onSwdFlash={handleSwdFlash} />
            <FirmwareBackupPanel key={connectionGeneration} source={liveSource} ready={!busy && Boolean(client.current)} connected={isConnected}
              capture={backupFirmwareTarget} captureCan={backupCanTargets} worker={client.current} />
          </div>
          : view === "logs" ? <LogPanel worker={client.current} pendingFile={deviceLog} onConsume={consumeDeviceLog} />
          : view === "can" ? <CanBusPanel worker={client.current} connected={isConnected} source={liveSource} activeNode={link.current?.canId ?? null}
            busy={busy} onScan={scanCanBus} onSelect={selectCanTarget} onForwardFrame={handleForwardCanFrame}
            liveFrames={liveCanFrames} onClearLiveFrames={() => setLiveCanFrames([])} />
          : view === "device-files" ? <DeviceFilesPanel key={liveSource} worker={client.current} connected={isConnected} source={liveSource}
            createReader={createFileReader} onMkdir={handleSdMkdir} onRemove={handleSdRemove} onUpload={handleSdUpload}
            onAnalyze={file => { setDeviceLog(file); setView("logs"); }} />
          : view === "lisp" ? <LispPanel key={"lisp-" + connectionGeneration} worker={client.current} connected={isConnected} source={liveSource}
            supported={!connectedIdentity || connectedIdentity.major >= 6}
            createReader={createFileReader} onUpload={handleLispUpload} onErase={handleLispErase} onSetRunning={handleLispSetRunning}
            onStats={readLispStats} onRepl={runLispRepl} streamLines={lispStream} />
          : view === "packages" ? <div className="space-y-5">
            <PackagePanel worker={client.current} connected={isConnected} source={liveSource} onInstall={handlePackageInstall}
              qmlTelemetry={{ hardware: connectedIdentity?.hardware_name, firmware: connectedIdentity ? identityVersion(connectedIdentity) : undefined }}
              onQmlAction={handleQmlAction} />
            <DeviceQmlPanel key={connectionGeneration} worker={client.current} connected={isConnected} source={liveSource}
              modes={connectedIdentity?.qml_modes ?? null} createReader={createFileReader}
              onUpload={handleQmlUpload} onErase={handleQmlErase}
              qmlTelemetry={{ hardware: connectedIdentity?.hardware_name, firmware: connectedIdentity ? identityVersion(connectedIdentity) : undefined }}
              onQmlAction={handleQmlAction} />
          </div> : <>
        <div className="mb-5">
          <WorkspaceHeading title="Configuration" description="Edit motor, application, and custom settings, review every diff, and verify writes with readback." actionsClassName="ml-auto">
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
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Configuration type" role="group">
              {CONTROLS.map(({ id, label, description }) => (
                <button key={id} type="button" className="studio-config-mode" aria-label={label} title={description}
                  aria-pressed={kind === id} disabled={busy || !workspace} onClick={() => void readFromController(id)}>
                  {label}
                </button>
              ))}
              {customConfigs > 0 ? (
                <Select aria-label="Custom device configuration" className="w-fit max-w-full"
                  value="" disabled={busy} onChange={(event) => void readCustomConfig(Number(event.currentTarget.value))}>
                  <option value="" disabled>Custom slot…</option>
                  {Array.from({ length: customConfigs }, (_, index) => <option key={index} value={index}>Custom config {index + 1}</option>)}
                </Select>
              ) : null}
            </div>
            {kind === "custom" ? <span className="rounded-lg border border-border bg-background px-2 py-1 text-xs text-muted-foreground">Custom schema</span> : null}
          </div>
          <div className="studio-config-schema">
            <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground" htmlFor="firmware-schema">
              Firmware schema
              <Select id="firmware-schema" className="w-fit max-w-full"
                value={kind === "custom" ? "" : version} disabled={busy || !workspace}
                onChange={(event) => void openCatalog(event.currentTarget.value, kind === "custom" ? "motor" : kind)}>
                {!versions.length ? <option value={DEFAULT_VERSION}>{DEFAULT_VERSION}</option> : null}
                {kind === "custom" ? <option value="" disabled>Custom</option> : null}
                {versions.map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>
            </label>
            {schema ? (
              <span aria-label="Configuration source" className="inline-flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                <span>{source}</span>
                <span aria-hidden="true">·</span>
                <span>0x{schema.signature.toString(16).padStart(8, "0").toUpperCase()}</span>
              </span>
            ) : null}
          </div>
        </section>

        {workspace ? (
          <section aria-label="Configuration values" className="min-w-0">
            <div className="studio-config-actions">
              <div className="relative min-w-0 space-y-1.5">
                <Search aria-hidden="true" size={16} className="pointer-events-none absolute left-3 top-2.5 text-muted-foreground" />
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
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-5">
                  <h2 className="text-sm font-semibold">Change review</h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <DescribedButton description="Save the starting configuration to local backups." variant="outline" size="sm" disabled={kind === "custom" || busy} onClick={() => void saveSnapshot()}>Back up baseline</DescribedButton>
                    <DescribedButton description="Discard the current edits and restore the starting values after confirmation." variant="outline" size="sm" disabled={!draftChangeCount || busy}
                      onClick={() => void resetDraft()}>Reset draft</DescribedButton>
                    {isConnected && isDeviceSnapshot ? (
                      <DescribedButton description="Verify the controller baseline, save an automatic local backup, write changes, and verify byte-for-byte readback." size="sm"
                        disabled={!changeCount || Boolean(unmappedFields.length) || busy} onClick={() => void writeToController()}>Write to controller</DescribedButton>
                    ) : null}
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
                    <DescribedButton description={helpExcerpt(help) || missingParameterDescription} className="h-auto min-h-9 whitespace-normal text-left" variant="ghost" disabled={busy}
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
            {draftChangeCount > 0 && !review ? (
              <div role="region" aria-label="Staged configuration changes" className="studio-draft-bar">
                <div className="flex min-w-0 items-center gap-2.5 text-sm">
                  <span className="size-2 shrink-0 rounded-full bg-[var(--warning)]" aria-hidden="true" />
                  <span className="font-medium text-foreground">
                    {draftChangeCount} staged {draftChangeCount === 1 ? "change" : "changes"} in draft
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" onClick={() => { setReview(true); window.scrollTo({ top: 0 }); }}>
                    Open diff &amp; write
                  </Button>
                </div>
              </div>
            ) : null}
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
