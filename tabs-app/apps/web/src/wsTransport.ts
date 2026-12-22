import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  type WsPush,
  type WsPushChannel,
  type WsPushMessage,
  WebSocketResponse,
  type WsResponse as WsResponseMessage,
  WsResponse as WsResponseSchema,
} from "@tabs/contracts";
import { decodeUnknownJsonResult, formatSchemaError } from "@tabs/shared/schemaJson";
import { Result, Schema } from "effect";
import {
  isPersonalProfile,
  machineAllowed,
  ProfileMachineError,
  subscribeCustomerProfiles,
} from "./connection/customerProfiles";
import {
  bindLegacySocketOrigin,
  legacySocketTarget,
  setLegacySocketBlocked,
  type LegacySocketTarget,
} from "./connection/legacySocket";
import { acknowledgeRpcRequest, trackRpcRequest } from "./rpc/requestLatencyState";

type PushListener<C extends WsPushChannel> = (message: WsPushMessage<C>) => void;

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout> | null;
  method: string;
  queuedAt: number;
  sentAt: number | null;
  coalesceKey?: string | undefined;
  onAbort?: (() => void) | undefined;
  onChunk?: ((values: readonly unknown[]) => void) | undefined;
}

interface SubscribeOptions {
  readonly replayLatest?: boolean | undefined;
}

export interface RequestOptions {
  readonly timeoutMs?: number | null | undefined;
  readonly coalesceKey?: string | undefined;
  /** Only send on the already verified socket. */
  readonly connectionGeneration?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onChunk?: ((values: readonly unknown[]) => void) | undefined;
  readonly connectedOnly?: boolean | undefined;
}

interface QueuedOutboundMessage {
  readonly id: string;
  readonly method: string;
  readonly encoded: string;
  readonly coalesceKey?: string | undefined;
}

export interface WsTransportOptions {
  readonly url?: string;
  readonly clientCapabilities?: readonly string[];
  readonly environmentId?: string;
  readonly environmentKind?: "tabs" | "t3";
  readonly refreshUrl?: () => Promise<string>;
  readonly onHandshakeError?: (error: Error) => void;
  readonly protocol?: "legacy" | "rpc";
}

interface RpcSubscription {
  requestId: string | null;
  readonly method: string;
  readonly input: () => unknown;
  readonly decode: (value: unknown) => unknown;
  readonly receive: (value: unknown) => void;
  readonly onError: (error: Error) => void;
  readonly onComplete: (() => void) | undefined;
  readonly onDisconnect: (() => void) | undefined;
}

type TransportState = "connecting" | "open" | "reconnecting" | "closed" | "disposed";

export class UnsupportedOnT3Error extends Error {
  readonly _tag = "UnsupportedOnT3Error";

  constructor(readonly method: string) {
    super(`${method} is unsupported on T3.`);
  }
}

// Stock T3 0.1.12 serves these thread, configuration and Git operations. Keep stock
// workers isolated from Tabs' workspace, Code-OSS, and automation integrations.
const stockT3Methods: ReadonlySet<string> = new Set([
  WS_METHODS.serverGetConfig,
  WS_METHODS.subscribeServerConfig,
  WS_METHODS.vcsRefreshStatus,
  WS_METHODS.vcsListRefs,
  WS_METHODS.vcsRefreshBranch,
  WS_METHODS.subscribeVcsBranch,
  WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
  WS_METHODS.gitRunStackedAction,
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  ORCHESTRATION_V2_WS_METHODS.launchThread,
  ORCHESTRATION_V2_WS_METHODS.subscribeShell,
  ORCHESTRATION_V2_WS_METHODS.subscribeThread,
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
  ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
  ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  ORCHESTRATION_V2_WS_METHODS.searchThread,
  ORCHESTRATION_V2_WS_METHODS.forceStopThread,
]);

const stockT3Commands: ReadonlySet<string> = new Set([
  "thread.archive",
  "thread.unarchive",
  "thread.delete",
  "thread.metadata.update",
  "thread.model-selection.set",
  "thread.runtime-mode.set",
  "thread.interaction-mode.set",
  "message.dispatch",
  "run.interrupt",
  "runtime-request.respond",
]);

