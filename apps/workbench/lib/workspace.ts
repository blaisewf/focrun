import { publicUrl } from "@/lib/public-url";

export type ConfigKind = "motor" | "application" | "custom";
export type ConfigCommand = "firmware_version" | "can_scan" | "motor_config" | "application_config" | "motor_telemetry" | "setup_telemetry"
  | { diagnostics: DiagnosticKind }
  | { terminal: { command: string; sync: boolean } }
  | { lisp_code: { length: number; offset: number } }
  | { lisp_stats: { all: boolean } }
  | { lisp_repl: { expression: string } }
  | { device_qml: { slot: QmlSlot; length: number; offset: number } }
  | { custom_schema: { index: number; length: number; offset: number } }
  | { custom_config: { index: number; defaults: boolean } }
  | { file_list: { path: string; after: string } }
  | { file_read: { path: string; offset: number } };
export type Value =
  | { type: "decimal" | "integer" | "choice" | "bits"; value: number }
  | { type: "boolean"; value: boolean }
  | { type: "text"; value: string };

export type Editor =
  | { type: "decimal"; min: number; max: number; step: number; decimals: number }
  | { type: "integer"; min: number; max: number; step: number }
  | { type: "text"; max_length: number }
  | { type: "help" | "choice" | "boolean" | "bits" };

export type Parameter = {
  key: string;
  label: string;
  description: string;
  kind: Editor["type"];
  default: Value | null;
  editor: Editor;
  options: string[];
  suffix: string;
  editor_scale: number;
  percentage: boolean;
};

export type GroupItem = { type: "parameter" | "separator"; value: string };
export type Group = { name: string; subgroups: { name: string; items: GroupItem[] }[] };
export type Schema = { parameters: Parameter[]; groups: Group[]; wire_order: string[]; signature: number };

export type Draft = {
  xml: string;
  draft: { values: Record<string, Value>; unrecognized_xml: Record<string, string> };
  changes: { key: string; before: Value; after: Value }[];
};

export type OpenWorkspace = Draft & { schema: Schema };
export type Catalog = { schemas: { path: string }[] };
type Gearing =
  | { kind: "direct" }
  | { kind: "teeth"; motor: number; wheel: number }
  | { kind: "ratio"; motor_per_wheel: number };
export type SetupInput =
  | { kind: "battery"; series_cells: number; per_cell: { start_v: number; end_v: number } | null }
  | { kind: "drivetrain"; motor_poles: number; wheel_diameter_mm: number; electrical_rpm: number; gearing: Gearing };
export type SetupCalculation =
  | { kind: "battery"; cutoff_start_v: number; cutoff_end_v: number }
  | { kind: "drivetrain"; motor_poles: number; wheel_diameter_m: number; gear_ratio: number; shaft_rpm: number; wheel_rpm: number; speed_m_s: number };
export type MotorTelemetry = {
  electrical_rpm: number | null;
  input_voltage_v: number | null;
  input_current_a: number | null;
  motor_current_a: number | null;
  fet_temperature_c: number | null;
  fet_temperatures_c: [number, number, number] | null;
  motor_temperature_c: number | null;
  d_current_a: number | null;
  q_current_a: number | null;
  duty_ratio: number | null;
  amp_hours: number | null;
  amp_hours_charged: number | null;
  watt_hours: number | null;
  watt_hours_charged: number | null;
  tachometer: number | null;
  tachometer_absolute: number | null;
  pid_position: number | null;
  fault_code: number | null;
  controller_id: number | null;
  d_voltage_v: number | null;
  q_voltage_v: number | null;
};
export type DashboardTelemetry = Pick<MotorTelemetry, "electrical_rpm" | "motor_current_a" | "input_current_a"
  | "input_voltage_v" | "fault_code" | "duty_ratio" | "fet_temperature_c" | "motor_temperature_c"
  | "watt_hours" | "watt_hours_charged" | "amp_hours" | "amp_hours_charged" | "controller_id" | "pid_position"> & {
  speed_m_s: number | null;
  battery_ratio: number | null;
  distance_m: number | null;
  distance_absolute_m: number | null;
  controller_count: number | null;
  battery_energy_wh: number | null;
  odometer_m: number | null;
  uptime_ms: number | null;
};
export type MotorMeasurements = {
  resistance_mohm: number;
  inductance_uh: number;
  flux_linkage_mwb: number;
};
export type NewMotorSetup = {
  motor_poles: number;
  wheel_diameter_mm: number;
  gear_ratio: number;
  battery_cells: number;
  measurements: MotorMeasurements;
};
export type MotorSetupTarget = {
  label: string;
  version: string;
  simulated: boolean;
  geometry: Omit<NewMotorSetup, "measurements">;
};
export type DiagnosticKind = "bms" | "imu" | "stats" | "gnss" | "ppm" | "adc" | "nunchuk";
export type InputRange = { min: number; max: number };
export type InputMapping =
  | { kind: "ppm"; travel: InputRange; neutral: number }
  | { kind: "adc"; travel: InputRange; neutral: number; second_channel: InputRange | null };
