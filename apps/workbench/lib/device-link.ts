import {
  nativeCollect,
  nativeDiscoverLan,
  nativeExchange,
  nativeHubCollect,
  nativeHubExchange,
  nativeHubRead,
  nativeRead,
  type ConfigCommand,
  type LanController,
  type WorkspaceWorker,
} from "@/lib/workspace";

const UART_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
const UART_RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
const UART_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";

export type HostPlatform = "web" | "desktop" | "android" | "ios" | "native";

export async function detectHostPlatform(): Promise<HostPlatform> {
  const { isTauri, invoke } = await import("@tauri-apps/api/core");
  if (!isTauri()) return "web";
  const platform = await invoke<string>("controller_platform").catch(() => undefined);
  switch (platform) {
    case "android":
    case "ios":
      return platform;
    case "linux":
    case "macos":
    case "windows":
      return "desktop";
    default:
      return "native";
  }
}

export type Route =
  | { type: "simulator"; forwarded: boolean }
  | { type: "tcp" | "udp"; address: string; canId: number | null }
  | { type: "tcp_hub"; server: string; vescId: string; password: string; canId: number | null }
  | { type: "native_serial"; path: string; baudRate: number; canId: number | null }
  | { type: "web_serial"; baudRate: number; canId: number | null }
  | { type: "web_ble"; canId: number | null }
  | { type: "web_socket"; url: string; canId: number | null };

export type UnsolicitedFrameListener = (payload: Uint8Array) => void;

export type DeviceLink = {
  source: string;
  interval: number;
  canId: number | null;
  simulated: boolean;
  readAt(command: ConfigCommand, canId: number | null): Promise<Uint8Array>;
  exchangeRaw(payload: Uint8Array, expectedReplyId: number | null, timeoutMs?: number): Promise<Uint8Array | null>;
  collectFrames(payload: Uint8Array, replyId: number, maxFrames: number, timeoutMs?: number): Promise<Uint8Array[]>;
  subscribe?(listener: UnsolicitedFrameListener): () => void;
  close(): Promise<void>;
};

export function readDevice(link: DeviceLink, command: ConfigCommand) {
  return link.readAt(command, link.canId);
}

export function simulatorLink(worker: WorkspaceWorker, canId: number | null = null): DeviceLink {
  return {
    source: "Test bench",
    interval: 100,
    canId,
    simulated: true,
    readAt: (command, node) => worker.call("simulatorRead", { command, canId: node }),
    exchangeRaw: (payload, expectedReplyId) => worker.call("simulatorExchangeRaw", { payload, expectedReplyId }),
    collectFrames: (payload, replyId, maxFrames) => worker.call("simulatorCollectFrames", { payload, replyId, maxFrames }),
    close: async () => {},
  };
}

type DataReceiver = (bytes: Uint8Array) => void;

type ByteChannel = {
  write(bytes: Uint8Array): Promise<void>;
  listen(receive: DataReceiver, disconnected: (error: Error) => void): void;
  close(): Promise<void>;
};

export async function nativeSerialPorts() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<[string, string | null][]>("serial_ports");
}

export async function discoverLanControllers(port = 65102): Promise<LanController[]> {
  return nativeDiscoverLan(port, 1500);
}

