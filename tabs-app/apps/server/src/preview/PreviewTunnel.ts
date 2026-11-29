/**
 * Authenticated WebSocket-to-loopback TCP tunnel for desktop remote previews.
 *
 * Only accepts connections to loopback ports actively discovered and owned by a
 * terminal on the requested thread, never acting as a general destination proxy
 * or tunneling into the Tabs server's own listening port.
 */
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  AuthTerminalOperateScope,
  PREVIEW_TUNNEL_PATH,
  type DiscoveredLocalServer,
} from "@tabs/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import * as net from "node:net";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import * as PortScanner from "./PortScanner.ts";

const CONNECT_TIMEOUT_MS = 5_000;
const MAX_NODE_TIMEOUT_MS = 0x7fff_ffff;

/** Set when the environment was reached but nothing is listening on the requested loopback port. */
export const PREVIEW_TUNNEL_PORT_REFUSED_HEADER = "x-tabs-tunnel-port-refused";

const isWebSocketUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.upgrade?.toLowerCase() === "websocket";

function parseRequestUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl, "http://localhost");
  } catch {
    return null;
  }
}

export function parsePreviewTunnelTarget(rawUrl: string): {
  readonly port: number;
  readonly threadId: string;
  readonly terminalId: string;
  readonly pid?: number;
} | null {
  const parsed = parseRequestUrl(rawUrl);
  if (!parsed) return null;

  const portParam = parsed.searchParams.get("port");
  if (!portParam || !/^\d+$/u.test(portParam)) return null;
  const port = Number(portParam);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;

  const threadId = parsed.searchParams.get("threadId")?.trim() ?? "";
  if (threadId.length === 0) return null;

  const terminalId = parsed.searchParams.get("terminalId")?.trim();
  if (!terminalId) return null;

  const pidParams = parsed.searchParams.getAll("pid");
  if (pidParams.length === 0) return { port, threadId, terminalId };
  const pid = Number(pidParams[0]);
  if (
    pidParams.length !== 1 ||
    !/^\d+$/u.test(pidParams[0]!) ||
    !Number.isSafeInteger(pid) ||
    pid <= 1
  ) {
    return null;
  }
  return { port, threadId, terminalId, pid };
}

export function isMatchingDiscoveredThreadPort(
  server: DiscoveredLocalServer,
  target: {
    readonly port: number;
    readonly threadId: string;
    readonly terminalId: string;
    readonly pid?: number;
  },
): boolean {
  return (
    server.port === target.port &&
    (target.pid === undefined || server.pid === target.pid) &&
    server.terminal?.threadId === target.threadId &&
    server.terminal.terminalId === target.terminalId
  );
}

function connectSingleLoopback(
  host: PortScanner.PreviewTunnelHost,
  port: number,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    // Keep bytes local until a fresh socket lookup verifies the accepted endpoint.
    socket.pause();
    socket.on("error", () => socket.destroy());
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error("Loopback connection timed out."), { code: "ETIMEDOUT" }));
    }, CONNECT_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("connect", onConnect);
      socket.off("error", onError);
    };
    const onConnect = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (cause: Error) => {
      cleanup();
      socket.destroy();
      reject(cause);
    };

    socket.once("connect", onConnect);
    socket.once("error", onError);
  });
}

function errorCode(cause: unknown): string | undefined {
  return cause instanceof Error ? (cause as NodeJS.ErrnoException).code : undefined;
}

function connectLoopbackTcp(host: PortScanner.PreviewTunnelHost, port: number) {
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () => connectSingleLoopback(host, port),
      catch: (cause) => cause,
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );
}

const authenticateTunnel = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateWebSocketUpgrade(request).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        if (EnvironmentAuth.isServerAuthCredentialError(error)) {
          return yield* failEnvironmentAuthInvalid(
            EnvironmentAuth.serverAuthCredentialReason(error),
            EnvironmentAuth.serverAuthDpopFailureReason(error),
          );
        }
        return yield* failEnvironmentInternal("internal_error", error);
      }),
    ),
  );
  if (!session.scopes.includes(AuthTerminalOperateScope)) {
    return yield* failEnvironmentScopeRequired(AuthTerminalOperateScope);
  }
  return session;
});

