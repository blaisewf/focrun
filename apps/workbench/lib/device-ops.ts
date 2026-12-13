import { downloadDeviceFile } from "@/lib/device-files";
import { readDevice, type DeviceLink } from "@/lib/device-link";
import type { ClampedField, ControlCommand, Draft, FirmwareFormat, FirmwareTransferMode, SwdActionKind, WorkspaceWorker } from "@/lib/workspace";

const SD_CHUNK_BYTES = 384;
export const DEVICE_UPLOAD_LIMIT = 16 * 1024 * 1024;

export async function writeDeviceConfiguration(
  worker: WorkspaceWorker,
  link: DeviceLink,
  storeBackup?: (xml: string) => Promise<void>,
): Promise<Draft & { clamped?: ClampedField[] }> {
  const plan = await worker.call("prepareDeviceWrite", { canId: link.canId });
  const current = await readDevice(link, plan.read_command);
  await worker.call("checkDeviceBaseline", { revision: plan.revision, reply: current });
  if (storeBackup) await storeBackup(plan.snapshot_xml);
  const ack = await link.exchangeRaw(new Uint8Array(plan.write_payload), plan.write_command_id, 5000);
  if (!ack) throw new Error("Controller did not acknowledge the configuration write.");
  await worker.call("acceptDeviceWriteAck", { revision: plan.revision, reply: ack });
  const readback = await readDevice(link, plan.read_command);
  return worker.call("verifyDeviceReadback", { revision: plan.revision, reply: readback });
}

export async function flashDeviceFirmware(
  worker: WorkspaceWorker,
  link: DeviceLink,
  input: Uint8Array,
  format: FirmwareFormat,
  signal: AbortSignal,
  onProgress?: (written: number, total: number, phase: string) => void,
  mode: FirmwareTransferMode = "single_application",
) {
  const isAllCan = mode === "all_can_application" || mode === "all_can_bootloader";
  const targetCan = isAllCan ? null : link.canId;
  const { id, stagedBytes } = await worker.call("startFirmwareFlash", { input, format, mode, canId: targetCan });
  let chunkRequests = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const step = await worker.call("nextFirmwareFlash", { id });
      if (!step.request) {
        if (step.state === "ready_to_reboot") continue;
        break;
      }
      const cmdId = targetCan === null ? step.request[0] : step.request[2];
      if (cmdId === 2 || cmdId === 60) {
        onProgress?.(0, stagedBytes, cmdId === 60 ? "Erasing application flash across all CAN nodes…" : "Erasing application flash…");
        const reply = await link.exchangeRaw(step.request, 2, 20_000);
        if (!reply) throw new Error("Controller did not acknowledge flash erase.");
        await worker.call("ackFirmwareFlash", { id, reply });
      } else if (cmdId === 73 || cmdId === 74) {
        onProgress?.(0, stagedBytes, cmdId === 74 ? "Erasing bootloader across all CAN nodes…" : "Erasing bootloader flash…");
        const reply = await link.exchangeRaw(step.request, 73, 20_000);
        if (!reply) throw new Error("Controller did not acknowledge bootloader erase.");
        await worker.call("ackFirmwareFlash", { id, reply });
      } else if (cmdId === 3 || cmdId === 61) {
        chunkRequests += 1;
        const reply = await link.exchangeRaw(step.request, 3, 6_000);
        if (!reply) throw new Error("Controller did not acknowledge firmware chunk.");
        const acked = await worker.call("ackFirmwareFlash", { id, reply });
        onProgress?.(acked.acknowledgedBytes, stagedBytes, mode.includes("bootloader") ? "Writing bootloader…" : "Writing firmware…");
      } else if (cmdId === 1 || cmdId === 59) {
        onProgress?.(stagedBytes, stagedBytes, cmdId === 59 ? "Rebooting all CAN controllers into bootloader…" : "Rebooting into bootloader…");
        await link.exchangeRaw(step.request, null, 2_000);
        break;
      }
    }
    return { stagedBytes, chunkRequests };
  } finally {
    await worker.call("closeFirmwareFlash", { id }).catch(() => undefined);
  }
}

export async function uploadDeviceCode(
  worker: WorkspaceWorker,
  link: DeviceLink,
  params: { target: "lisp"; source: string } | { target: "lisp_raw"; bytes: Uint8Array } | { target: "qml"; source: string; fullscreen?: boolean },
  signal?: AbortSignal,
) {
  const id = await worker.call("startCodeUpload", params);
  try {
    for (;;) {
      signal?.throwIfAborted();
      const request = await worker.call("nextCodeUpload", { id, canId: link.canId });
      if (!request) break;
      const expectedCmd = link.canId === null ? request[0] : request[2];
      const timeout = expectedCmd === 132 || expectedCmd === 120 ? 10_000 : 4_000;
      const reply = await link.exchangeRaw(request, expectedCmd, timeout);
      if (!reply) throw new Error("Controller did not acknowledge code transfer.");
      const done = await worker.call("acceptCodeUpload", { id, reply });
      if (done) break;
    }
  } finally {
    await worker.call("closeCodeUpload", { id }).catch(() => undefined);
  }
}