export async function openLink(worker: WorkspaceWorker, route: Route): Promise<DeviceLink> {
  switch (route.type) {
    case "simulator":
      return simulatorLink(worker, route.forwarded ? 7 : null);
    case "tcp":
    case "udp":
      return {
        source: route.type.toUpperCase() + " · " + route.address,
        interval: 350,
        canId: route.canId,
        simulated: false,
        readAt: (command, node) => nativeRead(route.address, command, node, route.type === "udp"),
        exchangeRaw: (payload, expectedReplyId, timeoutMs = 4000) =>
          nativeExchange(route.address, payload, expectedReplyId, timeoutMs, route.type === "udp"),
        collectFrames: (payload, replyId, maxFrames, timeoutMs = 6000) => {
          if (route.type === "udp") throw new Error("Multi-frame waveform capture requires TCP, USB/Serial, or Bluetooth");
          return nativeCollect(route.address, payload, replyId, maxFrames, timeoutMs);
        },
        close: async () => {},
      };
    case "tcp_hub":
      return {
        source: "TCP Hub · " + route.vescId,
        interval: 450,
        canId: route.canId,
        simulated: false,
        readAt: (command, node) => nativeHubRead(route.server, route.vescId, route.password, command, node),
        exchangeRaw: (payload, expectedReplyId, timeoutMs = 5000) =>
          nativeHubExchange(route.server, route.vescId, route.password, payload, expectedReplyId, timeoutMs),
        collectFrames: (payload, replyId, maxFrames, timeoutMs = 8000) =>
          nativeHubCollect(route.server, route.vescId, route.password, payload, replyId, maxFrames, timeoutMs),
        close: async () => {},
      };
    case "native_serial": {
      const { invoke } = await import("@tauri-apps/api/core");
      const generation = await invoke<number>("serial_open", { path: route.path, baudRate: route.baudRate });
      return {
        source: "USB · " + route.path,
        interval: 150,
        canId: route.canId,
        simulated: false,
        async readAt(command, node) {
          const values = await invoke<number[]>("serial_read", { generation, command, canId: node });
          return new Uint8Array(values);
        },
        async exchangeRaw(payload, expectedReplyId, timeoutMs = 4000) {
          const reply = await invoke<number[] | null>("serial_exchange", {
            generation,
            payload: Array.from(payload),
            expectedReplyId,
            timeoutMs,
          });
          return reply ? new Uint8Array(reply) : null;
        },
        async collectFrames(payload, replyId, maxFrames, timeoutMs = 6000) {
          const frames = await invoke<number[][]>("serial_collect", {
            generation,
            payload: Array.from(payload),
            replyId,
            maxFrames,
            timeoutMs,
          });
          return frames.map(frame => new Uint8Array(frame));
        },
        close: () => invoke<void>("serial_close", { generation }),
      };
    }
    case "web_serial":
      return framedLink(worker, await openBrowserSerial(route.baudRate), "Web Serial controller", route.canId);
    case "web_ble":
      return framedLink(worker, await openBrowserBle(), "Bluetooth controller", route.canId);
    case "web_socket":
      return framedLink(worker, await openBrowserWebSocket(route.url), "WebSocket · " + route.url, route.canId);
  }
}

