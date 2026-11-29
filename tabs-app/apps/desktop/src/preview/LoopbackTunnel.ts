import { PREVIEW_TUNNEL_PATH } from "@tabs/contracts";
import { isLoopbackHost, remotePreviewDestination } from "@tabs/shared/preview";
import type {
  BrowserReadinessResult,
  DesktopPreviewTunnelAccessRequest,
  DesktopPreviewTunnelAccessResponse,
  DesktopPreviewTunnelInvalidateInput,
  DesktopPreviewTunnelDestination,
  DesktopPreviewTunnelTarget,
  EnvironmentId,
  ThreadId,
} from "@tabs/contracts";
import type { BrowserWindow, OnBeforeRequestListenerDetails, Session } from "electron";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import { Duplex } from "node:stream";
import * as tls from "node:tls";

const ACCESS_TIMEOUT_MS = 5_000;
const CONNECT_TIMEOUT_MS = 5_000;
const OWNER_LOOKUP_TIMEOUT_MS = 2_000;
const MAX_TUNNEL_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_CONNECTIONS_PER_PARTITION = 32;
const TCP_TABLES = ["/proc/net/tcp", "/proc/net/tcp6"] as const;

export const PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL = "desktop:preview-tunnel:access-request";
export const PREVIEW_TUNNEL_ACCESS_RESPONSE_CHANNEL = "desktop:preview-tunnel:access-response";
export const PREVIEW_TUNNEL_INVALIDATE_CHANNEL = "desktop:preview-tunnel:invalidate";

const REPLY_SUCCEEDED = 0x00;
const REPLY_FAILURE = 0x01;
const REPLY_NOT_ALLOWED = 0x02;
const REPLY_COMMAND_NOT_SUPPORTED = 0x07;
const REPLY_ADDRESS_NOT_SUPPORTED = 0x08;

const UNSPECIFIED_ADDRESS_URLS = ["http", "https", "ws", "wss"].flatMap((scheme) => [
  `${scheme}://0.0.0.0/*`,
  `${scheme}://[::]/*`,
]);

export interface ConnectionEndpoint {
  readonly address: string;
  readonly port: number;
}

const isLoopbackName = (host: string): boolean => {
  const normalized = host.replace(/\.+$/u, "").toLowerCase();
  return normalized === "localhost" || normalized.endsWith(".localhost");
};

const isLoopbackIpv4Bytes = (bytes: Uint8Array): boolean => bytes.length === 4 && bytes[0] === 127;

const isLoopbackIpv6Bytes = (bytes: Uint8Array): boolean =>
  bytes.length === 16 && bytes.subarray(0, 15).every((byte) => byte === 0) && bytes[15] === 1;

export type SocksConnectRequest =
  | { readonly port: number; readonly trailing: Buffer }
  | { readonly refusal: number };

/** Returns undefined until the full SOCKS5 CONNECT header has arrived. */
export function parseSocks5Connect(data: Buffer): SocksConnectRequest | undefined {
  if (data.length < 5) return undefined;
  const addressType = data[3];
  const hostLength =
    addressType === 1 ? 4 : addressType === 4 ? 16 : addressType === 3 ? 1 + (data[4] ?? 0) : -1;
  if (hostLength < 0) return { refusal: REPLY_ADDRESS_NOT_SUPPORTED };
  const totalLength = 4 + hostLength + 2;
  if (data.length < totalLength) return undefined;
  if (data[0] !== 5 || data[1] !== 1) return { refusal: REPLY_COMMAND_NOT_SUPPORTED };
  const host = data.subarray(4, 4 + hostLength);
  const loopback =
    addressType === 1
      ? isLoopbackIpv4Bytes(host)
      : addressType === 4
        ? isLoopbackIpv6Bytes(host)
        : isLoopbackName(host.subarray(1).toString("latin1"));
  if (!loopback) return { refusal: REPLY_NOT_ALLOWED };
  return {
    port: data.readUInt16BE(4 + hostLength),
    trailing: data.subarray(totalLength),
  };
}

function socksReply(reply: number): Buffer {
  return Buffer.from([5, reply, 0, 1, 0, 0, 0, 0, 0, 0]);
}