const REQUEST_TIMEOUT_MS = 60_000;
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];
const rpcRequestId = Schema.Union([Schema.String, Schema.Number]);
const rpcCause = Schema.Union([
  Schema.TaggedStruct("Fail", { error: Schema.Unknown }),
  Schema.TaggedStruct("Die", { defect: Schema.Unknown }),
  Schema.TaggedStruct("Interrupt", { fiberId: Schema.optional(Schema.Number) }),
]);
const decodeRpcEnvelope = decodeUnknownJsonResult(
  Schema.Union([
    Schema.TaggedStruct("Ping", {}),
    Schema.TaggedStruct("Pong", {}),
    Schema.TaggedStruct("Chunk", {
      requestId: rpcRequestId,
      values: Schema.NonEmptyArray(Schema.Unknown),
    }),
    Schema.TaggedStruct("Exit", {
      requestId: rpcRequestId,
      exit: Schema.Union([
        Schema.TaggedStruct("Success", { value: Schema.optional(Schema.Unknown) }),
        Schema.TaggedStruct("Failure", { cause: Schema.Array(rpcCause) }),
      ]),
    }),
    Schema.TaggedStruct("Defect", { defect: Schema.Unknown }),
    Schema.TaggedStruct("ClientProtocolError", { error: Schema.Unknown }),
  ]),
);
const rpcError = (value: unknown, fallback: string): Error => {
  if (
    typeof value === "object" &&
    value !== null &&
    "_tag" in value &&
    value._tag === "ServerProviderUpdateError" &&
    "reason" in value &&
    typeof value.reason === "string"
  ) {
    return Object.assign(new Error(value.reason), value);
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "_tag" in value &&
    (value._tag === "SourceControlRepositoryError" ||
      value._tag === "WorkspaceCompatibilityError" ||
      value._tag === "GitCommandError" ||
      value._tag === "GitManagerError") &&
    "detail" in value &&
    typeof value.detail === "string"
  ) {
    return Object.assign(new Error(value.detail), value);
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "message" in value &&
    typeof value.message === "string"
  ) {
    // Recovery must distinguish a definitive rejection from a lost ACK.
    // Keep the structured RPC tag/cause alongside the user-facing message.
    return Object.assign(new Error(value.message), value);
  }
  if (typeof value === "string") {
    return new Error(value);
  }
  if (typeof value === "object" && value !== null) {
    try {
      const serialized = JSON.stringify(value);
      if (serialized && serialized !== "{}") {
        return new Error(`${fallback}: ${serialized}`);
      }
    } catch {}
  }
  return new Error(fallback);
};
const decodeWsResponse = decodeUnknownJsonResult(WsResponseSchema);
const isWebSocketResponseEnvelope = Schema.is(WebSocketResponse);

const isWsPushMessage = (value: WsResponseMessage): value is WsPush =>
  "type" in value && value.type === "push";

interface WsRequestEnvelope {
  id: string;
  body: {
    _tag: string;
    [key: string]: unknown;
  };
}

function asError(value: unknown, fallback: string): Error {
  if (value instanceof Error) {
    return value;
  }
  return new Error(fallback);
}

export class WsTransport {
  private ws: WebSocket | null = null;
  private openingSocket: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly listeners = new Map<string, Set<(message: WsPush) => void>>();
  private readonly latestPushByChannel = new Map<string, WsPush>();
  private readonly openListeners = new Set<() => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly outboundQueue: QueuedOutboundMessage[] = [];
  private reconnectAttempt = 0;
  private connectionGeneration = 0;
  private readonly connectionStartedAt = Date.now();
  private hasOpened = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private state: TransportState = "connecting";
  private url: string;
  private readonly configuredUrl: string | undefined;
  private readonly directLink: LegacySocketTarget | null;
  private releaseProfileListener?: () => void;
  private releaseLegacyOrigin?: () => void;
  private profileError?: ProfileMachineError;
  public readonly environmentId: string | undefined;
  public readonly environmentKind: "tabs" | "t3";
  private readonly refreshUrl: (() => Promise<string>) | undefined;
  private readonly onHandshakeError: ((error: Error) => void) | undefined;
  private refreshingRemoteTicket = false;
  private readonly protocol: "legacy" | "rpc";
  private readonly clientCapabilities: readonly string[];
  private readonly rpcSubscriptions = new Set<RpcSubscription>();
  private readonly rpcSubscriptionsById = new Map<string, RpcSubscription>();