type DiagnosticScalar = number | string | null;
export type DiagnosticSnapshot =
  | { kind: "bms"; values: {
    cells: { voltage_v: number; balancing: boolean }[];
    sensor_temperatures_c: number[];
    totals: Record<string, number> | null;
  } & Record<string, unknown> }
  | { kind: "imu"; values: {
    attitude_rad: (number | null)[];
    acceleration_g: (number | null)[];
    rotation_deg_s: (number | null)[];
    magnetic_field: (number | null)[];
    quaternion: (number | null)[];
  } & Record<string, unknown> }
  | { kind: "stats" | "gnss"; values: Record<string, DiagnosticScalar | number[]> }
  | { kind: "ppm"; values: { level: number; pulse_ms: number } }
  | { kind: "adc"; values: { level_1: number; voltage_1_v: number; level_2: number; voltage_2_v: number } }
  | { kind: "nunchuk"; values: { level: number } };
export type Identity = { major: number; minor: number; hardware_name: string; hardware_type: number | null; uuid: number[] | null; custom_configs: number | null; qml_modes: [number, number] | null };
export type DeviceFileEntry = { name: string; directory: boolean; size: number };
export type QmlSlot = "hardware" | "application";
export type DeviceCodeRequest = { type: "lisp" } | { type: "qml"; slot: QmlSlot };
export type DeviceFileRequest = { type: "directory"; path: string } | { type: "download"; path: string; size: number } | DeviceCodeRequest;
export type LispPreview = { source: string; imports: string[] };

export type FirmwareFormat = "bin" | "hex" | "staged";
export type FirmwareSummary = {
  image_bytes: number;
  base_address: number | null;
  segment_count: number | null;
  entry_address: number | null;
  staged_encoding: "raw" | "heatshrink" | null;
  staged_crc: number | null;
};

export type LogColumn = { key: string; name: string; unit: string; timestamp: boolean };
export type LogSummary = {
  format: "realtime" | "controller";
  columns: LogColumn[];
  samples: number;
  invalid_rows: number;
  duration_seconds: number | null;
};
export type LogCursor = { index: number; elapsed: number; value: number | null };
export type LogPoint = { elapsed: number; value: number };
export type LogRange = { start: number; end: number };
export type LogSeries = { points: LogPoint[]; latest: number | null };

export type FirmwareSimulation = { verified_bytes: number; staging_bytes: number; chunk_requests: number };
export type LegacyBackupEntry = { index: number; uuid: string; name: string; has_custom: boolean };
export type PackageSummary = {
  name: string | null;
  fields: { name: string; bytes: number }[];
  has_lisp: boolean;
  has_qml: boolean;
  fullscreen: boolean;
};

export type SimulatedFileMutation =
  | { type: "write"; path: string; offset: number; total: number; data: Uint8Array }
  | { type: "mkdir" | "remove"; path: string };

export type ControlCommand =
  | { kind: "duty"; duty: number }
  | { kind: "current"; current_a: number }
  | { kind: "current_brake"; current_a: number }
  | { kind: "rpm"; erpm: number }
  | { kind: "position"; degrees: number }
  | { kind: "handbrake"; current_a: number }
  | { kind: "current_rel"; ratio: number }
  | { kind: "alive" }
  | { kind: "emergency_stop"; duration_ms: number }
  | { kind: "reset_stats"; ack: boolean }
  | { kind: "set_odometer"; meters: number }
  | { kind: "reboot" }
  | { kind: "bms_set_charge_allowed"; allowed: boolean }
  | { kind: "bms_set_balance_override"; cell: number; mode: number }
  | { kind: "bms_reset_counters"; ah: boolean; wh: boolean }
  | { kind: "bms_force_balance"; enabled: boolean }
  | { kind: "bms_zero_current_offset" };