export async function eraseDeviceCode(worker: WorkspaceWorker, link: DeviceLink, target: "lisp" | "qml") {
  const payload = await worker.call("encodeCodeErase", { target, canId: link.canId });
  const expectedCmd = target === "lisp" ? 132 : 120;
  const reply = await link.exchangeRaw(payload, expectedCmd, 10_000);
  if (!reply) throw new Error("Controller did not acknowledge code erase.");
  const ok = await worker.call("parseCodeBoolAck", { expectedCmd, reply });
  if (!ok) throw new Error("Controller rejected the erase request.");
}

export async function setDeviceLispRunning(worker: WorkspaceWorker, link: DeviceLink, running: boolean) {
  const payload = await worker.call("encodeLispRunning", { running, canId: link.canId });
  const reply = await link.exchangeRaw(payload, 133, 4_000);
  if (!reply) throw new Error("Controller did not acknowledge LispBM state change.");
  return worker.call("parseCodeBoolAck", { expectedCmd: 133, reply });
}

export async function sendDeviceControl(worker: WorkspaceWorker, link: DeviceLink, command: ControlCommand) {
  const payload = await worker.call("encodeControl", { command, canId: link.canId });
  const expected = command.kind === "reset_stats" && command.ack ? 129 : null;
  await link.exchangeRaw(payload, expected, 3_000);
}

export async function forwardCanFrame(
  worker: WorkspaceWorker,
  link: DeviceLink,
  id: number,
  extended: boolean,
  data: number[],
) {
  const payload = await worker.call("encodeCanForwardFrame", { id, extended, data, canId: link.canId });
  await link.exchangeRaw(payload, null, 2_000);
}

export async function calibrateDeviceImu(worker: WorkspaceWorker, link: DeviceLink, yawDeg: number) {
  const payload = await worker.call("encodeImuCal", { yawDeg, canId: link.canId });
  const reply = await link.exchangeRaw(payload, 90, 10_000);
  if (!reply) throw new Error("Controller did not return IMU calibration offsets.");
  return worker.call("parseImuCal", { reply });
}

export async function captureDeviceSamples(worker: WorkspaceWorker, link: DeviceLink, mode: number, count: number, decimation: number) {
  const payload = await worker.call("encodeSample", { mode, count, decimation, canId: link.canId });
  const frames = await link.collectFrames(payload, 19, count, 8_000);
  return worker.call("parseSamples", { frames });
}

export async function detectDeviceMotorFoc(
  worker: WorkspaceWorker,
  link: DeviceLink,
  options: { currentA?: number; erpmPerSec?: number; duty?: number } = {},
) {
  const rlPayload = await worker.call("encodeDetectRl", { canId: link.canId });
  const rlReply = await link.exchangeRaw(rlPayload, 25, 15_000);
  if (!rlReply) throw new Error("Controller did not reply to R/L measurement.");
  const rl = await worker.call("parseDetectRl", { reply: rlReply });

  const fluxPayload = await worker.call("encodeDetectFlux", {
    currentA: options.currentA ?? 10,
    erpmPerSec: options.erpmPerSec ?? 1500,
    duty: options.duty ?? 0.3,
    resistanceOhm: rl.resistance_ohm,
    inductanceH: rl.inductance_uh * 1e-6,
    canId: link.canId,
  });
  const fluxReply = await link.exchangeRaw(fluxPayload, 57, 20_000);
  if (!fluxReply) throw new Error("Controller did not reply to flux linkage measurement.");
  const flux = await worker.call("parseDetectFlux", { reply: fluxReply });

  return {
    resistance_mohm: rl.resistance_mohm,
    inductance_uh: rl.inductance_uh,
    flux_linkage_mwb: flux.flux_linkage_mwb,
  };
}

export async function detectDeviceHall(worker: WorkspaceWorker, link: DeviceLink, currentA: number) {
  const payload = await worker.call("encodeDetectHall", { currentA, canId: link.canId });
  const reply = await link.exchangeRaw(payload, 28, 20_000);
  if (!reply) throw new Error("Controller did not reply to Hall sensor detection.");
  return worker.call("parseDetectHall", { reply });
}

export async function detectDeviceEncoder(worker: WorkspaceWorker, link: DeviceLink, currentA: number) {
  const payload = await worker.call("encodeDetectEncoder", { currentA, canId: link.canId });
  const reply = await link.exchangeRaw(payload, 27, 20_000);
  if (!reply) throw new Error("Controller did not reply to encoder detection.");
  return worker.call("parseDetectEncoder", { reply });
}

export async function startDeviceNrfPairing(worker: WorkspaceWorker, link: DeviceLink, timeoutMs: number) {
  const payload = await worker.call("encodeNrfPairing", { timeoutMs, canId: link.canId });
  const reply = await link.exchangeRaw(payload, 37, 5_000);
  if (!reply) throw new Error("Controller did not reply to NRF pairing request.");
  return worker.call("parseNrfPairing", { reply });
}