function formatLinuxEndpoint(endpoint: ConnectionEndpoint): string {
  const portHex = endpoint.port.toString(16).toUpperCase().padStart(4, "0");
  if (net.isIPv6(endpoint.address)) {
    const groups = expandIpv6(endpoint.address);
    const words = Buffer.alloc(16);
    for (let i = 0; i < 8; i++) {
      words.writeUInt16BE(groups[i] ?? 0, i * 2);
    }
    let hex = "";
    for (let i = 0; i < 16; i += 4) {
      hex += words
        .subarray(i, i + 4)
        .reverse()
        .toString("hex")
        .toUpperCase();
    }
    return `${hex}:${portHex}`;
  }
  const octets = endpoint.address.split(".").map((part) => Number(part));
  const addrNum =
    ((octets[3] ?? 0) << 24) |
    ((octets[2] ?? 0) << 16) |
    ((octets[1] ?? 0) << 8) |
    (octets[0] ?? 0);
  return `${(addrNum >>> 0).toString(16).toUpperCase().padStart(8, "0")}:${portHex}`;
}

function expandIpv6(address: string): number[] {
  const [head = "", tail = ""] = address.split("::", 2);
  const parsePart = (part: string) =>
    part ? part.split(":").map((segment) => Number.parseInt(segment, 16)) : [];
  const left = parsePart(head);
  const right = address.includes("::") ? parsePart(tail) : [];
  const missing = Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

export function procTcpConnectionOwner(
  tables: ReadonlyArray<string>,
  client: ConnectionEndpoint,
  listener: ConnectionEndpoint,
): number | undefined {
  const local = formatLinuxEndpoint(client);
  const remote = formatLinuxEndpoint(listener);
  for (const table of tables) {
    for (const line of table.split("\n")) {
      const fields = line.trim().split(/\s+/u);
      if (fields[1] === local && fields[2] === remote) {
        const uid = Number(fields[7]);
        return Number.isSafeInteger(uid) ? uid : undefined;
      }
    }
  }
  return undefined;
}

export function lsofConnectionOwner(
  output: string,
  client: ConnectionEndpoint,
  listener: ConnectionEndpoint,
): number | undefined {
  const endpointName = (end: ConnectionEndpoint) =>
    end.address.includes(":") ? `[${end.address}]:${end.port}` : `${end.address}:${end.port}`;
  const target = `${endpointName(client)}->${endpointName(listener)}`;
  let uid: number | undefined;
  let processUid: number | undefined;
  for (const line of output.split("\n")) {
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") {
      processUid = undefined;
    } else if (tag === "u") {
      const parsed = Number(value);
      processUid = Number.isSafeInteger(parsed) ? parsed : undefined;
    } else if (tag === "n") {
      if (value === target) uid = processUid;
    }
  }
  return uid;
}

function execFileStdout(command: string, args: ReadonlyArray<string>): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: OWNER_LOOKUP_TIMEOUT_MS }, (_err, stdout) => {
      resolve(typeof stdout === "string" ? stdout : "");
    });
  });
}

function sendUnspecifiedToLocalhost(
  details: OnBeforeRequestListenerDetails,
  callback: (response: Electron.CallbackResponse) => void,
): void {
  try {
    const parsed = new URL(details.url);
    if (parsed.protocol === "ws:" || parsed.protocol === "wss:") {
      callback({ cancel: true });
      return;
    }
    parsed.hostname = "localhost";
    callback({ redirectURL: parsed.toString() });
  } catch {
    callback({});
  }
}

export function isTunnelEndpointPort(tunnelUrl: string, port: number): boolean {
  try {
    const parsed = new URL(tunnelUrl);
    const host = parsed.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    const endpointPort = Number(parsed.port || (parsed.protocol === "wss:" ? 443 : 80));
    return (
      (host === "127.0.0.1" || host === "::1" || isLoopbackName(host)) && endpointPort === port
    );
  } catch {
    return false;
  }
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.from(String(data));
}