export type ImuCalibration = {
  roll_deg: number;
  pitch_deg: number;
  yaw_deg: number;
  accel_offset_g: [number, number, number];
  gyro_offset_deg_s: [number, number, number];
};

export type SampledPoint = {
  index: number | null;
  curr1_a: number;
  curr2_a: number;
  curr3_a: number;
  ph1_v: number;
  ph2_v: number;
  ph3_v: number;
  vzero_v: number;
  curr_tot_a: number;
  f_sw_hz: number;
  status: number;
  phase: number;
};

export type SpectrumBin = { frequency_hz: number; magnitude: number };

export type LispStats = {
  cpu_use_percent: number;
  heap_use_percent: number;
  mem_use_percent: number;
  stack_use_percent: number;
  result: string;
  bindings: { name: string; value: number }[];
};

export type VescCanStatus =
  | { kind: "status1"; node: number; erpm: number; current_a: number; duty_ratio: number }
  | { kind: "status2"; node: number; amp_hours: number; amp_hours_charged: number }
  | { kind: "status3"; node: number; watt_hours: number; watt_hours_charged: number }
  | { kind: "status4"; node: number; fet_temperature_c: number; motor_temperature_c: number; input_current_a: number; pid_position_deg: number }
  | { kind: "status5"; node: number; tachometer: number; input_voltage_v: number }
  | { kind: "status6"; node: number; adc_1_v: number; adc_2_v: number; adc_3_v: number; ppm: number };

export type CanStatusFrame = { id: number; extended: boolean; data: number[]; vesc: VescCanStatus | null };

export type DbcDatabase = {
  messages: {
    id: number;
    extended: boolean;
    name: string;
    dlc: number;
    sender: string;
    signals: { name: string; start_bit: number; length: number; little_endian: boolean; signed: boolean; scale: number; offset: number; min: number; max: number; unit: string }[];
  }[];
};

export type DecodedCanFrame = {
  vesc: VescCanStatus | null;
  dbc: { id: number; extended: boolean; name: string; signals: { name: string; value: number; unit: string }[] } | null;
};

export type MotorRlResult = {
  resistance_ohm: number;
  resistance_mohm: number;
  inductance_uh: number;
  ld_lq_diff_uh: number | null;
};

export type FluxLinkageResult = {
  flux_linkage_wb: number;
  flux_linkage_mwb: number;
  encoder_offset: number | null;
  encoder_ratio: number | null;
  encoder_inverted: boolean | null;
};

export type HallDetectionResult = { table: number[]; ok: boolean };
export type EncoderDetectionResult = { offset: number; ratio: number; inverted: boolean };
export type NrfPairResult = "started" | "paired" | "failed" | { unknown: number };

export type MotorSpec = {
  kv_rpm_per_v: number;
  resistance_mohm: number;
  max_current_a: number;
  voltage_v: number;
  gear_ratio: number;
  wheel_diameter_mm: number;
  motor_count: number;
};

export type MotorComparisonPoint = {
  speed_kmh: number;
  motor_rpm: number;
  torque_nm: number;
  wheel_force_n: number;
  shaft_power_w: number;
  copper_loss_w: number;
  efficiency_pct: number;
};

export type MotorComparisonSummary = {
  no_load_rpm: number;
  top_speed_kmh: number;
  peak_torque_nm: number;
  peak_wheel_force_n: number;
  peak_power_w: number;
  max_efficiency_pct: number;
  curve: MotorComparisonPoint[];
};

export type DeviceWritePlan = {
  read_command: ConfigCommand;
  write_command_id: number;
  write_payload: number[];
  snapshot_xml: string;
  revision: number;
};

export type ClampedField = {
  key: string;
  expected: string;
  actual: string;
};

export type FirmwareTransferMode =
  | "single_application"
  | "all_can_application"
  | "bootloader"
  | "all_can_bootloader";

export type FirmwareMatchReport = {
  confidence: "exact" | "family" | "unknown" | "mismatch";
  connected_hardware: string;
  inferred_image_hardware: string | null;
  message: string;
};

export type FirmwareCatalogEntry = {
  id: string;
  hardware: string;
  version: string;
  filename: string;
  mcu: string;
  notes: string;
};

export type SwdActionKind =
  | "connect"
  | "erase_flash_all"
  | "reboot"
  | "disconnect"
  | "map_pins_default"
  | "map_pins_nrf5x"
  | "halt";