export async function detectDeviceApplyAllFoc(
  worker: WorkspaceWorker,
  link: DeviceLink,
  params: {
    detectCan: boolean;
    maxPowerLossW: number;
    minCurrentInA: number;
    maxCurrentInA: number;
    openloopRpm: number;
    slErpm: number;
  },
) {
  const payload = await worker.call("encodeDetectApplyAllFoc", { ...params, canId: link.canId });
  const reply = await link.exchangeRaw(payload, 58, 45_000);
  if (!reply) throw new Error("Controller did not reply to All-FOC detection.");
  return worker.call("parseDetectApplyAllFoc", { reply });
}

const SWD_ACTION_CMD: Record<SwdActionKind, number> = {
  connect: 66,
  erase_flash_all: 67,
  reboot: 69,
  disconnect: 70,
  map_pins_default: 71,
  map_pins_nrf5x: 72,
  halt: 116,
};

export async function runSwdAction(worker: WorkspaceWorker, link: DeviceLink, action: SwdActionKind) {
  const payload = await worker.call("encodeSwdAction", { action, canId: link.canId });
  const expectedCmd = SWD_ACTION_CMD[action];
  const timeout = action === "erase_flash_all" ? 25_000 : 8_000;
  const reply = await link.exchangeRaw(payload, expectedCmd, timeout);
  if (!reply) throw new Error(`SWD target did not reply to ${action}.`);
  return worker.call("parseSwdStatus", { expectedCmd, reply });
}

export async function readSwdMemory(worker: WorkspaceWorker, link: DeviceLink, address: number, length: number) {
  const payload = await worker.call("encodeSwdMemRead", { address, length, canId: link.canId });
  const reply = await link.exchangeRaw(payload, 80, 6_000);
  if (!reply) throw new Error("SWD target did not reply to memory read.");
  return worker.call("parseSwdMemRead", { reply });
}

export async function flashSwdImage(
  worker: WorkspaceWorker,
  link: DeviceLink,
  baseAddress: number,
  bytes: Uint8Array,
  signal: AbortSignal,
  onProgress?: (written: number, total: number) => void,
) {
  const chunkSize = 384;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    signal.throwIfAborted();
    const chunk = bytes.subarray(offset, offset + chunkSize);
    const payload = await worker.call("encodeSwdWriteFlash", {
      address: (baseAddress + offset) >>> 0,
      data: chunk,
      canId: link.canId,
    });
    const reply = await link.exchangeRaw(payload, 68, 8_000);
    if (!reply) throw new Error(`SWD write timed out at 0x${(baseAddress + offset).toString(16)}.`);
    const status = await worker.call("parseSwdStatus", { expectedCmd: 68, reply });
    if (!status.ok) throw new Error(`SWD flash write failed (status ${status.code}) at 0x${(baseAddress + offset).toString(16)}.`);
    onProgress?.(Math.min(offset + chunk.length, bytes.length), bytes.length);
  }
}

export async function mutateDeviceFile(
  worker: WorkspaceWorker,
  link: DeviceLink,
  mutation: { type: "mkdir" | "remove"; path: string } | { type: "write"; path: string; offset: number; total: number; data: Uint8Array },
) {
  const kind = mutation.type;
  const expectedCmd = kind === "write" ? 142 : kind === "mkdir" ? 143 : 144;
  const payload = await worker.call("encodeFileMutation", {
    kind,
    path: mutation.path,
    offset: mutation.type === "write" ? mutation.offset : 0,
    total: mutation.type === "write" ? mutation.total : 0,
    data: mutation.type === "write" ? mutation.data : undefined,
    canId: link.canId,
  });
  const reply = await link.exchangeRaw(payload, expectedCmd, 5_000);
  if (!reply) throw new Error("Controller did not acknowledge the SD card operation.");
  await worker.call("verifyFileMutation", {
    kind,
    path: mutation.path,
    offset: mutation.type === "write" ? mutation.offset : 0,
    total: mutation.type === "write" ? mutation.total : 0,
    data: mutation.type === "write" ? mutation.data : undefined,
    reply,
  });
}

export async function uploadDeviceFile(
  worker: WorkspaceWorker,
  link: DeviceLink,
  path: string,
  file: File,
  signal: AbortSignal,
  onProgress: (written: number) => void,
) {
  if (file.size > DEVICE_UPLOAD_LIMIT) throw new Error("SD card uploads are limited to 16 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  let offset = 0;
  do {
    signal.throwIfAborted();
    const chunk = bytes.subarray(offset, offset + SD_CHUNK_BYTES);
    await mutateDeviceFile(worker, link, { type: "write", path, offset, total: bytes.length, data: chunk });
    offset += chunk.length;
    onProgress(offset);
  } while (offset < bytes.length);

  const readback = await downloadDeviceFile(worker, cmd => readDevice(link, cmd), path, bytes.length, signal, () => undefined);
  if (readback.length !== bytes.length || readback.some((b, i) => b !== bytes[i])) {
    throw new Error("The uploaded file did not match when read back from the SD card.");
  }
}