  constructor(input?: string | WsTransportOptions) {
    const options = typeof input === "string" ? { url: input } : (input ?? {});
    this.configuredUrl = options.url;
    // Registry-owned sockets already have their own access and disposal lifecycle.
    this.directLink = options.url || options.environmentId ? null : legacySocketTarget();
    this.environmentId = options.environmentId;
    this.environmentKind = options.environmentKind ?? "tabs";
    this.refreshUrl = options.refreshUrl;
    this.onHandshakeError = options.onHandshakeError;
    this.protocol = options.protocol ?? "rpc";
    this.clientCapabilities = options.clientCapabilities ?? [];
    this.url = this.resolveUrl(options.url);
    if (this.directLink) {
      const { environmentId, url } = this.directLink;
      const checkAccess = () => {
        if (url ? isPersonalProfile() : environmentId && machineAllowed(environmentId)) return;
        this.profileError = new ProfileMachineError();
        this.dispose();
        setLegacySocketBlocked(true);
      };
      this.releaseProfileListener = subscribeCustomerProfiles(checkAccess);
      checkAccess();
    }
    if (!options.url && !options.environmentId && !this.profileError) {
      setLegacySocketBlocked(false);
    }
    this.connect();
  }

  /** Resolve signed assets against the connected server, including remote environments. */
  resolveHttpUrl(relativeUrl: string): string {
    if (this.profileError) throw this.profileError;
    if (!this.url) throw new Error("Wait for this machine to connect.");
    const origin = new URL(this.url);
    origin.protocol = origin.protocol === "wss:" ? "https:" : "http:";
    return new URL(relativeUrl, origin).href;
  }

  /** Issue a short-lived ticket for a device HTTP request or socket upgrade. */
  async authorizeDeviceMedia(raw: string): Promise<string> {
    this.assertEnvironmentMethod("device.authorizeMedia");
    const endpoint = new URL(raw);
    const origin = new URL(this.resolveHttpUrl("/")).origin;
    const httpOrigin = endpoint.origin.replace(/^ws/, "http");
    if (
      httpOrigin !== origin ||
      !["ws:", "wss:", "http:", "https:"].includes(endpoint.protocol) ||
      !endpoint.pathname.startsWith("/api/device-hub/") ||
      endpoint.username ||
      endpoint.password
    )
      throw new Error("Device media must use its connected environment’s proxy.");
    const environmentId = this.environmentId ?? this.directLink?.environmentId;
    const refresh =
      this.refreshUrl ??
      (environmentId ? () => this.refreshManualTicket(environmentId) : undefined);
    const bootstrap = this.configuredUrl ?? window.desktopBridge?.getWsUrl();
    let socketUrl: string;
    if (refresh) socketUrl = await refresh();
    else if (bootstrap && new URL(bootstrap).searchParams.has("token")) {
      const { authorizeDesktopWebSocket } = await import("./desktopWebSocketAuth");
      socketUrl = await authorizeDesktopWebSocket(bootstrap);
    } else if (new URL(this.url).searchParams.has("wsTicket")) {
      throw new Error("Reconnect this environment to renew device access.");
    } else return endpoint.href;
    if (this.profileError) throw this.profileError;
    const issued = new URL(socketUrl);
    const ticket = issued.searchParams.get("wsTicket");
    if (!ticket || issued.origin.replace(/^ws/, "http") !== origin)
      throw new Error("Reconnect the environment to authorize its device stream.");
    endpoint.searchParams.set("wsTicket", ticket);
    return endpoint.href;
  }