export type SwdStatusResult = { command: number; code: number; ok: boolean };
export type SwdMemReadResult = { ok: boolean; data: number[] };

export type LanController = {
  address: string;
  hardware_name: string;
  firmware: string;
};

type Operation = {
  catalog: [undefined, Catalog];
  readSchema: [{ path: string; kind: Exclude<ConfigKind, "custom"> }, Schema];
  decodeBackupConfig: [{ kind: ConfigKind; path?: string; bytes?: Uint8Array; reply: Uint8Array; customIndex?: number }, { signature: number; xml: string }];
  open: [{ kind: ConfigKind; path?: string; bytes?: Uint8Array; reply?: Uint8Array; xml?: string; simulated?: boolean; customIndex?: number; expectedSignature?: number; motorSetup?: NewMotorSetup }, OpenWorkspace];
  readMotorSetup: [{ path: string; reply: Uint8Array }, MotorSetupTarget["geometry"]];
  previewMotorSetup: [{ path: string; reply: Uint8Array; input: NewMotorSetup }, OpenWorkspace];
  simulatorMotorMeasurements: [{ canId: number | null }, MotorMeasurements];
  simulatorThrottle: [{ canId: number | null; percent: number | null }, undefined];
  simulatorControl: [{ command: ControlCommand; canId: number | null }, undefined];
  simulatorCalibrateImu: [{ yawDeg: number; canId: number | null }, ImuCalibration];
  simulatorSampledData: [{ mode: number; count: number; decimation: number; canId: number | null }, SampledPoint[]];
  simulatorUploadLisp: [{ source: string; canId: number | null }, undefined];
  simulatorEraseLisp: [{ canId: number | null }, undefined];
  simulatorLispRunning: [{ running: boolean; canId: number | null }, boolean];
  simulatorCanFrames: [undefined, CanStatusFrame[]];
  terminalPrint: [{ payload: Uint8Array }, string];
  lispStats: [{ payload: Uint8Array }, LispStats];
  lispPrint: [{ payload: Uint8Array }, string];
  computeFft: [{ samples: number[]; sampleRateHz: number }, SpectrumBin[]];
  filterSignal: [{ samples: number[]; cutoff: number; taps: number; hamming: boolean }, number[]];
  parseDbc: [{ input: string }, DbcDatabase];
  decodeCanFrame: [{ id: number; extended: boolean; data: number[]; dbcText?: string }, DecodedCanFrame];
  edit: [{ key: string; value: string }, Draft];
  calculateSetup: [SetupInput, SetupCalculation];
  stageSetup: [SetupInput, Draft];
  stageInputMapping: [InputMapping, Draft];
  importXml: [{ xml: string }, Draft];
  replaceDraft: [{ xml: string }, Draft];
  reset: [undefined, Draft];
  exportXml: [undefined, string];
  snapshot: [undefined, string];
  prepareSimulatedWrite: [undefined, { revision: number; xml: string }];
  applySimulatedWrite: [{ revision: number }, Draft];
  prepareDeviceWrite: [{ canId: number | null }, DeviceWritePlan];
  checkDeviceBaseline: [{ revision: number; reply: Uint8Array }, undefined];
  acceptDeviceWriteAck: [{ revision: number; reply: Uint8Array }, undefined];
  verifyDeviceReadback: [{ revision: number; reply: Uint8Array }, Draft & { clamped?: ClampedField[] }];
  simulatorExchangeRaw: [{ payload: Uint8Array; expectedReplyId: number | null }, Uint8Array | null];
  simulatorCollectFrames: [{ payload: Uint8Array; replyId: number; maxFrames: number }, Uint8Array[]];
  startRawWire: [{ payload: Uint8Array; expectedReplyId: number | null }, { id: number; request: Uint8Array }];
  feedRawWire: [{ id: number; bytes: Uint8Array }, Uint8Array | null];
  feedRawWireAll: [{ id: number; bytes: Uint8Array }, Uint8Array[]];
  endRawWire: [{ id: number }, undefined];
  encodeControl: [{ command: ControlCommand; canId: number | null }, Uint8Array];
  encodeImuCal: [{ yawDeg: number; canId: number | null }, Uint8Array];
  parseImuCal: [{ reply: Uint8Array }, ImuCalibration];
  encodeSample: [{ mode: number; count: number; decimation: number; canId: number | null }, Uint8Array];
  parseSamples: [{ frames: Uint8Array[] }, SampledPoint[]];
  encodeDetectRl: [{ canId: number | null }, Uint8Array];
  parseDetectRl: [{ reply: Uint8Array }, MotorRlResult];
  encodeDetectFlux: [{ currentA: number; erpmPerSec: number; duty: number; resistanceOhm: number; inductanceH: number; canId: number | null }, Uint8Array];
  parseDetectFlux: [{ reply: Uint8Array }, FluxLinkageResult];
  encodeDetectHall: [{ currentA: number; canId: number | null }, Uint8Array];
  parseDetectHall: [{ reply: Uint8Array }, HallDetectionResult];
  encodeDetectEncoder: [{ currentA: number; canId: number | null }, Uint8Array];
  parseDetectEncoder: [{ reply: Uint8Array }, EncoderDetectionResult];
  encodeNrfPairing: [{ timeoutMs: number; canId: number | null }, Uint8Array];
  parseNrfPairing: [{ reply: Uint8Array }, NrfPairResult];
  encodeDetectApplyAllFoc: [{ detectCan: boolean; maxPowerLossW: number; minCurrentInA: number; maxCurrentInA: number; openloopRpm: number; slErpm: number; canId: number | null }, Uint8Array];
  parseDetectApplyAllFoc: [{ reply: Uint8Array }, { code: number; ok: boolean }];
  matchFirmwareHardware: [{ connectedHardware: string; filename: string }, FirmwareMatchReport];
  firmwareReferenceCatalog: [undefined, FirmwareCatalogEntry[]];
  encodeSwdAction: [{ action: SwdActionKind; canId: number | null }, Uint8Array];
  encodeSwdWriteFlash: [{ address: number; data: Uint8Array; canId: number | null }, Uint8Array];
  encodeSwdMemRead: [{ address: number; length: number; canId: number | null }, Uint8Array];
  parseSwdStatus: [{ expectedCmd: number; reply: Uint8Array }, SwdStatusResult];
  parseSwdMemRead: [{ reply: Uint8Array }, SwdMemReadResult];
  decodePrint: [{ payload: Uint8Array }, string | null];
  decodeLispPrint: [{ payload: Uint8Array }, string | null];
  decodeCanFwdFrame: [{ payload: Uint8Array }, { id: number; extended: boolean; data: number[]; status: VescCanStatus | null } | null];
  encodeFileMutation: [{ kind: "write" | "mkdir" | "remove"; path: string; offset?: number; total?: number; data?: Uint8Array; canId: number | null }, Uint8Array];
  verifyFileMutation: [{ kind: "write" | "mkdir" | "remove"; path: string; offset?: number; total?: number; data?: Uint8Array; reply: Uint8Array }, undefined];
  encodeLispRunning: [{ running: boolean; canId: number | null }, Uint8Array];
  encodeCodeErase: [{ target: "lisp" | "qml"; canId: number | null }, Uint8Array];
  parseCodeBoolAck: [{ expectedCmd: number; reply: Uint8Array }, boolean];
  startCodeUpload: [{ target: "lisp"; source: string } | { target: "lisp_raw"; bytes: Uint8Array } | { target: "qml"; source: string; fullscreen?: boolean }, number];
  nextCodeUpload: [{ id: number; canId: number | null }, Uint8Array | null];
  acceptCodeUpload: [{ id: number; reply: Uint8Array }, boolean];
  closeCodeUpload: [{ id: number }, undefined];
  startFirmwareFlash: [{ input: Uint8Array; format: FirmwareFormat; mode?: FirmwareTransferMode; canId: number | null }, { id: number; stagedBytes: number }];
  nextFirmwareFlash: [{ id: number }, { request: Uint8Array | null; state: unknown; acknowledgedBytes: number }];
  ackFirmwareFlash: [{ id: number; reply: Uint8Array }, { state: unknown; acknowledgedBytes: number }];
  closeFirmwareFlash: [{ id: number }, undefined];
  buildPackage: [{ name: string; descriptionMd: string; lispSource: string; qmlSource: string; fullscreen?: boolean }, Uint8Array];
  modelMotor: [{ spec: MotorSpec; steps?: number }, MotorComparisonSummary];
  encodeCanForwardFrame: [{ id: number; extended: boolean; data: number[]; canId?: number | null }, Uint8Array];
  simulatorFileMutation: [SimulatedFileMutation, undefined];
  simulatorRead: [{ command: ConfigCommand; canId: number | null; park?: boolean }, Uint8Array];
  identify: [{ payload: Uint8Array }, Identity];
  telemetry: [{ payload: Uint8Array }, MotorTelemetry];
  dashboardTelemetry: [{ payload: Uint8Array; legacy: boolean }, DashboardTelemetry];
  diagnostics: [{ payload: Uint8Array }, DiagnosticSnapshot];
  canScan: [{ payload: Uint8Array }, number[]];
  startWire: [{ command: ConfigCommand; canId: number | null }, { id: number; request: Uint8Array; timeoutMs: number }];
  feedWire: [{ id: number; bytes: Uint8Array }, Uint8Array | null];
  endWire: [{ id: number }, undefined];
  inspectFirmware: [{ input: Uint8Array; format: FirmwareFormat }, FirmwareSummary];
  stageFirmware: [{ input: Uint8Array; format: FirmwareFormat }, Uint8Array];
  simulateFirmware: [{ input: Uint8Array; format: FirmwareFormat }, FirmwareSimulation];
  openLegacyBackups: [{ input: Uint8Array }, { id: number; entries: LegacyBackupEntry[] }];
  legacyBackupXml: [{ id: number; index: number; kind: ConfigKind }, string];
  closeLegacyBackups: [{ id: number }, undefined];
  openPackage: [{ input: Uint8Array }, PackageSummary];
  packageField: [{ name: string }, Uint8Array | null];
  closePackage: [undefined, undefined];
  startCustomSchema: [{ index: number }, number];
  nextCustomSchema: [{ id: number }, ConfigCommand | null];
  pushCustomSchema: [{ id: number; reply: Uint8Array }, undefined];
  finishCustomSchema: [{ id: number }, Uint8Array];
  closeCustomSchema: [{ id: number }, undefined];
  startDeviceFiles: [DeviceFileRequest, number];
  nextDeviceFiles: [{ id: number }, ConfigCommand | null];
  pushDeviceFiles: [{ id: number; reply: Uint8Array }, DeviceFileEntry[] | Uint8Array];
  closeDeviceFiles: [{ id: number }, undefined];
  lispPreview: [{ bytes: Uint8Array }, LispPreview | null];
  qmlSource: [{ bytes: Uint8Array }, string];
  openLog: [{ input: Uint8Array }, LogSummary];
  logSeries: [{ key: string; points: number }, LogSeries];
  logWindow: [{ key: string; points: number } & LogRange, (LogSeries & LogRange) | null];
  logSample: [{ key: string; position: number }, LogCursor | null];
  closeLog: [undefined, undefined];

};

