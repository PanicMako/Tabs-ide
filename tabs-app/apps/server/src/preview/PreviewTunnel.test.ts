import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthTerminalOperateScope,
  PREVIEW_TUNNEL_PATH,
  ThreadId,
  type AuthEnvironmentScope,
  type DiscoveredLocalServer,
} from "@tabs/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as Net from "node:net";
import { HttpRouter, HttpServer } from "effect/unstable/http";
import { describe } from "vitest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as PortScanner from "./PortScanner.ts";
import * as PreviewTunnel from "./PreviewTunnel.ts";

const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");

function makeServer(
  port: number,
  threadId: ThreadId | null,
  terminalId = "term-1",
): DiscoveredLocalServer {
  return {
    host: "localhost",
    port,
    url: `http://localhost:${port}`,
    processName: "node",
    pid: 1234,
    terminal: threadId ? { threadId, terminalId } : null,
    ...(threadId ? { canStop: true } : {}),
  };
}

function listenTcpEcho(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = Net.createServer((socket) => {
      socket.on("data", (chunk) => socket.write(chunk));
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Expected TCP address"));
        return;
      }
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function unusedLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = Net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Expected TCP address")));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

const makeHarness = (options: {
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly authError?: EnvironmentAuth.ServerAuthCredentialError;
  readonly initialServers: ReadonlyArray<DiscoveredLocalServer>;
  readonly serverPort?: number;
  readonly verifyConnection?: (clientPort: number) => boolean;
}) => {
  let currentServers = [...options.initialServers];
  let active = true;
  const sessionId = AuthSessionId.make("sess-1");
  const changes = Effect.runSync(PubSub.unbounded<SessionStore.SessionCredentialChange>());
  const sessionService = {
    streamChanges: Stream.fromPubSub(changes),
    listActive: () => Effect.sync(() => (active ? [{ sessionId }] : [])),
  } as unknown as SessionStore.SessionStore["Service"];
  const listeners = new Set<
    (servers: ReadonlyArray<DiscoveredLocalServer>) => Effect.Effect<void>
  >();

  const authService = {
    authenticateWebSocketUpgrade: () =>
      options.authError
        ? Effect.fail(options.authError)
        : Effect.succeed({
            sessionId,
            subject: "desktop",
            method: "websocket-ticket",
            scopes: options.scopes ?? [AuthTerminalOperateScope],
            expiresAt: DateTime.makeUnsafe(Date.now() + 60_000),
          }),
  } as unknown as EnvironmentAuth.EnvironmentAuth["Service"];

  const portDiscoveryService = {
    scan: () => Effect.succeed(currentServers),
    retain: Effect.void,
    verifyTunnelListener: (
      _listener: PortScanner.PreviewTunnelListener,
      connection?: { clientPort: number },
    ) =>
      Effect.succeed(
        connection && options.verifyConnection?.(connection.clientPort) === false
          ? null
          : "127.0.0.1",
      ),
    subscribe: (
      _input: {
        readonly configuredUrls: ReadonlyArray<string>;
        readonly initialSnapshot?: ReadonlyArray<DiscoveredLocalServer>;
      },
      listener: (servers: ReadonlyArray<DiscoveredLocalServer>) => Effect.Effect<void>,
    ) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          listeners.add(listener);
        }),
        () =>
          Effect.sync(() => {
            listeners.delete(listener);
          }),
      ),
    stopServer: () => Effect.void,
    registerTerminalProcesses: () => Effect.void,
    unregisterTerminal: () => Effect.void,
  } as unknown as PortScanner.PortDiscovery["Service"];

  const serverConfigService = {
    port: options.serverPort ?? 3773,
  } as unknown as ServerConfig.ServerConfig["Service"];

  const servicesLayer = Layer.mergeAll(
    Layer.succeed(EnvironmentAuth.EnvironmentAuth, authService),
    Layer.succeed(SessionStore.SessionStore, sessionService),
    Layer.succeed(PortScanner.PortDiscovery, portDiscoveryService),
    Layer.succeed(ServerConfig.ServerConfig, serverConfigService),
  );

  const layer = PreviewTunnel.layer.pipe(Layer.provideMerge(servicesLayer));

  const emitDiscovery = async (servers: ReadonlyArray<DiscoveredLocalServer>) => {
    currentServers = [...servers];
    for (const listener of listeners) {
      await Effect.runPromise(listener(currentServers));
    }
  };

  const revoke = async () => {
    active = false;
    await Effect.runPromise(PubSub.publish(changes, { type: "clientRemoved", sessionId }));
  };
  return { layer, servicesLayer, emitDiscovery, revoke };
};