function createWebSocketDuplex(ws: WebSocket): Duplex {
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    ws.removeEventListener("message", onMessage);
    ws.removeEventListener("close", onClose);
    ws.removeEventListener("error", onError);
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
    }
  };
  const duplex = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      if (ws.readyState !== WebSocket.OPEN) {
        callback(new Error("Preview tunnel WebSocket is not open."));
        return;
      }
      try {
        ws.send(chunk);
        callback();
      } catch (cause) {
        callback(cause instanceof Error ? cause : new Error(String(cause)));
      }
    },
    final(callback) {
      cleanup();
      callback();
    },
    destroy(error, callback) {
      cleanup();
      callback(error);
    },
  });

  const onMessage = (event: MessageEvent) => {
    if (closed) return;
    const chunk = toBuffer(event.data);
    if (duplex.readableLength + chunk.length > MAX_TUNNEL_BUFFER_BYTES) {
      duplex.destroy(new Error("Preview readiness response exceeded its buffer limit."));
      return;
    }
    duplex.push(chunk);
  };
  const onClose = () => {
    if (!closed) {
      duplex.push(null);
      cleanup();
    }
  };
  const onError = () => {
    duplex.destroy(new Error("Preview tunnel connection failed."));
  };

  ws.addEventListener("message", onMessage);
  ws.addEventListener("close", onClose);
  ws.addEventListener("error", onError);
  return duplex;
}

interface PartitionTunnelState {
  readonly partition: string;
  readonly session: Session;
  readonly environmentId: EnvironmentId;
  readonly bindingTarget: DesktopPreviewTunnelTarget | null;
  target: DesktopPreviewTunnelTarget | null;
  readonly server: net.Server;
  readonly connections: Set<net.Socket>;
  socksPort: number;
  readonly sockets: Set<{
    readonly target: DesktopPreviewTunnelDestination;
    readonly destroy: () => void;
  }>;
}

interface PendingAccessEntry {
  readonly request: DesktopPreviewTunnelAccessRequest;
  readonly senderId: number;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (endpointUrl: string | null) => void;
}

export interface DesktopLoopbackTunnelDependencies {
  readonly getWindow: () => BrowserWindow | null;
  readonly checkOwnConnection?: (socket: net.Socket) => Promise<boolean>;
  readonly createWebSocket?: (url: string) => WebSocket;
  readonly accessTimeoutMs?: number;
}

export class DesktopLoopbackTunnel {
  private readonly getWindow: () => BrowserWindow | null;
  private readonly checkOwnConnection: (socket: net.Socket) => Promise<boolean>;
  private readonly createWebSocket: (url: string) => WebSocket;
  private readonly accessTimeoutMs: number;
  private readonly configuredWebRequestSessions = new WeakSet<Session>();
  private readonly partitions = new Map<string, PartitionTunnelState>();
  private readonly pendingAccess = new Map<string, PendingAccessEntry>();
  private readonly openingPartitions = new Map<string, Promise<PartitionTunnelState>>();
  private disposed = false;

  constructor(deps: DesktopLoopbackTunnelDependencies) {
    this.getWindow = deps.getWindow;
    this.checkOwnConnection =
      deps.checkOwnConnection ?? ((socket) => defaultCheckOwnConnection(socket));
    this.createWebSocket = deps.createWebSocket ?? ((url) => new WebSocket(url));
    this.accessTimeoutMs = deps.accessTimeoutMs ?? ACCESS_TIMEOUT_MS;
  }

  /** Ensure this partition's loopback traffic is pinned to its fail-closed SOCKS5 listener before loading. */
  async configureRemotePartition(
    session: Session,
    partition: string,
    config: {
      readonly environmentId: EnvironmentId;
      readonly target: DesktopPreviewTunnelTarget | null;
    },
  ): Promise<void> {
    if (this.disposed) throw new Error("Remote browser tunnel is unavailable.");

    this.installUnspecifiedRedirect(session);

    let entry = this.partitions.get(partition);
    if (!entry) {
      let opening = this.openingPartitions.get(partition);
      if (!opening) {
        opening = this.createPartitionEntry(session, partition, config.environmentId, config.target)
          .then(async (created) => {
            await session
              .setProxy({
                mode: "fixed_servers",
                proxyRules: `socks5://127.0.0.1:${created.socksPort}`,
                proxyBypassRules: "*,<-loopback>,169.254.0.0/16,fe80::/10",
              })
              .catch((error) => {
                created.server.close();
                throw error;
              });
            this.partitions.set(partition, created);
            return created;
          })
          .finally(() => this.openingPartitions.delete(partition));
        this.openingPartitions.set(partition, opening);
      }
      entry = await opening;
    }
    if (this.disposed) throw new Error("Remote browser tunnel is unavailable.");
    if (
      entry.session !== session ||
      entry.environmentId !== config.environmentId ||
      !targetsEqual(entry.bindingTarget, config.target)
    ) {
      throw new Error("Remote preview partition has a different binding.");
    }
    entry.target ??= entry.bindingTarget;
  }