type WorkspaceRuntime = {
  call(type: string, params: unknown): Promise<unknown>;
  close(): void;
};

export class WorkspaceWorker {
  private worker: Worker | undefined;
  private local: Promise<WorkspaceRuntime> | undefined;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private nextId = 0;
  private failure: Error | undefined;

  constructor(mode: "worker" | "local" = "worker") {
    if (mode === "local") {
      const url = publicUrl("/workspace-runtime.mjs");
      this.local = import(/* turbopackIgnore: true */ /* webpackIgnore: true */ url)
        .then(module => module.createWorkspaceRuntime());
      return;
    }
    const worker = new Worker(publicUrl("/workspace-worker.mjs"), { type: "module" });
    this.worker = worker;
    worker.onmessage = ({ data }) => {
      const job = this.pending.get(data.id);
      if (!job) return;
      this.pending.delete(data.id);
      if (typeof data.error === "string") job.reject(new Error(data.error));
      else job.resolve(data.value);
    };
    worker.onerror = () => this.close(new Error("Could not start the configuration worker"));
    worker.onmessageerror = () => this.close(new Error("Could not read the configuration worker response"));
  }

  async call<K extends keyof Operation>(type: K, params: Operation[K][0]): Promise<Operation[K][1]> {
    if (this.failure) throw this.failure;
    if (this.local) {
      const runtime = await this.local;
      if (this.failure) throw this.failure;
      const value = await runtime.call(type, params);
      if (this.failure) throw this.failure;
      return value as Operation[K][1];
    }

    const worker = this.worker;
    if (!worker) throw new Error("The configuration workspace is unavailable");
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve: value => resolve(value as Operation[K][1]), reject });
      try {
        worker.postMessage({ id, type, params });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close(error = new Error("The configuration workspace closed")) {
    this.failure = error;
    for (const job of this.pending.values()) job.reject(error);
    this.pending.clear();
    this.worker?.terminate();
    void this.local?.then(runtime => runtime.close(), () => undefined);
  }
}