function framedLink(worker: WorkspaceWorker, channel: ByteChannel, source: string, canId: number | null): DeviceLink {
  let closed = false;
  let active = false;
  const listeners = new Set<UnsolicitedFrameListener>();
  let streamDecoderId: number | undefined;
  let pending: {
    mode: "read" | "raw" | "collect";
    id: number;
    finish: (value: Uint8Array) => void;
    onChunk?: (frames: Uint8Array[]) => void;
    fail: (error: Error) => void;
  } | undefined;

  async function ensureStreamDecoder() {
    if (streamDecoderId !== undefined || closed) return streamDecoderId;
    const started = await worker.call("startRawWire", { payload: new Uint8Array([0]), expectedReplyId: null });
    streamDecoderId = started.id;
    return streamDecoderId;
  }

  async function close(error = new Error("Device connection closed")) {
    if (closed) return;
    closed = true;
    listeners.clear();
    pending?.fail(error);
    if (streamDecoderId !== undefined) {
      const id = streamDecoderId;
      streamDecoderId = undefined;
      void worker.call("endRawWire", { id }).catch(() => undefined);
    }
    await channel.close();
  }

  channel.listen((bytes) => {
    if (listeners.size > 0 && streamDecoderId !== undefined) {
      void worker.call("feedRawWireAll", { id: streamDecoderId, bytes }).then((frames) => {
        for (const frame of frames) {
          for (const listener of listeners) listener(frame);
        }
      }, () => undefined);
    }
    const exchange = pending;
    if (!exchange) return;
    if (exchange.mode === "read") {
      void worker.call("feedWire", { id: exchange.id, bytes }).then((reply) => {
        if (reply && pending === exchange) exchange.finish(reply);
      }, exchange.fail);
    } else if (exchange.mode === "raw") {
      void worker.call("feedRawWire", { id: exchange.id, bytes }).then((reply) => {
        if (reply && pending === exchange) exchange.finish(reply);
      }, exchange.fail);
    } else {
      void worker.call("feedRawWireAll", { id: exchange.id, bytes }).then((frames) => {
        if (frames.length && pending === exchange) exchange.onChunk?.(frames);
      }, exchange.fail);
    }
  }, (error) => { void close(error).catch(() => undefined); });

  return {
    source,
    interval: 150,
    canId,
    simulated: false,
    subscribe(listener) {
      listeners.add(listener);
      void ensureStreamDecoder().catch(() => undefined);
      return () => { listeners.delete(listener); };
    },
    async readAt(command, node) {
      if (closed) throw new Error("Reconnect this device before trying again");
      if (active) throw new Error("A device query is already in progress");
      active = true;
      let id: number | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const start = await worker.call("startWire", { command, canId: node });
        id = start.id;
        if (closed) throw new Error("Device connection closed");
        return await new Promise<Uint8Array>((resolve, reject) => {
          pending = { mode: "read", id: start.id, finish: resolve, fail: reject };
          deadline = setTimeout(() => {
            void close(new Error("Controller reply timed out")).catch(() => undefined);
          }, start.timeoutMs);
          void channel.write(start.request).catch((error: unknown) => {
            void close(error instanceof Error ? error : new Error(String(error))).catch(() => undefined);
          });
        });
      } finally {
        clearTimeout(deadline);
        pending = undefined;
        active = false;
        if (id !== undefined) void worker.call("endWire", { id }).catch(() => undefined);
      }
    },
    async exchangeRaw(payload, expectedReplyId, timeoutMs = 4000) {
      if (closed) throw new Error("Reconnect this device before trying again");
      if (active) throw new Error("A device command is already in progress");
      active = true;
      let id: number | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const start = await worker.call("startRawWire", { payload, expectedReplyId });
        id = start.id;
        if (closed) throw new Error("Device connection closed");
        if (expectedReplyId === null) {
          await channel.write(start.request);
          return null;
        }
        return await new Promise<Uint8Array>((resolve, reject) => {
          pending = { mode: "raw", id: start.id, finish: resolve, fail: reject };
          deadline = setTimeout(() => {
            void close(new Error("Controller reply timed out")).catch(() => undefined);
          }, timeoutMs);
          void channel.write(start.request).catch((error: unknown) => {
            void close(error instanceof Error ? error : new Error(String(error))).catch(() => undefined);
          });
        });
      } finally {
        clearTimeout(deadline);
        pending = undefined;
        active = false;
        if (id !== undefined) void worker.call("endRawWire", { id }).catch(() => undefined);
      }
    },
    async collectFrames(payload, replyId, maxFrames, timeoutMs = 6000) {
      if (closed) throw new Error("Reconnect this device before trying again");
      if (active) throw new Error("A device command is already in progress");
      active = true;
      let id: number | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const collected: Uint8Array[] = [];
      try {
        const start = await worker.call("startRawWire", { payload, expectedReplyId: replyId });
        id = start.id;
        if (closed) throw new Error("Device connection closed");
        return await new Promise<Uint8Array[]>((resolve, reject) => {
          const finishCollect = () => {
            clearTimeout(deadline);
            clearTimeout(idleTimer);
            if (!collected.length) reject(new Error("Controller did not return any frames"));
            else resolve(collected);
          };
          pending = {
            mode: "collect",
            id: start.id,
            finish: () => finishCollect(),
            onChunk: (frames) => {
              for (const frame of frames) {
                if (collected.length < maxFrames) collected.push(frame);
              }
              clearTimeout(idleTimer);
              if (collected.length >= maxFrames) finishCollect();
              else idleTimer = setTimeout(finishCollect, 350);
            },
            fail: reject,
          };
          deadline = setTimeout(finishCollect, timeoutMs);
          void channel.write(start.request).catch((error: unknown) => {
            reject(error instanceof Error ? error : new Error(String(error)));
          });
        });
      } finally {
        clearTimeout(deadline);
        clearTimeout(idleTimer);
        pending = undefined;
        active = false;
        if (id !== undefined) void worker.call("endRawWire", { id }).catch(() => undefined);
      }
    },
    close,
  };
}