  respondAccess(response: DesktopPreviewTunnelAccessResponse, senderId: number): void {
    const entry = this.pendingAccess.get(response.requestId);
    if (!entry || entry.senderId !== senderId) return;
    this.pendingAccess.delete(response.requestId);
    clearTimeout(entry.timer);
    entry.resolve(validEndpointForRequest(response.endpointUrl, entry.request));
  }

  async releasePartition(partition: string): Promise<void> {
    await this.openingPartitions.get(partition)?.catch(() => undefined);
    const entry = this.partitions.get(partition);
    if (!entry) return;
    this.partitions.delete(partition);
    entry.target = null;
    this.destroyPartitionSockets(entry);
    for (const socket of entry.connections) socket.destroy();
    await new Promise<void>((resolve) => entry.server.close(() => resolve()));
  }

  async invalidate(input: DesktopPreviewTunnelInvalidateInput): Promise<void> {
    for (const [requestId, entry] of this.pendingAccess) {
      if (matchesInvalidation(entry.request, input)) {
        this.pendingAccess.delete(requestId);
        clearTimeout(entry.timer);
        entry.resolve(null);
      }
    }

    const closePromises: Array<Promise<void>> = [];
    for (const entry of this.partitions.values()) {
      if (entry.environmentId !== input.environmentId) continue;

      for (const active of [...entry.sockets]) {
        if (matchesInvalidation(active.target, input)) {
          active.destroy();
          entry.sockets.delete(active);
        }
      }

      const target =
        input.port === undefined
          ? entry.target
          : remotePreviewDestination(entry.target, input.port);
      if (target && matchesInvalidation(target, input)) {
        // A changed member invalidates the whole grant. Keep the proxy fail-closed.
        entry.target = null;
        this.destroyPartitionSockets(entry);
        if (typeof entry.session.closeAllConnections === "function") {
          closePromises.push(entry.session.closeAllConnections().catch(() => undefined));
        }
      }
    }
    await Promise.all(closePromises);
  }

