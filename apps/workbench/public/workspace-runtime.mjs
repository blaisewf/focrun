import init, { CodeUploadSession, CustomSchemaReceiver, DeviceCode, DeviceDirectory, DeviceFile, FirmwareFlashSession, LegacyBackupFile, LogFile, PackageFile, RawWireExchange, Simulator, Workspace, WireExchange, build_package_bytes, calculate_setup, can_scan_json, compute_fft_json, decode_can_frame_json, decode_can_fwd_frame_json, decode_lisp_print_text, decode_print_text, diagnostics_json, encode_can_fwd_frame_payload, encode_code_erase_payload, encode_control_payload, encode_detect_apply_all_foc, encode_detect_encoder, encode_detect_flux, encode_detect_hall, encode_detect_rl, encode_file_mutation_payload, encode_imu_cal_payload, encode_lisp_running_payload, encode_nrf_pairing, encode_sample_payload, encode_swd_action_payload, encode_swd_mem_read_payload, encode_swd_write_flash_payload, filter_signal_json, firmware_json, firmware_reference_catalog_json, inspect_firmware, lisp_print_text, lisp_source_json, lisp_stats_json, match_firmware_hardware_json, model_motor_json, parse_code_bool_ack, parse_dbc_json, parse_detect_apply_all_foc_json, parse_detect_encoder_json, parse_detect_flux_json, parse_detect_hall_json, parse_detect_rl_json, parse_imu_cal_json, parse_nrf_pairing_json, parse_samples_json, parse_swd_mem_read_json, parse_swd_status_json, qml_source, simulate_firmware, stage_firmware, telemetry_json, terminal_print_text, verify_file_mutation_reply } from "./wasm/controller_wasm.js";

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
  const rawExchanges = new Map();
  let nextRawExchange = 0;
  const uploadSessions = new Map();
  let nextUploadSession = 0;
  const flashSessions = new Map();
  let nextFlashSession = 0;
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
      case "prepareDeviceWrite": {
        const plan = JSON.parse(workspace.prepare_device_write(params.canId ?? undefined));
        return { ...plan, revision };
      }
      case "checkDeviceBaseline":
        if (params.revision !== revision) throw new Error("The draft changed after review");
        workspace.check_device_baseline(params.reply);
        return;
      case "acceptDeviceWriteAck":
        if (params.revision !== revision) throw new Error("The draft changed after review");
        workspace.accept_device_write_ack(params.reply);
        return;
      case "verifyDeviceReadback": {
        if (params.revision !== revision) throw new Error("The draft changed after review");
        const clamped = JSON.parse(workspace.verify_device_readback_report(params.reply));
        revision += 1;
        return { ...state(), clamped };
      }
      case "simulatorExchangeRaw": {
        const peer = simulator ??= new Simulator();
        return peer.exchange_raw(params.payload, params.expectedReplyId ?? undefined) ?? null;
      }
      case "simulatorCollectFrames": {
        const peer = simulator ??= new Simulator();
        return JSON.parse(peer.collect_frames(params.payload, params.replyId, params.maxFrames)).map(frame => new Uint8Array(frame));
      }
      case "startRawWire": {
        const request = RawWireExchange.encode_request(params.payload);
        const exchange = new RawWireExchange(params.expectedReplyId ?? undefined);
        const id = nextRawExchange++;
        rawExchanges.set(id, exchange);
        return { id, request };
      }
      case "feedRawWire":
        return rawExchanges.get(params.id)?.receive(params.bytes) ?? null;
      case "feedRawWireAll": {
        const exchange = rawExchanges.get(params.id);
        if (!exchange) return [];
        return JSON.parse(exchange.receive_all(params.bytes)).map(frame => new Uint8Array(frame));
      }
      case "endRawWire":
        rawExchanges.get(params.id)?.free();
        rawExchanges.delete(params.id);
        return;
      case "encodeControl":
        return encode_control_payload(JSON.stringify(params.command), params.canId ?? undefined);
      case "encodeImuCal":
        return encode_imu_cal_payload(params.yawDeg, params.canId ?? undefined);
      case "parseImuCal":
        return JSON.parse(parse_imu_cal_json(params.reply));
      case "encodeSample":
        return encode_sample_payload(params.mode, params.count, params.decimation, params.canId ?? undefined);
      case "parseSamples":
        return JSON.parse(parse_samples_json(JSON.stringify(params.frames.map(f => Array.from(f)))));
      case "encodeDetectRl":
        return encode_detect_rl(params.canId ?? undefined);
      case "parseDetectRl":
        return JSON.parse(parse_detect_rl_json(params.reply));
      case "encodeDetectFlux":
        return encode_detect_flux(params.currentA, params.erpmPerSec, params.duty, params.resistanceOhm, params.inductanceH, params.canId ?? undefined);
      case "parseDetectFlux":
        return JSON.parse(parse_detect_flux_json(params.reply));
      case "encodeDetectHall":
        return encode_detect_hall(params.currentA, params.canId ?? undefined);
      case "parseDetectHall":
        return JSON.parse(parse_detect_hall_json(params.reply));
      case "encodeDetectEncoder":
        return encode_detect_encoder(params.currentA, params.canId ?? undefined);
      case "parseDetectEncoder":
        return JSON.parse(parse_detect_encoder_json(params.reply));
      case "encodeNrfPairing":
        return encode_nrf_pairing(params.timeoutMs, params.canId ?? undefined);
      case "parseNrfPairing":
        return JSON.parse(parse_nrf_pairing_json(params.reply));
      case "encodeDetectApplyAllFoc":
        return encode_detect_apply_all_foc(
          Boolean(params.detectCan),
          params.maxPowerLossW,
          params.minCurrentInA,
          params.maxCurrentInA,
          params.openloopRpm,
          params.slErpm,
          params.canId ?? undefined,
        );
      case "parseDetectApplyAllFoc":
        return JSON.parse(parse_detect_apply_all_foc_json(params.reply));
      case "matchFirmwareHardware":
        return JSON.parse(match_firmware_hardware_json(params.connectedHardware, params.filename));
      case "firmwareReferenceCatalog":
        return JSON.parse(firmware_reference_catalog_json());
      case "encodeSwdAction":
        return encode_swd_action_payload(params.action, params.canId ?? undefined);
      case "encodeSwdWriteFlash":
        return encode_swd_write_flash_payload(params.address, params.data, params.canId ?? undefined);
      case "encodeSwdMemRead":
        return encode_swd_mem_read_payload(params.address, params.length, params.canId ?? undefined);
      case "parseSwdStatus":
        return JSON.parse(parse_swd_status_json(params.expectedCmd, params.reply));
      case "parseSwdMemRead":
        return JSON.parse(parse_swd_mem_read_json(params.reply));
      case "decodePrint":
        return decode_print_text(params.payload) ?? null;
      case "decodeLispPrint":
        return decode_lisp_print_text(params.payload) ?? null;
      case "decodeCanFwdFrame":
        return JSON.parse(decode_can_fwd_frame_json(params.payload));
      case "encodeFileMutation":
        return encode_file_mutation_payload(params.kind, params.path, params.offset ?? 0, params.total ?? 0, params.data ?? new Uint8Array(), params.canId ?? undefined);
      case "verifyFileMutation":
        verify_file_mutation_reply(params.kind, params.path, params.offset ?? 0, params.total ?? 0, params.data ?? new Uint8Array(), params.reply);
        return;
      case "encodeLispRunning":
        return encode_lisp_running_payload(params.running, params.canId ?? undefined);
      case "encodeCodeErase":
        return encode_code_erase_payload(params.target, params.canId ?? undefined);
      case "parseCodeBoolAck":
        return parse_code_bool_ack(params.expectedCmd, params.reply);
      case "startCodeUpload": {
        const session = params.target === "lisp" ? CodeUploadSession.lisp(params.source)
          : params.target === "lisp_raw" ? CodeUploadSession.lisp_raw(params.bytes)
          : CodeUploadSession.qml(params.source, Boolean(params.fullscreen));
        const id = nextUploadSession++;
        uploadSessions.set(id, session);
        return id;
      }
      case "nextCodeUpload":
        return uploadSessions.get(params.id)?.next_request(params.canId ?? undefined) ?? null;
      case "acceptCodeUpload":
        return uploadSessions.get(params.id).accept(params.reply);
      case "closeCodeUpload":
        uploadSessions.get(params.id)?.free();
        uploadSessions.delete(params.id);
        return;
      case "startFirmwareFlash": {
        const session = FirmwareFlashSession.new_with_mode(
          params.input,
          params.format,
          params.mode ?? "single_application",
          params.canId ?? undefined,
        );
        const id = nextFlashSession++;
        flashSessions.set(id, session);
        return { id, stagedBytes: session.staged_bytes() };
      }
      case "nextFirmwareFlash": {
        const session = flashSessions.get(params.id);
        if (!session) throw new Error("Firmware flash session closed");
        const request = session.next_request() ?? null;
        return { request, state: JSON.parse(session.state_json()), acknowledgedBytes: session.acknowledged_bytes() };
      }
      case "ackFirmwareFlash": {
        const session = flashSessions.get(params.id);
        if (!session) throw new Error("Firmware flash session closed");
        session.acknowledge(params.reply);
        return { state: JSON.parse(session.state_json()), acknowledgedBytes: session.acknowledged_bytes() };
      }
      case "closeFirmwareFlash":
        flashSessions.get(params.id)?.free();
        flashSessions.delete(params.id);
        return;
      case "buildPackage":
        return build_package_bytes(params.name, params.descriptionMd, params.lispSource, params.qmlSource, Boolean(params.fullscreen));
      case "modelMotor":
        return JSON.parse(model_motor_json(JSON.stringify(params.spec), params.steps ?? 40));
      case "encodeCanForwardFrame":
        return encode_can_fwd_frame_payload(params.id, Boolean(params.extended), new Uint8Array(params.data), params.canId ?? undefined);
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
      case "simulatorControl":
        simulator ??= new Simulator();
        simulator.send_control(JSON.stringify(params.command), params.canId ?? undefined);
        return;
      case "simulatorCalibrateImu":
        simulator ??= new Simulator();
        return JSON.parse(simulator.calibrate_imu(params.yawDeg, params.canId ?? undefined));
      case "simulatorSampledData":
        simulator ??= new Simulator();
        return JSON.parse(simulator.capture_samples(params.mode, params.count, params.decimation, params.canId ?? undefined));
      case "simulatorUploadLisp":
        simulator ??= new Simulator();
        simulator.upload_lisp(params.source, params.canId ?? undefined);
        return;
      case "simulatorEraseLisp":
        simulator ??= new Simulator();
        simulator.erase_lisp(params.canId ?? undefined);
        return;
      case "simulatorLispRunning":
        simulator ??= new Simulator();
        return simulator.set_lisp_running(params.running, params.canId ?? undefined);
      case "simulatorCanFrames":
        simulator ??= new Simulator();
        return JSON.parse(simulator.can_status_frames());
      case "terminalPrint":
        return terminal_print_text(params.payload);
      case "lispStats":
        return JSON.parse(lisp_stats_json(params.payload));
      case "lispPrint":
        return lisp_print_text(params.payload);
      case "computeFft":
        return JSON.parse(compute_fft_json(new Float64Array(params.samples), params.sampleRateHz));
      case "filterSignal":
        return JSON.parse(filter_signal_json(new Float64Array(params.samples), params.cutoff, params.taps, params.hamming));
      case "parseDbc":
        return JSON.parse(parse_dbc_json(params.input));
      case "decodeCanFrame":
        return JSON.parse(decode_can_frame_json(params.id, params.extended, new Uint8Array(params.data), params.dbcText ?? undefined));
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
      for (const resource of [workspace, simulator, logFile, packageFile, ...customReceivers.values(), ...exchanges.values(), ...rawExchanges.values(), ...uploadSessions.values(), ...flashSessions.values(), ...legacyArchives.values()]) resource?.free();
      for (const { task } of fileOperations.values()) task.free();
      exchanges.clear();
      rawExchanges.clear();
      uploadSessions.clear();
      flashSessions.clear();
      customReceivers.clear();
      fileOperations.clear();
      legacyArchives.clear();
      workspace = simulator = logFile = packageFile = undefined;
    });
  }

  return { call, close };
}