const handlePreviewTunnelRequest = Effect.fn("PreviewTunnel.handle")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!isWebSocketUpgrade(request)) {
    return HttpServerResponse.text("WebSocket upgrade required", { status: 426 });
  }

  if (!parseRequestUrl(request.url)?.searchParams.get("wsTicket")?.trim()) {
    return HttpServerResponse.text("WebSocket ticket required", { status: 401 });
  }
  const session = yield* authenticateTunnel;
  const target = parsePreviewTunnelTarget(request.url);
  if (!target) {
    return HttpServerResponse.text("Missing or invalid tunnel target parameters", { status: 400 });
  }

  const config = yield* ServerConfig.ServerConfig;
  if (target.port === config.port) {
    return HttpServerResponse.text("Refusing loopback tunnel to server control port", {
      status: 403,
    });
  }

  const portDiscovery = yield* PortScanner.PortDiscovery;
  const sessions = yield* SessionStore.SessionStore;
  const invalidated = yield* Deferred.make<void>();
  const rejectUnverified = () =>
    HttpServerResponse.text("Requested port is not an active discovered terminal port", {
      status: 403,
    });
  const rejectInactive = () =>
    HttpServerResponse.text("Session expired or revoked", { status: 401 });
  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* sessions.streamChanges.pipe(
        Stream.filter(
          (change) => change.type === "clientRemoved" && change.sessionId === session.sessionId,
        ),
        Stream.take(1),
        Stream.runForEach(() => Deferred.succeed(invalidated, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );

      const discovered = yield* portDiscovery.scan([]);
      const server = discovered.find((entry) => isMatchingDiscoveredThreadPort(entry, target));
      if (server?.pid == null) return rejectUnverified();
      const listener = { ...target, pid: server.pid };
      const host = yield* portDiscovery.verifyTunnelListener(listener);
      if (!host) return rejectUnverified();

      yield* portDiscovery.subscribe({ configuredUrls: [], initialSnapshot: discovered }, (next) =>
        next.some(
          (entry) => entry.pid === listener.pid && isMatchingDiscoveredThreadPort(entry, target),
        )
          ? Effect.void
          : Deferred.succeed(invalidated, undefined).pipe(Effect.ignore),
      );
      yield* portDiscovery.retain;
      const upstreamRaw = yield* connectLoopbackTcp(host, target.port);
      const clientPort = upstreamRaw.localPort;
      if (
        upstreamRaw.localAddress !== host ||
        upstreamRaw.remoteAddress !== host ||
        upstreamRaw.remotePort !== target.port ||
        !clientPort ||
        !(yield* portDiscovery.verifyTunnelListener(listener, { host, clientPort })) ||
        upstreamRaw.destroyed ||
        (yield* Deferred.isDone(invalidated))
      ) {
        return rejectUnverified();
      }

      // The subscription starts before lookup. Check once again for revocation between ticket
      // consumption and subscription startup so the handshake never depends on a missed event.
      const active = yield* sessions.listActive().pipe(
        Effect.map((clients) => clients.some((client) => client.sessionId === session.sessionId)),
        Effect.orElseSucceed(() => false),
      );
      if (!active) return rejectInactive();
      if (yield* Deferred.isDone(invalidated)) return rejectUnverified();

      if (session.expiresAt) {
        const remainingMs = session.expiresAt.epochMilliseconds - Date.now();
        if (remainingMs <= 0) {
          return rejectInactive();
        }
        if (remainingMs <= MAX_NODE_TIMEOUT_MS) {
          yield* Effect.sleep(Duration.millis(remainingMs)).pipe(
            Effect.andThen(Deferred.succeed(invalidated, undefined)),
            Effect.ignore,
            Effect.forkScoped,
          );
        }
      }

      const client = yield* request.upgrade;
      const upstream = yield* NodeSocket.fromDuplex(Effect.succeed(upstreamRaw));
      const writeToClient = yield* client.writer;
      const writeToUpstream = yield* upstream.writer;
      yield* Effect.raceFirst(
        Deferred.await(invalidated),
        Effect.raceFirst(
          upstream.runRaw((chunk) => writeToClient(chunk), {
            onOpen: Effect.sync(() => {
              upstreamRaw.resume();
            }),
          }),
          client.runRaw((chunk) => writeToUpstream(chunk)),
        ),
      ).pipe(Effect.ignoreCause);

      return HttpServerResponse.empty();
    }),
  ).pipe(
    Effect.catch((cause) => {
      const refused = errorCode(cause) === "ECONNREFUSED";
      return Effect.succeed(
        HttpServerResponse.text("Failed to connect to local preview port", {
          status: 502,
          ...(refused ? { headers: { [PREVIEW_TUNNEL_PORT_REFUSED_HEADER]: "1" } } : {}),
        }),
      );
    }),
  );
});

export const layer = HttpRouter.add("GET", PREVIEW_TUNNEL_PATH, handlePreviewTunnelRequest);