  async probeReadiness(input: {
    readonly url: string;
    readonly timeoutMs: number;
    readonly remoteEnvironmentId?: EnvironmentId | null | undefined;
    readonly remoteTarget?: DesktopPreviewTunnelTarget | null | undefined;
  }): Promise<BrowserReadinessResult> {
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      return { state: "not_local" };
    }
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      !isLoopbackHost(parsed.hostname) ||
      parsed.username ||
      parsed.password
    ) {
      return { state: "not_local" };
    }
    const binding = input.remoteTarget;
    if (
      !binding ||
      (input.remoteEnvironmentId && binding.environmentId !== input.remoteEnvironmentId)
    ) {
      return {
        state: "offline",
        error: "Remote preview port is not active for this thread.",
        lastProbedAt: new Date().toISOString(),
      };
    }
    const requestedPort = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    const target = remotePreviewDestination(binding, requestedPort);
    if (!target) {
      return {
        state: "offline",
        error: "Preview URL port is not authorized on this remote thread.",
        lastProbedAt: new Date().toISOString(),
      };
    }

    const clampedTimeoutMs = Math.max(100, Math.min(input.timeoutMs, 10_000));
    const endpointUrl = await this.requestAccess(target);
    if (!endpointUrl || isTunnelEndpointPort(endpointUrl, target.port)) {
      return {
        state: "offline",
        error: "Remote environment preview tunnel is disconnected.",
        lastProbedAt: new Date().toISOString(),
      };
    }

    const start = performance.now();
    try {
      const status = await this.runHttpProbeOverTunnel(endpointUrl, parsed, clampedTimeoutMs);
      return {
        state:
          status === 0
            ? "unknown"
            : status < 300
              ? "ready"
              : status < 400 || status === 405
                ? "reachable"
                : "unhealthy",
        ...(status ? { httpStatus: status } : {}),
        latencyMs: Math.round(performance.now() - start),
        lastProbedAt: new Date().toISOString(),
      };
    } catch (cause) {
      const code = cause instanceof Error ? (cause as NodeJS.ErrnoException).code : undefined;
      return {
        state: code === "ETIMEDOUT" || code === "ECONNREFUSED" ? "offline" : "unknown",
        error:
          code === "ETIMEDOUT"
            ? "Probe timed out."
            : code === "ECONNREFUSED"
              ? "Connection refused."
              : "Could not determine server health.",
        lastProbedAt: new Date().toISOString(),
      };
    }
  }

  getPartitionPortForTesting(partition: string): number | null {
    return this.partitions.get(partition)?.socksPort ?? null;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const [requestId, entry] of this.pendingAccess) {
      this.pendingAccess.delete(requestId);
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    const partitions = new Set([...this.partitions.keys(), ...this.openingPartitions.keys()]);
    await Promise.all([...partitions].map((partition) => this.releasePartition(partition)));
  }

  private installUnspecifiedRedirect(session: Session): void {
    if (this.configuredWebRequestSessions.has(session)) return;
    this.configuredWebRequestSessions.add(session);
    session.webRequest?.onBeforeRequest?.(
      { urls: UNSPECIFIED_ADDRESS_URLS },
      sendUnspecifiedToLocalhost,
    );
  }

  private async createPartitionEntry(
    session: Session,
    partition: string,
    environmentId: EnvironmentId,
    target: DesktopPreviewTunnelTarget | null,
  ): Promise<PartitionTunnelState> {
    const entry: PartitionTunnelState = {
      partition,
      session,
      environmentId,
      bindingTarget: target,
      target,
      server: net.createServer(),
      connections: new Set(),
      socksPort: 0,
      sockets: new Set(),
    };

    entry.server.on("connection", (socket) => {
      if (entry.connections.size >= MAX_CONNECTIONS_PER_PARTITION) {
        socket.destroy();
        return;
      }
      entry.connections.add(socket);
      socket.once("close", () => entry.connections.delete(socket));
      void this.handleSocksConnection(entry, socket).catch(() => socket.destroy());
    });

    await new Promise<void>((resolve, reject) => {
      entry.server.once("error", reject);
      entry.server.listen(0, "127.0.0.1", () => {
        entry.server.off("error", reject);
        const addr = entry.server.address();
        if (!addr || typeof addr === "string") {
          reject(new Error("Failed to bind loopback SOCKS5 listener."));
          return;
        }
        entry.socksPort = addr.port;
        resolve();
      });
    });

    return entry;
  }

  private destroyPartitionSockets(entry: PartitionTunnelState): void {
    for (const active of [...entry.sockets]) {
      active.destroy();
      entry.sockets.delete(active);
    }
  }

  private requestAccess(target: DesktopPreviewTunnelDestination): Promise<string | null> {
    if (this.disposed || this.pendingAccess.size >= 64) return Promise.resolve(null);
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return Promise.resolve(null);

    const requestId = randomUUID();
    const request: DesktopPreviewTunnelAccessRequest = {
      requestId,
      environmentId: target.environmentId,
      threadId: target.threadId,
      port: target.port,
      ...(target.terminalId ? { terminalId: target.terminalId } : {}),
      ...(target.pid === undefined ? {} : { pid: target.pid }),
    };

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingAccess.delete(requestId);
        resolve(null);
      }, this.accessTimeoutMs);

      this.pendingAccess.set(requestId, {
        request,
        senderId: window.webContents.id,
        timer,
        resolve,
      });
      try {
        window.webContents.send(PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL, request);
      } catch {
        this.pendingAccess.delete(requestId);
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  private async handleSocksConnection(
    entry: PartitionTunnelState,
    socket: net.Socket,
  ): Promise<void> {
    const closeSocket = () => {
      if (!socket.destroyed) socket.destroy();
    };
    socket.once("error", closeSocket);

    const own = await this.checkOwnConnection(socket).catch(() => false);
    if (!own || socket.destroyed) {
      if (!socket.destroyed) socket.end(Uint8Array.of(5, 0xff));
      return;
    }

    const request = await readSocksRequest(socket);
    if (!request || socket.destroyed) {
      closeSocket();
      return;
    }
    if ("refusal" in request) {
      socket.end(socksReply(request.refusal));
      return;
    }

    const binding = entry.target;
    const boundTarget = remotePreviewDestination(binding, request.port);
    if (!boundTarget) {
      socket.end(socksReply(REPLY_NOT_ALLOWED));
      return;
    }

    const endpointUrl = await this.requestAccess(boundTarget);
    if (
      !endpointUrl ||
      isTunnelEndpointPort(endpointUrl, request.port) ||
      entry.target !== binding ||
      socket.destroyed
    ) {
      if (!socket.destroyed) socket.end(socksReply(REPLY_FAILURE));
      return;
    }

    let ws: WebSocket;
    try {
      ws = await this.openTunnelWebSocket(endpointUrl);
    } catch {
      if (!socket.destroyed) socket.end(socksReply(REPLY_FAILURE));
      return;
    }

    if (entry.target !== binding || socket.destroyed) {
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
      closeSocket();
      return;
    }

    let cleaned = false;
    const teardown = () => {
      if (cleaned) return;
      cleaned = true;
      entry.sockets.delete(activeHandle);
      socket.off("data", onTcpData);
      socket.off("end", teardown);
      socket.off("close", teardown);
      ws.removeEventListener("message", onWsMessage);
      ws.removeEventListener("close", teardown);
      ws.removeEventListener("error", teardown);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close();
        } catch {
          // Ignore close errors.
        }
      }
      closeSocket();
    };
    const activeHandle = { target: boundTarget, destroy: teardown };
    entry.sockets.add(activeHandle);

    const onTcpData = (chunk: Buffer) => {
      if (
        ws.readyState !== WebSocket.OPEN ||
        ws.bufferedAmount + chunk.length > MAX_TUNNEL_BUFFER_BYTES
      ) {
        teardown();
        return;
      }
      ws.send(chunk);
    };

    const onWsMessage = (event: MessageEvent) => {
      if (cleaned || socket.destroyed) return;
      const chunk = toBuffer(event.data);
      if (socket.writableLength + chunk.length > MAX_TUNNEL_BUFFER_BYTES) {
        teardown();
        return;
      }
      socket.write(chunk);
    };

    socket.on("data", onTcpData);
    socket.on("end", teardown);
    socket.on("close", teardown);
    ws.addEventListener("message", onWsMessage);
    ws.addEventListener("close", teardown);
    ws.addEventListener("error", teardown);

    socket.write(socksReply(REPLY_SUCCEEDED));
    if (request.trailing.length > 0) {
      onTcpData(request.trailing);
    }
    socket.resume();
  }

  private openTunnelWebSocket(endpointUrl: string): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const ws = this.createWebSocket(endpointUrl);
      ws.binaryType = "arraybuffer";
      const timer = setTimeout(() => {
        cleanup();
        try {
          ws.close();
        } catch {
          // Ignore close errors.
        }
        reject(Object.assign(new Error("Tunnel WebSocket timed out."), { code: "ETIMEDOUT" }));
      }, CONNECT_TIMEOUT_MS);

      const cleanup = () => {
        clearTimeout(timer);
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("error", onError);
        ws.removeEventListener("close", onClose);
      };
      const onOpen = () => {
        cleanup();
        resolve(ws);
      };
      const onError = () => {
        cleanup();
        reject(Object.assign(new Error("Tunnel WebSocket refused."), { code: "ECONNREFUSED" }));
      };
      const onClose = () => {
        cleanup();
        reject(Object.assign(new Error("Tunnel WebSocket closed."), { code: "ECONNREFUSED" }));
      };

      ws.addEventListener("open", onOpen);
      ws.addEventListener("error", onError);
      ws.addEventListener("close", onClose);
    });
  }

  private async runHttpProbeOverTunnel(
    endpointUrl: string,
    targetUrl: URL,
    timeoutMs: number,
  ): Promise<number> {
    const ws = await this.openTunnelWebSocket(endpointUrl);
    const duplex = createWebSocketDuplex(ws);
    const requester = targetUrl.protocol === "https:" ? https.request : http.request;
    return new Promise<number>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        duplex.destroy();
        fn();
      };
      const timer = setTimeout(() => {
        req.destroy();
        finish(() => reject(Object.assign(new Error("Probe timed out."), { code: "ETIMEDOUT" })));
      }, timeoutMs);

      const hostname = targetUrl.hostname.replace(/^\[|\]$/gu, "");
      const req = requester(
        targetUrl,
        {
          method: "HEAD",
          headers: { connection: "close", "cache-control": "no-store" },
          createConnection: () =>
            targetUrl.protocol === "https:"
              ? tls.connect({
                  socket: duplex,
                  host: hostname,
                  ...(net.isIP(hostname) ? {} : { servername: hostname }),
                })
              : (duplex as unknown as net.Socket),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          res.resume();
          finish(() => resolve(status));
        },
      );
      req.on("error", (err) => finish(() => reject(err)));
      req.end();
    });
  }
}