  private withEnvironmentProtocol(raw: string): string {
    if (this.protocol !== "rpc") return raw;
    const url = new URL(raw);
    // Tabs and T3 both check the protocol on every upgrade, including ticket renewals.
    if (this.environmentKind !== "t3" && url.pathname !== "/ws") return raw;
    url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, ORCHESTRATION_PROTOCOL_VERSION_TEXT);
    return url.toString();
  }

  private resolveUrl(explicitUrl?: string): string {
    if (explicitUrl && explicitUrl.length > 0) {
      return explicitUrl;
    }

    if (this.directLink) return this.directLink.url ?? "";

    const bridgeUrl = window.desktopBridge?.getWsUrl();
    if (bridgeUrl && bridgeUrl.length > 0) {
      return bridgeUrl;
    }

    const envUrl = import.meta.env.VITE_WS_URL as string | undefined;
    if (envUrl && envUrl.length > 0) {
      return envUrl;
    }

    return `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`;
  }

  async request<T = unknown>(
    method: string,
    params?: unknown,
    options?: RequestOptions,
  ): Promise<T> {
    if (typeof method !== "string" || method.length === 0) {
      throw new Error("Request method is required");
    }
    this.assertEnvironmentMethod(method, params);

    if (options?.signal?.aborted) {
      throw new Error("Request aborted");
    }
    const socket = options?.connectedOnly ? this.ws : undefined;
    if (options?.connectedOnly && socket?.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket is disconnected. Reconnect and try again.");
    }

    const connection = options?.connectionGeneration === undefined ? null : this.ws;
    if (
      options?.connectionGeneration !== undefined &&
      this.getOpenConnectionGeneration() !== options.connectionGeneration
    ) {
      throw new Error(
        "The verified connection was interrupted. Check the connection and try again.",
      );
    }

    const id = String(this.nextId++);
    const body = params != null ? { ...params, _tag: method } : { _tag: method };
    const message =
      this.protocol === "rpc"
        ? { _tag: "Request", id, tag: method, payload: params ?? {}, headers: [] }
        : ({ id, body } satisfies WsRequestEnvelope);
    const encoded = JSON.stringify(message);

    return new Promise<T>((resolve, reject) => {
      const timeoutMs = options?.timeoutMs === undefined ? REQUEST_TIMEOUT_MS : options.timeoutMs;
      const timeout =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              this.pending.delete(id);
              this.interruptRpcRequest(id);
              pendingEntry.onAbort?.();
              this.removeFromOutboundQueue(id);
              acknowledgeRpcRequest(id);
              reject(new Error(`Request timed out: ${method}`));
            }, timeoutMs);

      const pendingEntry: PendingRequest = {
        resolve: resolve as (result: unknown) => void,
        reject,
        timeout,
        method,
        queuedAt: Date.now(),
        sentAt: null,
        onChunk: options?.onChunk,
      };

      if (options?.signal) {
        const onAbort = () => {
          if (timeout !== null) clearTimeout(timeout);
          this.pending.delete(id);
          this.interruptRpcRequest(id);
          pendingEntry.onAbort?.();
          this.removeFromOutboundQueue(id);
          acknowledgeRpcRequest(id);
          reject(new Error("Request aborted"));
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        pendingEntry.onAbort = () => options.signal?.removeEventListener("abort", onAbort);
      }

      this.pending.set(id, pendingEntry);

      if (timeoutMs !== null) {
        trackRpcRequest(id, method, () => (pendingEntry.sentAt ? "in-flight" : "transport-queued"));
      }

      const pinned = socket ?? connection;
      if (pinned) {
        // Sensitive and connected-only payloads stay on the socket that was checked.
        // The normal queue may retry a send on a different socket.
        try {
          pendingEntry.sentAt = Date.now();
          pinned.send(encoded);
        } catch (cause) {
          if (timeout !== null) clearTimeout(timeout);
          pendingEntry.onAbort?.();
          this.pending.delete(id);
          acknowledgeRpcRequest(id);
          reject(asError(cause, "Could not send on the verified connection."));
        }
        return;
      }
      this.send({
        id,
        method,
        encoded,
        coalesceKey: options?.coalesceKey,
      });
    });
  }

  subscribe<C extends WsPushChannel>(
    channel: C,
    listener: PushListener<C>,
    options?: SubscribeOptions,
  ): () => void {
    let channelListeners = this.listeners.get(channel);
    if (!channelListeners) {
      channelListeners = new Set<(message: WsPush) => void>();
      this.listeners.set(channel, channelListeners);
    }

    const wrappedListener = (message: WsPush) => {
      listener(message as WsPushMessage<C>);
    };
    channelListeners.add(wrappedListener);

    if (options?.replayLatest) {
      const latest = this.latestPushByChannel.get(channel);
      if (latest) {
        wrappedListener(latest);
      }
    }

    return () => {
      channelListeners?.delete(wrappedListener);
      if (channelListeners?.size === 0) {
        this.listeners.delete(channel);
      }
    };
  }

  /** Resumes streams using caller-owned sequence watermarks after a new connection. */
  subscribeRpc<T>(
    method: string,
    input: () => unknown,
    decode: (value: unknown) => T,
    callback: (value: T) => void,
    onError: (error: Error) => void,
    onComplete?: () => void,
    onDisconnect?: () => void,
  ): () => void {
    try {
      this.assertEnvironmentMethod(method);
    } catch (error) {
      onError(asError(error, "Could not subscribe to server stream."));
      return () => {};
    }
    const subscription: RpcSubscription = {
      requestId: null,
      method,
      input,
      decode,
      receive: (value) => callback(value as T),
      onError,
      onComplete,
      onDisconnect,
    };
    this.rpcSubscriptions.add(subscription);
    if (this.state === "open") this.startRpcSubscription(subscription);
    return () => {
      this.rpcSubscriptions.delete(subscription);
      if (subscription.requestId !== null) {
        this.rpcSubscriptionsById.delete(subscription.requestId);
        this.interruptRpcRequest(subscription.requestId);
        subscription.requestId = null;
      }
    };
  }

  private assertEnvironmentMethod(method: string, payload?: unknown): void {
    if (this.profileError) throw this.profileError;
    if (this.environmentKind !== "t3") return;

    let unsupportedMethod = method;
    if (method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
      const command = payload as { type?: unknown; dispatchMode?: { type?: unknown } } | null;
      const type = command?.type;
      if (typeof type === "string") {
        if (stockT3Commands.has(type)) {
          if (type !== "message.dispatch" || command?.dispatchMode?.type === "start_immediately")
            return;
        }
        unsupportedMethod = `orchestration.${type}`;
      }
    } else if (stockT3Methods.has(method)) {
      return;
    }

    console.debug(`Blocked unsupported T3 RPC: ${unsupportedMethod}`);
    throw new UnsupportedOnT3Error(unsupportedMethod);
  }

  private interruptRpcRequest(requestId: string): void {
    if (
      this.protocol === "rpc" &&
      this.state === "open" &&
      this.ws?.readyState === WebSocket.OPEN
    ) {
      this.ws.send(JSON.stringify({ _tag: "Interrupt", requestId }));
    }
  }

  private startRpcSubscription(subscription: RpcSubscription): void {
    const id = String(this.nextId++);
    try {
      const payload = subscription.input();
      subscription.requestId = id;
      this.rpcSubscriptionsById.set(id, subscription);
      this.ws?.send(
        JSON.stringify({ _tag: "Request", id, tag: subscription.method, payload, headers: [] }),
      );
    } catch (cause) {
      this.rpcSubscriptionsById.delete(id);
      subscription.requestId = null;
      subscription.onError(asError(cause, "Could not subscribe to server stream."));
    }
  }

  getLatestPush<C extends WsPushChannel>(channel: C): WsPushMessage<C> | null {
    const latest = this.latestPushByChannel.get(channel);
    return latest ? (latest as WsPushMessage<C>) : null;
  }

  getOpenConnectionGeneration(): number | null {
    return this.state === "open" && this.ws?.readyState === WebSocket.OPEN
      ? this.connectionGeneration
      : null;
  }

  getState(): TransportState {
    return this.state;
  }

  onOpen(listener: () => void): () => void {
    this.openListeners.add(listener);
    if (this.state === "open") listener();
    return () => this.openListeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  reconnectAfterSystemResume(): void {
    if (this.disposed) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.ws;
    if (socket !== null) {
      socket.close();
      return;
    }
    this.reconnectAttempt = 0;
    this.connect();
  }

  private disconnectRpcSubscriptions(): void {
    for (const subscription of this.rpcSubscriptionsById.values()) {
      subscription.requestId = null;
      subscription.onDisconnect?.();
    }
    this.rpcSubscriptionsById.clear();
  }

  dispose() {
    this.releaseProfileListener?.();
    this.releaseLegacyOrigin?.();
    this.disposed = true;
    this.state = "disposed";
    for (const listener of this.closeListeners) listener();
    this.closeListeners.clear();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.connectionTimeoutTimer !== null) {
      clearTimeout(this.connectionTimeoutTimer);
      this.connectionTimeoutTimer = null;
    }
    for (const pending of this.pending.values()) {
      if (pending.timeout !== null) {
        clearTimeout(pending.timeout);
      }
      pending.onAbort?.();
      pending.reject(this.profileError ?? new Error("Transport disposed"));
    }
    for (const id of this.pending.keys()) acknowledgeRpcRequest(id);
    this.pending.clear();
    this.disconnectRpcSubscriptions();
    this.rpcSubscriptions.clear();
    this.latestPushByChannel.clear();
    this.outboundQueue.length = 0;
    this.openingSocket?.close();
    this.openingSocket = null;
    this.ws?.close();
    this.ws = null;
  }

  private async refreshManualTicket(environmentId: string) {
    const { resolveManualConnectionSocketUrl } = await import("./connection/manualConnections");
    if (this.profileError) throw this.profileError;
    if (this.disposed) throw new Error("Transport disposed");
    return resolveManualConnectionSocketUrl(environmentId);
  }

  private connect() {
    if (this.disposed) {
      return;
    }

    const environmentId = this.environmentId ?? this.directLink?.environmentId;
    if (environmentId && (this.reconnectAttempt > 0 || this.directLink?.url === null)) {
      if (this.refreshingRemoteTicket) return;
      this.refreshingRemoteTicket = true;
      const refresh = this.refreshUrl ?? (() => this.refreshManualTicket(environmentId));
      void refresh()
        .then((socketUrl) => {
          if (this.disposed) return;
          this.url = socketUrl;
          this.refreshingRemoteTicket = false;
          this.openSocket(true);
        })
        .catch((error) => {
          if (this.disposed) return;
          this.refreshingRemoteTicket = false;
          console.warn("Failed to refresh the remote WebSocket ticket", { error });
          this.scheduleReconnect();
        });
      return;
    }

    const desktopUrl =
      this.configuredUrl === undefined && !this.directLink && typeof window !== "undefined"
        ? window.desktopBridge?.getWsUrl()
        : undefined;
    if (this.protocol === "rpc" && desktopUrl && new URL(desktopUrl).searchParams.has("token")) {
      if (this.refreshingRemoteTicket) return;
      this.refreshingRemoteTicket = true;
      void Promise.resolve()
        .then(() => window.desktopBridge?.waitForBackendReady?.())
        .then(() => import("./desktopWebSocketAuth"))
        .then(({ authorizeDesktopWebSocket }) => authorizeDesktopWebSocket(desktopUrl))
        .then((url) => {
          this.refreshingRemoteTicket = false;
          this.url = url;
          this.openSocket(true);
        })
        .catch((error) => {
          this.refreshingRemoteTicket = false;
          // A backend that is still booting is not a legacy backend. Opening
          // failed sockets here triggers Chromium's own connection throttling.
          const status = error instanceof Error && "status" in error ? error.status : undefined;
          if (status === 404 || status === 405) {
            this.url = desktopUrl;
            this.openSocket(true);
          } else {
            this.scheduleReconnect();
          }
        });
      return;
    }
    this.openSocket();
  }

  private openSocket(useCurrentUrl = false) {
    if (this.disposed) return;

    this.state = this.reconnectAttempt > 0 ? "reconnecting" : "connecting";
    // Resolving the URL (a sync IPC to the desktop main) or constructing the
    // socket can throw — e.g. during a fresh `dev:desktop` launch when the
    // backend hasn't started yet. Those throw OUTSIDE the socket's event
    // listeners, so without this guard `scheduleReconnect` (only called from the
    // `close` listener below) would never run and the reconnect loop would die
    // permanently — leaving the renderer stuck until a manual refresh.
    let ws: WebSocket;
    try {
      if (!useCurrentUrl) {
        this.url = this.resolveUrl(this.configuredUrl);
      }
      this.url = this.withEnvironmentProtocol(this.url);
      if (
        this.protocol === "rpc" &&
        this.clientCapabilities.length &&
        this.environmentKind === "tabs"
      ) {
        const url = new URL(this.url);
        url.searchParams.set(CLIENT_CAPABILITIES_QUERY_PARAM, this.clientCapabilities.join(","));
        this.url = url.href;
      }
      ws = new WebSocket(this.url);
      this.openingSocket = ws;
    } catch {
      console.warn("WebSocket failed to initialize; scheduling reconnect");
      this.scheduleReconnect();
      return;
    }

    this.connectionTimeoutTimer = setTimeout(() => {
      console.warn("WebSocket connection timed out; forcefully closing");
      this.connectionTimeoutTimer = null;
      ws.close();
    }, 5000);

    ws.addEventListener("open", () => {
      if (this.disposed) return;
      if (this.openingSocket === ws) this.openingSocket = null;
      if (this.connectionTimeoutTimer !== null) {
        clearTimeout(this.connectionTimeoutTimer);
        this.connectionTimeoutTimer = null;
      }
      this.ws = ws;
      if (this.directLink?.url === null && this.directLink.environmentId) {
        this.releaseLegacyOrigin = bindLegacySocketOrigin(this.directLink.environmentId, this.url);
      }
      this.state = "open";
      this.hasOpened = true;
      this.connectionGeneration += 1;
      this.reconnectAttempt = 0;
      this.flushQueue();
      for (const listener of this.openListeners) listener();
      for (const subscription of this.rpcSubscriptions) this.startRpcSubscription(subscription);
    });

    ws.addEventListener("message", (event) => {
      if (!this.disposed) this.handleMessage(event.data);
    });

    ws.addEventListener("close", () => {
      const handshakeError =
        this.openingSocket === ws && this.environmentKind === "t3" && !this.disposed
          ? new Error(
              "Could not open the authenticated T3 Code connection. Reconnect and try again.",
            )
          : null;
      if (this.openingSocket === ws) this.openingSocket = null;
      if (this.connectionTimeoutTimer !== null) {
        clearTimeout(this.connectionTimeoutTimer);
        this.connectionTimeoutTimer = null;
      }
      if (this.ws === ws || handshakeError) {
        this.releaseLegacyOrigin?.();
        this.ws = null;
        for (const listener of this.closeListeners) listener();
        this.outboundQueue.length = 0;
        this.disconnectRpcSubscriptions();
        for (const [id, pending] of this.pending.entries()) {
          if (pending.timeout !== null) {
            clearTimeout(pending.timeout);
          }
          pending.onAbort?.();
          this.pending.delete(id);
          acknowledgeRpcRequest(id);
          pending.reject(handshakeError ?? new Error("WebSocket connection closed."));
        }
      }
      if (handshakeError) this.onHandshakeError?.(handshakeError);
      if (this.disposed) {
        this.state = "disposed";
        return;
      }
      this.state = "closed";
      this.scheduleReconnect();
    });

    ws.addEventListener("error", (event) => {
      // Log WebSocket errors for debugging. A `close` normally follows and
      // drives the reconnect, but a failed connection doesn't always deliver a
      // reliable `close` in every runtime — so schedule a reconnect here too.
      // `scheduleReconnect` is idempotent (guards on an in-flight timer), so the
      // subsequent `close` (if any) won't double-connect.
      console.warn("WebSocket connection error", { type: event.type });
      if (this.environmentKind === "t3" && this.openingSocket === ws) {
        ws.close();
        return;
      }
      if (this.ws !== ws && !this.disposed) {
        this.scheduleReconnect();
      }
    });
  }

  private handleMessage(raw: unknown) {
    if (this.protocol === "rpc") {
      this.handleRpcMessage(raw);
      return;
    }
    const result = decodeWsResponse(raw);
    if (Result.isFailure(result)) {
      console.warn("Dropped inbound WebSocket envelope", formatSchemaError(result.failure));
      return;
    }

    const message = result.success;
    if (isWsPushMessage(message)) {
      this.latestPushByChannel.set(message.channel, message);
      const channelListeners = this.listeners.get(message.channel);
      if (channelListeners) {
        for (const listener of channelListeners) {
          try {
            listener(message);
          } catch {
            // Swallow listener errors
          }
        }
      }
      return;
    }

    if (!isWebSocketResponseEnvelope(message)) {
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }

    if (pending.timeout !== null) {
      clearTimeout(pending.timeout);
    }
    pending.onAbort?.();
    this.pending.delete(message.id);
    acknowledgeRpcRequest(message.id);

    if (message.error) {
      const err = new Error(message.error.message);
      if ("phase" in message.error && message.error.phase) {
        (err as any).phase = message.error.phase;
      }
      if ("createdCommitSha" in message.error && message.error.createdCommitSha) {
        (err as any).createdCommitSha = message.error.createdCommitSha;
      }
      pending.reject(err);
      return;
    }

    pending.resolve(message.result);
  }

  private handleRpcMessage(raw: unknown): void {
    try {
      const decoded = decodeRpcEnvelope(typeof raw === "string" ? raw : String(raw));
      if (Result.isFailure(decoded)) throw new Error(formatSchemaError(decoded.failure));
      const message = decoded.success;
      if (message._tag === "Ping") {
        this.ws?.send(JSON.stringify({ _tag: "Pong" }));
        return;
      }
      if (message._tag === "Defect" || message._tag === "ClientProtocolError") {
        const error = rpcError(
          message._tag === "Defect" ? message.defect : message.error,
          "Server RPC protocol failed.",
        );
        for (const [id, pending] of this.pending) {
          if (pending.timeout !== null) clearTimeout(pending.timeout);
          pending.onAbort?.();
          acknowledgeRpcRequest(id);
          pending.reject(error);
        }
        this.pending.clear();
        this.outboundQueue.length = 0;
        for (const subscription of this.rpcSubscriptionsById.values()) {
          subscription.requestId = null;
          subscription.onError(error);
        }
        this.rpcSubscriptionsById.clear();
        return;
      }
      if (message._tag === "Pong") return;
      const id = String(message.requestId);
      const subscription = this.rpcSubscriptionsById.get(id);
      if (message._tag === "Chunk" && Array.isArray(message.values) && subscription) {
        try {
          // Validate the entire chunk before callbacks advance the resume watermark.
          const values = message.values.map(subscription.decode);
          for (const value of values) subscription.receive(value);
          this.ws?.send(JSON.stringify({ _tag: "Ack", requestId: message.requestId }));
        } catch (cause) {
          this.rpcSubscriptionsById.delete(id);
          subscription.requestId = null;
          this.ws?.send(JSON.stringify({ _tag: "Interrupt", requestId: message.requestId }));
          subscription.onError(asError(cause, "Invalid server stream item."));
        }
        return;
      }
      if (message._tag === "Chunk" && Array.isArray(message.values)) {
        const pending = this.pending.get(id);
        if (!pending?.onChunk) return;
        try {
          pending.onChunk(message.values);
          this.ws?.send(JSON.stringify({ _tag: "Ack", requestId: message.requestId }));
        } catch (cause) {
          this.pending.delete(id);
          if (pending.timeout !== null) clearTimeout(pending.timeout);
          pending.onAbort?.();
          acknowledgeRpcRequest(id);
          this.interruptRpcRequest(id);
          pending.reject(asError(cause, "Invalid operation progress."));
        }
        return;
      }
      if (message._tag !== "Exit" || !message.exit || typeof message.exit !== "object") return;
      const error =
        message.exit._tag === "Failure"
          ? rpcError(
              message.exit.cause
                .map((entry) =>
                  entry._tag === "Fail"
                    ? entry.error
                    : entry._tag === "Die"
                      ? entry.defect
                      : undefined,
                )
                .find((value) => value !== undefined),
              "Server request failed.",
            )
          : null;
      if (subscription) {
        this.rpcSubscriptionsById.delete(id);
        subscription.requestId = null;
        if (error) subscription.onError(error);
        else subscription.onComplete?.();
        return;
      }
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (pending.timeout !== null) clearTimeout(pending.timeout);
      pending.onAbort?.();
      acknowledgeRpcRequest(id);
      if (error) pending.reject(error);
      else if (message.exit._tag === "Success") pending.resolve(message.exit.value);
      else pending.reject(new Error("Invalid server RPC exit."));
    } catch (cause) {
      console.warn("Dropped inbound RPC envelope", asError(cause, "Invalid RPC envelope.").message);
    }
  }

  private send(queuedMessage: QueuedOutboundMessage) {
    if (this.disposed) {
      return;
    }

    if (queuedMessage.coalesceKey) {
      const existingIdx = this.outboundQueue.findIndex(
        (msg) => msg.coalesceKey === queuedMessage.coalesceKey,
      );
      if (existingIdx !== -1) {
        const existing = this.outboundQueue[existingIdx]!;
        this.outboundQueue.splice(existingIdx, 1);
        const oldPending = this.pending.get(existing.id);
        if (oldPending) {
          if (oldPending.timeout !== null) clearTimeout(oldPending.timeout);
          oldPending.onAbort?.();
          this.pending.delete(existing.id);
          acknowledgeRpcRequest(existing.id);
          oldPending.resolve(undefined);
        }
      }
    }

    this.outboundQueue.push(queuedMessage);
    try {
      this.flushQueue();
    } catch {
      // Swallow: flushQueue has queued the message for retry on reconnect
    }
  }

  private removeFromOutboundQueue(id: string) {
    const idx = this.outboundQueue.findIndex((item) => item.id === id);
    if (idx !== -1) {
      this.outboundQueue.splice(idx, 1);
    }
  }

  private flushQueue() {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      return;
    }

    while (this.outboundQueue.length > 0) {
      const message = this.outboundQueue.shift();
      if (!message) {
        continue;
      }
      try {
        const pending = this.pending.get(message.id);
        if (pending) {
          pending.sentAt = Date.now();
        }
        this.ws.send(message.encoded);
      } catch (error) {
        this.outboundQueue.unshift(message);
        throw asError(error, "Failed to send WebSocket request.");
      }
    }
  }

  private scheduleReconnect() {
    if (this.disposed || this.reconnectTimer !== null) {
      return;
    }

    // The desktop loopback server is still booting on the first connection.
    // Remote-outage backoff here added seconds after the local server was ready.
    // Keep the bounded fast path local and return to normal backoff after open.
    let waitingForDesktopStartup = false;
    try {
      waitingForDesktopStartup =
        !this.hasOpened &&
        Date.now() - this.connectionStartedAt < 5_000 &&
        typeof window !== "undefined" &&
        Boolean(window.desktopBridge) &&
        ["127.0.0.1", "localhost", "[::1]"].includes(new URL(this.url).hostname);
    } catch {
      // URL validation and connection errors retain normal retry behaviour.
    }
    const delay = waitingForDesktopStartup
      ? 100
      : (RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)] ??
        RECONNECT_DELAYS_MS[0]!);

    if (!waitingForDesktopStartup) this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