export function schemaAsset(version: string, kind: ConfigKind) {
  return version + "/parameters_" + (kind === "motor" ? "mcconf" : "appconf") + ".xml.qz";
}

export function identityVersion(identity: Identity) {
  return String(identity.major) + "." + String(identity.minor).padStart(2, "0");
}

export function presentation(parameter: Parameter) {
  const editor = parameter.editor;
  if (editor.type !== "integer" && editor.type !== "decimal") return undefined;
  const scale = parameter.percentage ? 100 / editor.max : parameter.editor_scale;
  const factor = Number.isFinite(scale) && scale !== 0 ? scale : 1;
  return {
    factor,
    min: Math.min(editor.min * factor, editor.max * factor),
    max: Math.max(editor.min * factor, editor.max * factor),
    step: parameter.percentage ? 1 : Math.abs(editor.step * factor) || 1,
    decimals: parameter.percentage ? 0 : editor.type === "decimal" ? editor.decimals : 0,
    unit: parameter.percentage ? "%" : parameter.suffix,
  };
}

export function formattedValue(parameter: Parameter | undefined, value: Value | undefined) {
  if (!value) return "—";
  if (value.type === "boolean") return value.value ? "On" : "Off";
  if (value.type === "choice") return parameter?.options[value.value] ?? String(value.value);
  const display = parameter && presentation(parameter);
  if (typeof value.value === "number" && display) {
    return (value.value * display.factor).toLocaleString(undefined, { maximumFractionDigits: Math.min(display.decimals, 15) })
      + (display.unit ? " " + display.unit : "");
  }
  return String(value.value);
}