function readSocksRequest(socket: net.Socket): Promise<SocksConnectRequest | undefined> {
  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    let greeted = false;
    let settled = false;
    const timer = setTimeout(() => finish(undefined), CONNECT_TIMEOUT_MS);

    const finish = (result: SocksConnectRequest | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.pause();
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("close", onEnd);
      socket.off("error", onEnd);
      resolve(result);
    };

    const onEnd = () => finish(undefined);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 4096) {
        finish({ refusal: REPLY_NOT_ALLOWED });
        return;
      }
      if (!greeted) {
        const methodCount = buffer[1];
        if (methodCount === undefined || buffer.length < 2 + methodCount) return;
        if (buffer[0] !== 5 || !buffer.subarray(2, 2 + methodCount).includes(0)) {
          socket.write(Uint8Array.of(5, 0xff));
          finish(undefined);
          return;
        }
        socket.write(Uint8Array.of(5, 0));
        buffer = buffer.subarray(2 + methodCount);
        greeted = true;
      }
      const parsed = parseSocks5Connect(buffer);
      if (parsed !== undefined) finish(parsed);
    };

    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("close", onEnd);
    socket.on("error", onEnd);
  });
}

async function defaultCheckOwnConnection(socket: net.Socket): Promise<boolean> {
  const platform = process.platform;
  if (platform !== "linux" && platform !== "darwin") return false;
  const userId = process.getuid?.();
  if (userId === undefined) return false;

  const { remoteAddress, remotePort, localAddress, localPort } = socket;
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return false;
  const plain = (address: string) => address.replace(/^::ffff:/iu, "");
  const client: ConnectionEndpoint = { address: plain(remoteAddress), port: remotePort };
  const listener: ConnectionEndpoint = { address: plain(localAddress), port: localPort };

  if (platform === "linux") {
    const tables = await Promise.all(
      TCP_TABLES.map((file) => readFile(file, "utf8").catch(() => "")),
    );
    return procTcpConnectionOwner(tables, client, listener) === userId;
  }

  const output = await execFileStdout("/usr/sbin/lsof", [
    "-nP",
    `-iTCP@${client.address}:${client.port}`,
    "-F",
    "un",
  ]);
  return lsofConnectionOwner(output, client, listener) === userId;
}

