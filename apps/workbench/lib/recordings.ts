import { openDatabase } from "@/lib/drafts";
import type { MotorTelemetry } from "@/lib/workspace";

// VESC Tool's realtime CSV parser reads motor fields by position.
const FIELDS = [
  ["input_voltage", (sample) => sample.input_voltage_v],
  ["temp_mos_max", (sample) => sample.fet_temperature_c],
  ["temp_mos_1", (sample) => sample.fet_temperatures_c?.[0]],
  ["temp_mos_2", (sample) => sample.fet_temperatures_c?.[1]],
  ["temp_mos_3", (sample) => sample.fet_temperatures_c?.[2]],
  ["temp_motor", (sample) => sample.motor_temperature_c],
  ["current_motor", (sample) => sample.motor_current_a],
  ["current_in", (sample) => sample.input_current_a],
  ["d_axis_current", (sample) => sample.d_current_a],
  ["q_axis_current", (sample) => sample.q_current_a],
  ["erpm", (sample) => sample.electrical_rpm],
  ["duty_cycle", (sample) => sample.duty_ratio],
  ["amp_hours_used", (sample) => sample.amp_hours],
  ["amp_hours_charged", (sample) => sample.amp_hours_charged],
  ["watt_hours_used", (sample) => sample.watt_hours],
  ["watt_hours_charged", (sample) => sample.watt_hours_charged],
  ["tachometer", (sample) => sample.tachometer],
  ["tachometer_abs", (sample) => sample.tachometer_absolute],
  ["encoder_position", (sample) => sample.pid_position],
  ["fault_code", (sample) => sample.fault_code],
  ["vesc_id", (sample) => sample.controller_id],
  ["d_axis_voltage", (sample) => sample.d_voltage_v],
  ["q_axis_voltage", (sample) => sample.q_voltage_v],
] satisfies [string, (sample: MotorTelemetry) => number | null | undefined][];
const HEADER = ["ms_today", ...FIELDS.map(([name]) => name)].join(";") + "\n";
const LOG_LIMIT = 48 * 1024 * 1024;
// Log analysis accepts up to 12 million cells, or 500,000 samples at 24 columns.
const SAMPLE_LIMIT = 500_000;
const finishing = new Set<Promise<number>>();

export type LogRecording = {
  id: number;
  name: string;
  header: string;
  source: string;
  started: number;
  samples: number;
  completed: boolean;
};

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Recording storage failed"));
  });
}

export async function savedRecordings() {
  await Promise.allSettled(finishing);
  const database = await openDatabase();
  return new Promise<LogRecording[]>((resolve, reject) => {
    const request = database.transaction("recordings").objectStore("recordings").getAll();
    request.onsuccess = () => resolve((request.result as LogRecording[]).reverse());
    request.onerror = () => reject(request.error);
  });
}

export async function readRecording(recording: LogRecording) {
  const database = await openDatabase();
  return new Promise<File>((resolve, reject) => {
    const range = IDBKeyRange.bound([recording.id, 0], [recording.id, Number.MAX_SAFE_INTEGER]);
    const request = database.transaction("recording_chunks").objectStore("recording_chunks").getAll(range);
    request.onsuccess = () => {
      const chunks = request.result as { csv: string }[];
      resolve(new File([recording.header, ...chunks.map(({ csv }) => csv)], recording.name, { type: "text/csv" }));
    };
    request.onerror = () => reject(request.error);
  });
}

export class TelemetryRecorder {
  private entries: string[] = [];
  private tail = Promise.resolve();
  private sequence = 0;
  private bytes = HEADER.length;
  private readonly startTime = performance.now();
  private lastFlush = this.startTime;

  private constructor(private database: IDBDatabase, private recording: LogRecording) {}

  static async start(source: string) {
    const database = await openDatabase();
    const started = Date.now();
    const name = "telemetry-" + new Date(started).toISOString().replaceAll(":", "-") + ".csv";
    const transaction = database.transaction("recordings", "readwrite");
    const result = transactionDone(transaction);
    const metadata = { name, header: HEADER, source, started, samples: 0, completed: false };
    const request = transaction.objectStore("recordings").add(metadata);
    await result;
    return new TelemetryRecorder(database, { ...metadata, id: Number(request.result) });
  }

  sample(values: MotorTelemetry): Promise<void> {
    const time = this.recording.started + performance.now() - this.startTime;
    const milliseconds = Math.floor(time) % 86_400_000;
    const line = [milliseconds, ...FIELDS.map(([, value]) => value(values))].join(";") + "\n";
    if (this.bytes + line.length > LOG_LIMIT || this.recording.samples + this.entries.length >= SAMPLE_LIMIT) {
      return Promise.reject(new Error("Recording reached its size limit. The saved samples are available in Logs."));
    }
    this.entries.push(line);
    this.bytes += line.length;
    return this.entries.length >= 16 || performance.now() - this.lastFlush >= 1000 ? this.flush() : this.tail;
  }

  async finish() {
    const pending = this.commit();
    finishing.add(pending);
    try { return await pending; }
    finally { finishing.delete(pending); }
  }

  private async commit() {
    await this.flush();
    const transaction = this.database.transaction("recordings", "readwrite");
    const result = transactionDone(transaction);
    const store = transaction.objectStore("recordings");
    if (this.recording.samples) store.put({ ...this.recording, completed: true });
    else store.delete(this.recording.id);
    await result;
    return this.recording.samples;
  }

  private flush() {
    if (!this.entries.length) return this.tail;
    const csv = this.entries.join("");
    const count = this.entries.length;
    this.entries = [];
    this.lastFlush = performance.now();
    this.tail = this.tail.then(async () => {
      const transaction = this.database.transaction(["recordings", "recording_chunks"], "readwrite");
      const result = transactionDone(transaction);
      const next = { ...this.recording, samples: this.recording.samples + count };
      transaction.objectStore("recording_chunks").add({ id: next.id, sequence: this.sequence, csv });
      transaction.objectStore("recordings").put(next);
      await result;
      this.sequence += 1;
      this.recording = next;
    });
    return this.tail;
  }
}