export async function nativeRead(address: string, command: ConfigCommand, canId: number | null, udp = false) {
  const { invoke } = await import("@tauri-apps/api/core");
  const payload = await invoke<number[]>("controller_read", { address, command, canId, udp });
  return new Uint8Array(payload);
}

export async function nativeExchange(address: string, payload: Uint8Array, expectedReplyId: number | null, timeoutMs: number, udp = false) {
  const { invoke } = await import("@tauri-apps/api/core");
  const reply = await invoke<number[] | null>("controller_exchange", { address, payload: Array.from(payload), expectedReplyId, timeoutMs, udp });
  return reply ? new Uint8Array(reply) : null;
}

export async function nativeCollect(address: string, payload: Uint8Array, replyId: number, maxFrames: number, timeoutMs: number) {
  const { invoke } = await import("@tauri-apps/api/core");
  const frames = await invoke<number[][]>("controller_collect", { address, payload: Array.from(payload), replyId, maxFrames, timeoutMs });
  return frames.map(frame => new Uint8Array(frame));
}

export async function nativeHubRead(server: string, vescId: string, password: string, command: ConfigCommand, canId: number | null) {
  const { invoke } = await import("@tauri-apps/api/core");
  const payload = await invoke<number[]>("controller_hub_read", { server, vescId, password, command, canId });
  return new Uint8Array(payload);
}

export async function nativeHubExchange(server: string, vescId: string, password: string, payload: Uint8Array, expectedReplyId: number | null, timeoutMs: number) {
  const { invoke } = await import("@tauri-apps/api/core");
  const reply = await invoke<number[] | null>("controller_hub_exchange", { server, vescId, password, payload: Array.from(payload), expectedReplyId, timeoutMs });
  return reply ? new Uint8Array(reply) : null;
}

export async function nativeHubCollect(server: string, vescId: string, password: string, payload: Uint8Array, replyId: number, maxFrames: number, timeoutMs: number) {
  const { invoke } = await import("@tauri-apps/api/core");
  const frames = await invoke<number[][]>("controller_hub_collect", { server, vescId, password, payload: Array.from(payload), replyId, maxFrames, timeoutMs });
  return frames.map(frame => new Uint8Array(frame));
}

export async function nativeDiscoverLan(port = 65102, timeoutMs = 1500): Promise<LanController[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  const rows = await invoke<[string, string, string][]>("controller_discover_lan", { port, timeoutMs });
  return rows.map(([address, hardware_name, firmware]) => ({ address, hardware_name, firmware }));
}