function validEndpointForRequest(
  raw: string | null,
  request: DesktopPreviewTunnelAccessRequest,
): string | null {
  if (!raw || raw.length > 4096) return null;
  const url = URL.parse(raw);
  if (
    !url ||
    (url.protocol !== "ws:" && url.protocol !== "wss:") ||
    url.pathname !== PREVIEW_TUNNEL_PATH ||
    url.username ||
    url.password ||
    url.hash
  ) {
    return null;
  }
  const matchingParam = (key: string, value: string | undefined) => {
    const entries = url.searchParams.getAll(key);
    return value === undefined
      ? entries.length === 0
      : entries.length === 1 && entries[0] === value;
  };
  const tickets = url.searchParams.getAll("wsTicket");
  if (
    tickets.length !== 1 ||
    !tickets[0] ||
    !matchingParam("threadId", request.threadId) ||
    !matchingParam("port", String(request.port)) ||
    !matchingParam("terminalId", request.terminalId) ||
    !matchingParam("pid", request.pid === undefined ? undefined : String(request.pid))
  ) {
    return null;
  }
  return url.href;
}

function matchesInvalidation(
  candidate: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly port: number;
  },
  filter: DesktopPreviewTunnelInvalidateInput,
): boolean {
  if (candidate.environmentId !== filter.environmentId) return false;
  if (filter.threadId !== undefined && candidate.threadId !== filter.threadId) return false;
  if (filter.port !== undefined && candidate.port !== filter.port) return false;
  return true;
}

function targetsEqual(
  left: DesktopPreviewTunnelTarget | null,
  right: DesktopPreviewTunnelTarget | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.environmentId === right.environmentId &&
    left.threadId === right.threadId &&
    left.port === right.port &&
    left.terminalId === right.terminalId &&
    left.pid === right.pid &&
    (left.companionPorts?.length ?? 0) === (right.companionPorts?.length ?? 0) &&
    (left.companionPorts?.every((entry, index) => {
      const other = right.companionPorts?.[index];
      return other?.port === entry.port && other.pid === entry.pid;
    }) ??
      true)
  );
}