async function openBrowserSerial(baudRate: number): Promise<ByteChannel> {
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate });
  const reader = port.readable?.getReader();
  const writer = port.writable?.getWriter();
  if (!reader || !writer) {
    reader?.releaseLock();
    writer?.releaseLock();
    await port.close();
    throw new Error("The selected serial port did not expose both streams");
  }
  let closing = false;
  let reading: Promise<void> | undefined;
  return {
    write: (bytes) => writer.write(bytes),
    listen(receive, disconnected) {
      reading = (async () => {
        try {
          while (!closing) {
            const result = await reader.read();
            if (result.done) break;
            receive(result.value);
          }
          if (!closing) disconnected(new Error("The serial port disconnected"));
        } catch (error) {
          if (!closing) disconnected(error instanceof Error ? error : new Error(String(error)));
        }
      })();
    },
    async close() {
      closing = true;
      await reader.cancel().catch(() => undefined);
      await reading;
      reader.releaseLock();
      await writer.abort().catch(() => undefined);
      writer.releaseLock();
      await port.close();
    },
  };
}

async function openBrowserBle(): Promise<ByteChannel> {
  const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [UART_SERVICE] }] });
  const gatt = device.gatt;
  if (!gatt) throw new Error("This device has no Bluetooth GATT interface");
  try {
    const server = await gatt.connect();
    const service = await server.getPrimaryService(UART_SERVICE);
    const rx = await service.getCharacteristic(UART_RX);
    const tx = await service.getCharacteristic(UART_TX);
    await tx.startNotifications();
    let onReceive: EventListener | undefined;
    let onDisconnect: EventListener | undefined;
    return {
      async write(bytes) {
        // A 23-byte ATT MTU leaves 20 bytes for a characteristic write.
        for (let offset = 0; offset < bytes.length; offset += 20) {
          const chunk = bytes.slice(offset, offset + 20);
          if (rx.properties.writeWithoutResponse) await rx.writeValueWithoutResponse(chunk);
          else await rx.writeValueWithResponse(chunk);
        }
      },
      listen(receive, disconnected) {
        onReceive = () => {
          if (tx.value) receive(new Uint8Array(tx.value.buffer, tx.value.byteOffset, tx.value.byteLength).slice());
        };
        onDisconnect = () => disconnected(new Error("The Bluetooth controller disconnected"));
        tx.addEventListener("characteristicvaluechanged", onReceive);
        device.addEventListener("gattserverdisconnected", onDisconnect);
      },
      async close() {
        if (onReceive) tx.removeEventListener("characteristicvaluechanged", onReceive);
        if (onDisconnect) device.removeEventListener("gattserverdisconnected", onDisconnect);
        if (gatt.connected) {
          gatt.disconnect();
        }
      },
    };
  } catch (error) {
    if (gatt.connected) gatt.disconnect();
    throw error;
  }
}

async function openBrowserWebSocket(rawUrl: string): Promise<ByteChannel> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Enter a valid ws:// or wss:// WebSocket URL.");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("WebSocket URLs must start with ws:// or wss://.");
  }
  if (typeof isSecureContext !== "undefined" && isSecureContext && location.protocol === "https:" && parsed.protocol === "ws:") {
    throw new Error("HTTPS pages require a secure wss:// WebSocket bridge (or use http://localhost on your local network).");
  }
  const socket = new WebSocket(parsed.href);
  socket.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("Timed out connecting to the WebSocket bridge."));
    }, 6000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("Could not connect to the WebSocket bridge at " + parsed.href + "."));
    }, { once: true });
  });
  let closing = false;
  return {
    async write(bytes) {
      if (socket.readyState !== WebSocket.OPEN) throw new Error("The WebSocket bridge is closed.");
      socket.send(bytes);
    },
    listen(receive, disconnected) {
      socket.addEventListener("message", (event) => {
        if (event.data instanceof ArrayBuffer) {
          receive(new Uint8Array(event.data));
        } else if (event.data instanceof Blob) {
          void event.data.arrayBuffer().then(buf => receive(new Uint8Array(buf)));
        }
      });
      socket.addEventListener("close", () => {
        if (!closing) disconnected(new Error("The WebSocket bridge disconnected."));
      });
      socket.addEventListener("error", () => {
        if (!closing) disconnected(new Error("The WebSocket bridge encountered a network error."));
      });
    },
    async close() {
      closing = true;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
    },
  };
}
