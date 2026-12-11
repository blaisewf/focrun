import init, { CustomSchemaReceiver, DeviceCode, DeviceDirectory, DeviceFile, LegacyBackupFile, LogFile, PackageFile, Simulator, Workspace, WireExchange, calculate_setup, can_scan_json, diagnostics_json, firmware_json, lisp_source_json, qml_source, telemetry_json, inspect_firmware, stage_firmware, simulate_firmware } from "./wasm/controller_wasm.js";

let wasm;
const asset = path => new URL(path, import.meta.url);

export function createWorkspaceRuntime() {
  let simulator;
  let workspace;
  let logFile;
  let packageFile;
  const customReceivers = new Map();
  let nextCustomReceiver = 0;
  let revision = 0;
  let simulated;
  let queue = Promise.resolve();
  const exchanges = new Map();
  let nextExchange = 0;
  const fileOperations = new Map();
  let nextFileOperation = 0;
  const legacyArchives = new Map();
  let nextLegacyArchive = 0;
  const state = (current = workspace) => ({ ...JSON.parse(current.state_json()), xml: current.export_xml() });

  async function bundledSchema(path) {
    if (!/^\d+\.\d{2}\/parameters_(mcconf|appconf)\.xml\.qz$/.test(path)) {
      throw new Error("The requested firmware schema is unavailable");
    }
    const response = await fetch(asset("schemas/" + path));
    if (!response.ok) throw new Error("Could not load that firmware schema");
    return new Uint8Array(await response.arrayBuffer());
  }

  async function handle(type, params) {
    await (wasm ??= init());
    switch (type) {
      case "catalog": {
        const response = await fetch(asset("schemas/manifest.json"));
        if (!response.ok) throw new Error("Could not load the bundled firmware schemas");
        return response.json();
      }
      case "readSchema": {
        const candidate = new Workspace(await bundledSchema(params.path), params.kind);
        try {
          return JSON.parse(candidate.schema_json());
        } finally {
          candidate.free();
        }
      }
      case "decodeBackupConfig": {
        const candidate = new Workspace(params.bytes ?? await bundledSchema(params.path), params.kind);
        try {
          if (params.customIndex !== undefined) candidate.use_custom_config(params.reply, params.customIndex);
          else candidate.use_wire_config(params.reply, false);
          return { signature: candidate.schema_signature(), xml: candidate.export_xml() };
        } finally {
          candidate.free();
        }
      }
      case "open": {
        const bytes = params.bytes ?? await bundledSchema(params.path);
        const candidate = new Workspace(bytes, params.kind);
        try {
          if (params.reply) {
            if (params.customIndex !== undefined) candidate.use_custom_config(params.reply, params.customIndex);
            else candidate.use_wire_config(params.reply, false);
          }
          if (params.xml) candidate.import_xml(params.xml);
          if (params.motorSetup) candidate.stage_new_motor(JSON.stringify(params.motorSetup));
          const schema = JSON.parse(candidate.schema_json());
          if (params.expectedSignature !== undefined && params.expectedSignature !== schema.signature) {
            throw new Error("This configuration does not match the firmware schema signature");
          }
          const draft = state(candidate);
          workspace?.free();
          workspace = candidate;
          revision += 1;
          simulated = params.simulated;
          return { schema, ...draft };
        } catch (error) {
          candidate.free();
          throw error;
        }
      }
      case "edit":
        workspace.edit(params.key, params.value);
        revision += 1;
        return state();
      case "calculateSetup":
        return JSON.parse(calculate_setup(JSON.stringify(params)));
      case "stageSetup":
        workspace.stage_setup(JSON.stringify(params));
        revision += 1;
        return state();
      case "stageInputMapping":
        workspace.stage_input_mapping(JSON.stringify(params));
        revision += 1;
        return state();
      case "readMotorSetup":
      case "previewMotorSetup": {
        const candidate = new Workspace(await bundledSchema(params.path), "motor");
        try {
          candidate.use_wire_config(params.reply, false);
          if (type === "readMotorSetup") {
            const { draft: { values } } = JSON.parse(candidate.state_json());
            return {
              motor_poles: values.si_motor_poles?.value ?? 0,
              wheel_diameter_mm: Number(((values.si_wheel_diameter?.value ?? 0) * 1000).toFixed(5)),
              gear_ratio: values.si_gear_ratio?.value ?? 0,
              battery_cells: values.si_battery_cells?.value ?? 0,
            };
          }
          candidate.stage_new_motor(JSON.stringify(params.input));
          return { schema: JSON.parse(candidate.schema_json()), ...state(candidate) };
        } finally {
          candidate.free();
        }
      }
      case "importXml":
        workspace.import_xml(params.xml);
        revision += 1;
        return state();
      case "replaceDraft":
        workspace.replace_draft(params.xml);
        revision += 1;
        return state();
      case "reset":
        workspace.reset();
        revision += 1;
        return state();
      case "exportXml":
        return workspace.export_xml();
      case "snapshot":
        return workspace.snapshot_xml();
      case "prepareSimulatedWrite":
        if (simulated === undefined) throw new Error("Read a virtual controller snapshot before writing");
        workspace.check_simulated_draft();
        return { revision, xml: workspace.snapshot_xml() };
      case "applySimulatedWrite":
        if (simulated === undefined || params.revision !== revision) throw new Error("The draft changed after review");
        if (!simulator) throw new Error("The simulator is no longer active");
        workspace.apply_simulated(simulator, simulated);
        revision += 1;
        return state();
      case "simulatorRead": {
        const peer = simulator ??= new Simulator();
        const canId = params.canId ?? undefined;
        const command = JSON.stringify(params.command);
        if (!params.park) return peer.request(command, canId);
        peer.set_throttle(canId, 0);
        try { return peer.request(command, canId); }
        finally { peer.set_throttle(canId, undefined); }
      }
      case "simulatorFileMutation":
        simulator ??= new Simulator();
        if (params.type === "write") {
          simulator.write_file_chunk(params.path, params.offset, params.total, params.data);
        } else if (params.type === "mkdir") {
          simulator.create_directory(params.path);
        } else if (params.type === "remove") {
          simulator.remove_path(params.path);
        } else {
          throw new Error("Unknown virtual SD operation");
        }
        return;
      case "simulatorMotorMeasurements":
        simulator ??= new Simulator();
        return JSON.parse(simulator.motor_measurements(params.canId ?? undefined));
      case "simulatorThrottle":
        simulator ??= new Simulator();
        simulator.set_throttle(params.canId ?? undefined, params.percent ?? undefined);
        return;
      case "startWire": {
        const exchange = new WireExchange(JSON.stringify(params.command));
        try {
          const request = exchange.request(params.canId ?? undefined);
          const id = nextExchange++;
          exchanges.set(id, exchange);
          return { id, request, timeoutMs: exchange.timeout_ms() };
        } catch (error) {
          exchange.free();
          throw error;
        }
      }
      case "feedWire":
        return exchanges.get(params.id)?.receive(params.bytes) ?? null;
      case "endWire":
        exchanges.get(params.id)?.free();
        exchanges.delete(params.id);
        return;
      case "inspectFirmware":
        return JSON.parse(inspect_firmware(params.input, params.format));
      case "stageFirmware":
        return stage_firmware(params.input, params.format);
      case "simulateFirmware":
        return JSON.parse(simulate_firmware(params.input, params.format));
      case "openLegacyBackups": {
        const archive = new LegacyBackupFile(params.input);
        try {
          const entries = JSON.parse(archive.entries_json());
          const id = nextLegacyArchive++;
          legacyArchives.set(id, archive);
          return { id, entries };
        } catch (reason) {
          archive.free();
          throw reason;
        }
      }
      case "legacyBackupXml": {
        const archive = legacyArchives.get(params.id);
        if (!archive) throw new Error("Open the VESC Tool settings file again");
        return archive.xml(params.index, params.kind);
      }
      case "closeLegacyBackups":
        legacyArchives.get(params.id)?.free();
        legacyArchives.delete(params.id);
        return;
      case "openPackage": {
        const loaded = new PackageFile(params.input);
        packageFile?.free();
        packageFile = loaded;
        return JSON.parse(packageFile.summary_json());
      }
      case "packageField":
        return packageFile.field(params.name) ?? null;
      case "closePackage":
        packageFile?.free();
        packageFile = undefined;
        return;
      case "openLog": {
        const loaded = new LogFile(params.input);
        logFile?.free();
        logFile = loaded;
        return JSON.parse(logFile.summary_json());
      }
      case "logSeries":
        return JSON.parse(logFile.series_json(params.key, params.points));
      case "logWindow":
        return JSON.parse(logFile.window_json(params.key, params.points, params.start, params.end));
      case "logSample":
        return JSON.parse(logFile.sample_json(params.key, params.position));
      case "closeLog":
        logFile?.free();
        logFile = undefined;
        return;
      case "startCustomSchema": {
        const id = nextCustomReceiver++;
        customReceivers.set(id, new CustomSchemaReceiver(params.index));
        return id;
      }
      case "nextCustomSchema":
        return JSON.parse(customReceivers.get(params.id).next_request());
      case "pushCustomSchema":
        customReceivers.get(params.id).accept(params.reply);
        return;
      case "finishCustomSchema":
        return customReceivers.get(params.id).finish();
      case "closeCustomSchema":
        customReceivers.get(params.id)?.free();
        customReceivers.delete(params.id);
        return;
      case "startDeviceFiles": {
        const { type, path, size } = params;
        const task = type === "directory" ? new DeviceDirectory(path)
          : type === "lisp" ? new DeviceCode()
          : type === "qml" ? DeviceCode.qml(JSON.stringify(params.slot)) : new DeviceFile(path, size);
        const id = nextFileOperation++;
        fileOperations.set(id, { task, type });
        return id;
      }
      case "nextDeviceFiles": {
        const operation = fileOperations.get(params.id);
        if (!operation) throw new Error("The device file operation has closed");
        return JSON.parse(operation.task.next_request());
      }
      case "pushDeviceFiles": {
        const operation = fileOperations.get(params.id);
        if (!operation) throw new Error("The device file operation has closed");
        const result = operation.task.accept(params.reply);
        return operation.type === "directory" ? JSON.parse(result) : result;
      }
      case "closeDeviceFiles":
        fileOperations.get(params.id)?.task.free();
        fileOperations.delete(params.id);
        return;
      case "lispPreview":
        return JSON.parse(lisp_source_json(params.bytes));
      case "qmlSource":
        return qml_source(params.bytes);
      case "telemetry":
        return JSON.parse(telemetry_json(params.payload));
      case "dashboardTelemetry": {
        const sample = JSON.parse(telemetry_json(params.payload));
        return params.legacy ? {
          ...sample, speed_m_s: null, battery_ratio: null, distance_m: null, distance_absolute_m: null,
          controller_count: null, battery_energy_wh: null, odometer_m: null, uptime_ms: null,
        } : sample;
      }
      case "diagnostics":
        return JSON.parse(diagnostics_json(params.payload));
      case "canScan":
        return JSON.parse(can_scan_json(params.payload));
      case "identify":
        return JSON.parse(firmware_json(params.payload));
      default:
        throw new Error("Unknown workbench operation");
    }
  }


  let closed = false;
  function call(type, params) {
    const job = queue.then(() => {
      if (closed) throw new Error("The configuration workspace closed");
      return handle(type, params);
    });
    queue = job.catch(() => undefined);
    return job;
  }

  function close() {
    if (closed) return;
    closed = true;
    void queue.then(() => {
      for (const resource of [workspace, simulator, logFile, packageFile, ...customReceivers.values(), ...exchanges.values(), ...legacyArchives.values()]) resource?.free();
      for (const { task } of fileOperations.values()) task.free();
      exchanges.clear();
      customReceivers.clear();
      fileOperations.clear();
      legacyArchives.clear();
      workspace = simulator = logFile = packageFile = undefined;
    });
  }

  return { call, close };
}