const withLiveTunnelServer = (
  options: Parameters<typeof makeHarness>[0],
  run: (ctx: {
    wsBaseUrl: string;
    httpBaseUrl: string;
    emitDiscovery: (servers: ReadonlyArray<DiscoveredLocalServer>) => Promise<void>;
    revoke: () => Promise<void>;
  }) => Promise<void>,
) => {
  const { layer, servicesLayer, emitDiscovery, revoke } = makeHarness(options);
  return Effect.gen(function* () {
    yield* Layer.build(
      HttpRouter.serve(layer, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provide(servicesLayer),
      ),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as { readonly _tag: string; readonly port: number };
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    yield* Effect.promise(() =>
      run({
        wsBaseUrl: `ws://${host}:${address.port}${PREVIEW_TUNNEL_PATH}`,
        httpBaseUrl: `http://${host}:${address.port}${PREVIEW_TUNNEL_PATH}`,
        emitDiscovery,
        revoke,
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest), Effect.provide(servicesLayer));
};

function expectWebSocketRejected(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const cleanup = () => {
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onRejected);
      socket.removeEventListener("close", onRejected);
    };
    const onOpen = () => {
      cleanup();
      socket.close();
      reject(new Error(`Expected WebSocket connection to ${url} to be rejected`));
    };
    const onRejected = () => {
      cleanup();
      resolve();
    };
    socket.addEventListener("open", onOpen);
    socket.addEventListener("error", onRejected);
    socket.addEventListener("close", onRejected);
  });
}

describe("PreviewTunnel", () => {
  it("returns 426 for non-WebSocket HTTP requests", async () => {
    const harness = makeHarness({ initialServers: [] });
    const { handler, dispose } = HttpRouter.toWebHandler(harness.layer, { disableLogger: true });
    try {
      const response = await handler(
        new Request(
          `http://tabs.test${PREVIEW_TUNNEL_PATH}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=3000`,
        ),
      );
      expect(response.status).toBe(426);
    } finally {
      await dispose();
    }
  });

  it("requires authentication and AuthTerminalOperateScope before dialing", async () => {
    const echo = await listenTcpEcho();
    const unauth = makeHarness({
      initialServers: [makeServer(echo.port, threadA)],
      authError: new EnvironmentAuth.ServerAuthMissingCredentialError({}),
    });
    const readOnly = makeHarness({
      initialServers: [makeServer(echo.port, threadA)],
      scopes: [AuthOrchestrationReadScope],
    });
    const unauthHandler = HttpRouter.toWebHandler(unauth.layer, { disableLogger: true });
    const readOnlyHandler = HttpRouter.toWebHandler(readOnly.layer, { disableLogger: true });
    try {
      const r1 = await unauthHandler.handler(
        new Request(
          `http://tabs.test${PREVIEW_TUNNEL_PATH}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=${echo.port}`,
          { headers: { upgrade: "websocket" } },
        ),
      );
      expect(r1.status).toBe(401);

      const r2 = await readOnlyHandler.handler(
        new Request(
          `http://tabs.test${PREVIEW_TUNNEL_PATH}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=${echo.port}`,
          { headers: { upgrade: "websocket" } },
        ),
      );
      expect(r2.status).toBe(403);
    } finally {
      await Promise.all([unauthHandler.dispose(), readOnlyHandler.dispose(), echo.close()]);
    }
  });

  it.live(
    "bridges discovered thread-owned loopback ports and rejects unowned, wrong-thread, and server ports",
    () =>
      Effect.promise(() => listenTcpEcho()).pipe(
        Effect.flatMap((echo) =>
          withLiveTunnelServer(
            {
              initialServers: [makeServer(echo.port, threadA, "term-a"), makeServer(9999, null)],
              serverPort: 3773,
            },
            async ({ wsBaseUrl }) => {
              // Wrong thread, unowned port, server port, missing threadId, and wrong terminalId must reject.
              await expectWebSocketRejected(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadB}&terminalId=term-a&port=${echo.port}`,
              );
              await expectWebSocketRejected(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=9999`,
              );
              await expectWebSocketRejected(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=3773`,
              );
              await expectWebSocketRejected(`${wsBaseUrl}?wsTicket=test&port=${echo.port}`);
              await expectWebSocketRejected(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=other-term&port=${echo.port}`,
              );
              await expectWebSocketRejected(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-a&port=${echo.port}&pid=5555`,
              );
              await expectWebSocketRejected(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-a&port=${echo.port}&pid=1234&pid=5555`,
              );

              // Matching thread-owned port and expected PID bridge bidirectional bytes.
              await new Promise<void>((resolve, reject) => {
                const ws = new WebSocket(
                  `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-a&port=${echo.port}&pid=1234`,
                );
                ws.binaryType = "arraybuffer";
                ws.addEventListener("open", () => {
                  ws.send(new TextEncoder().encode("hello-remote-preview"));
                });
                ws.addEventListener("message", ({ data }) => {
                  const text = new TextDecoder().decode(
                    data instanceof ArrayBuffer ? data : new Uint8Array(0),
                  );
                  try {
                    expect(text).toBe("hello-remote-preview");
                    ws.close();
                    resolve();
                  } catch (err) {
                    reject(err);
                  }
                });
                ws.addEventListener("error", () => reject(new Error("WebSocket failed")));
              });
            },
          ).pipe(Effect.ensuring(Effect.promise(() => echo.close()))),
        ),
      ),
  );

  it.live("closes open tunnel sockets when the terminal listener PID changes", () =>
    Effect.promise(() => listenTcpEcho()).pipe(
      Effect.flatMap((echo) =>
        withLiveTunnelServer(
          {
            initialServers: [makeServer(echo.port, threadA, "term-a")],
          },
          async ({ wsBaseUrl, emitDiscovery }) => {
            await new Promise<void>((resolve, reject) => {
              const ws = new WebSocket(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-a&port=${echo.port}`,
              );
              let closedAfterStale = false;
              ws.addEventListener("open", () => {
                void emitDiscovery([{ ...makeServer(echo.port, threadA, "term-a"), pid: 1235 }]);
              });
              ws.addEventListener("close", () => {
                closedAfterStale = true;
                resolve();
              });
              ws.addEventListener("error", () => {
                if (!closedAfterStale) reject(new Error("Unexpected WebSocket error"));
              });
            });
          },
        ).pipe(Effect.ensuring(Effect.promise(() => echo.close()))),
      ),
    ),
  );

  it.live("refuses the upgrade when the actual connection owner cannot be verified", () =>
    Effect.promise(() => listenTcpEcho()).pipe(
      Effect.flatMap((echo) =>
        withLiveTunnelServer(
          {
            initialServers: [makeServer(echo.port, threadA)],
            verifyConnection: () => false,
          },
          ({ wsBaseUrl }) =>
            expectWebSocketRejected(
              `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=${echo.port}`,
            ),
        ).pipe(Effect.ensuring(Effect.promise(() => echo.close()))),
      ),
    ),
  );

  it.live("closes a tunnel when the authenticating session is revoked", () =>
    Effect.promise(() => listenTcpEcho()).pipe(
      Effect.flatMap((echo) =>
        withLiveTunnelServer(
          { initialServers: [makeServer(echo.port, threadA)] },
          async ({ wsBaseUrl, revoke }) => {
            await new Promise<void>((resolve, reject) => {
              const ws = new WebSocket(
                `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=${echo.port}`,
              );
              ws.addEventListener("open", () => {
                void revoke();
              });
              ws.addEventListener("close", () => resolve());
              ws.addEventListener("error", () => reject(new Error("Unexpected WebSocket error")));
            });
            await expectWebSocketRejected(
              `${wsBaseUrl}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=${echo.port}`,
            );
          },
        ).pipe(Effect.ensuring(Effect.promise(() => echo.close()))),
      ),
    ),
  );

  it("reports connection refusal header when nothing listens on the discovered port", async () => {
    const deadPort = await unusedLoopbackPort();
    const harness = makeHarness({
      initialServers: [makeServer(deadPort, threadA)],
    });
    const { handler, dispose } = HttpRouter.toWebHandler(harness.layer, { disableLogger: true });
    try {
      const response = await handler(
        new Request(
          `http://tabs.test${PREVIEW_TUNNEL_PATH}?wsTicket=test&threadId=${threadA}&terminalId=term-1&port=${deadPort}`,
          {
            headers: { upgrade: "websocket" },
          },
        ),
      );
      expect(response.status).toBe(502);
      expect(response.headers.get(PreviewTunnel.PREVIEW_TUNNEL_PORT_REFUSED_HEADER)).toBe("1");
    } finally {
      await dispose();
    }
  });
});
