import { describe, expect, it } from "vitest";
import * as NodeNet from "node:net";
import {
  CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS,
  PREVIEW_URL_MAX_LENGTH,
  ThreadId,
  type DiscoveredLocalServer,
} from "@tabs/contracts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Net from "@tabs/shared/Net";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { FetchHttpClient } from "effect/unstable/http";

import * as PortScanner from "./PortScanner";

const mockHtmlFetch = Object.assign(
  async () => new Response("<html></html>", { headers: { "content-type": "text/html" } }),
  { preconnect: () => {} },
);

describe("PortScanner parsing", () => {
  it("parses lsof output correctly", () => {
    const rawLsof = [
      "p1234",
      "cnode",
      "n*:5173",
      "n127.0.0.1:3000",
      "p5678",
      "cpython",
      "n[::1]:8000",
    ].join("\n");

    const terminalMap = new Map([[1234, { threadId: "thread-1" as any, terminalId: "term-1" }]]);

    const servers = PortScanner.parseLsofOutput(rawLsof, terminalMap);
    expect(servers).toHaveLength(3);
    expect(servers[0]).toEqual({
      host: "localhost",
      port: 3000,
      url: "http://localhost:3000",
      processName: "node",
      pid: 1234,
      terminal: { threadId: "thread-1", terminalId: "term-1" },
    });
    expect(servers[1]?.port).toBe(5173);
    expect(servers[1]?.terminal).toEqual({ threadId: "thread-1", terminalId: "term-1" });
    expect(servers[2]?.port).toBe(8000);
    expect(servers[2]?.terminal).toBeNull();
  });

  it("parses windows listener output correctly", () => {
    const rawWindows = [
      "127.0.0.1|3000|1234|node",
      "0.0.0.0|5173|5678|vite",
      "::|8080|9999|java",
      "192.168.1.50|9999|1111|other",
    ].join("\n");

    const servers = PortScanner.parseWindowsListenerOutput(rawWindows);
    expect(servers).toHaveLength(3);
    expect(servers.map((s) => s.port)).toEqual([3000, 5173, 8080]);
    expect(servers[0]?.processName).toBe("node");
    expect(servers[1]?.processName).toBe("vite");
  });

  it("discovers Windows IPv4 and IPv6 listeners independently of the localized state", () => {
    const raw = [
      "TCP  127.0.0.1:5173  0.0.0.0:0  ECOUTE  1234",
      "TCP  [::]:4300  [::]:0  LISTENING  2345",
      "TCP  [::1]:5173  [::]:0  LISTENING  1234",
      "TCP  0.0.0.0:7000  0.0.0.0:0  LISTENING  3456",
      "TCP  [::]:7000  [::]:0  LISTENING  4567",
      "TCP  127.0.0.1:6873  127.0.0.1:5173  ESTABLISHED  8888",
      "TCP  192.168.1.10:8000  0.0.0.0:0  LISTENING  9000",
      "UDP  127.0.0.1:9988  *:*  7777",
    ].join("\r\n");
    const owner = { threadId: ThreadId.makeUnsafe("thread"), terminalId: "terminal" };
    const parsed = PortScanner.parseWindowsNetstatListeners(
      raw,
      new Map([[1234, owner]]),
      new Set([1234]),
    );
    expect(
      parsed.map(({ port, pid, terminal, canStop }) => ({ port, pid, terminal, canStop })),
    ).toEqual([
      { port: 4300, pid: 2345, terminal: null, canStop: undefined },
      { port: 5173, pid: 1234, terminal: owner, canStop: true },
      { port: 7000, pid: null, terminal: null, canStop: undefined },
    ]);

    const ambiguous = PortScanner.parseWindowsNetstatListeners(
      [
        "TCP  127.0.0.1:5173  0.0.0.0:0  LISTENING  1234",
        "TCP  [::1]:5173  [::]:0  LISTENING  9999",
      ].join("\r\n"),
      new Map([[1234, owner]]),
      new Set([1234]),
    );
    expect(ambiguous).toMatchObject([{ port: 5173, pid: null, terminal: null }]);
    expect(ambiguous[0]?.canStop).toBeUndefined();
  });

  it("filters non-local or invalid lsof ports", () => {
    expect(PortScanner.parsePortFromLsofName("*:5173")).toBe(5173);
    expect(PortScanner.parsePortFromLsofName("127.0.0.1:3000")).toBe(3000);
    expect(PortScanner.parsePortFromLsofName("localhost:8080")).toBe(8080);
    expect(PortScanner.parsePortFromLsofName("[::1]:4000")).toBe(4000);
    expect(PortScanner.parsePortFromLsofName("192.168.1.1:8000")).toBeNull();
    expect(PortScanner.parsePortFromLsofName("*:invalid")).toBeNull();
    expect(PortScanner.parsePortFromLsofName("")).toBeNull();
  });
});

describe("PortDiscovery Service", () => {
  it("verifies the selected listener family and the exact accepted socket owner", async () => {
    const listener = { threadId: "remote", terminalId: "term-1", pid: 1234, port: 5173 };
    let connectedOwner = listener.pid;
    let parent = process.pid;
    let truncated = false;
    const mockProcessRunner = Layer.succeed(PortScanner.PortDiscoveryProcessRunner, {
      run: ({ command, args }) =>
        Effect.sync(() => ({
          stdout:
            command === "ps"
              ? `1234 1233\n1233 ${parent}\n`
              : args.includes("-sTCP:ESTABLISHED")
                ? `p${connectedOwner}\nf10\ntIPv6\nn[::1]:5173->[::1]:40000\n`
                : "p1235\nf10\ntIPv4\nn*:5173\np1234\nf11\ntIPv6\nn*:5173\n",
          code: 0,
          stderr: "",
          stdoutTruncated: truncated,
        })),
    });
    const testLayer = Layer.effect(PortScanner.PortDiscovery, PortScanner.make).pipe(
      Layer.provide(
        Layer.mergeAll(
          mockProcessRunner,
          Net.layer,
          Layer.succeed(HostProcessPlatform, "darwin"),
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockHtmlFetch)),
          ),
        ),
      ),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const discovery = yield* PortScanner.PortDiscovery;
        const connection = { host: "::1", clientPort: 40000 } as const;
        expect(yield* discovery.verifyTunnelListener(listener)).toBeNull();

        yield* discovery.registerTerminalProcesses({
          ...listener,
          processIds: [listener.pid],
          terminalPid: 1233,
        });
        expect(yield* discovery.verifyTunnelListener(listener)).toBe("::1");
        expect(yield* discovery.verifyTunnelListener(listener, connection)).toBe("::1");
        expect(
          yield* discovery.verifyTunnelListener(listener, { ...connection, clientPort: 40001 }),
        ).toBeNull();

        connectedOwner = 1235;
        expect(yield* discovery.verifyTunnelListener(listener, connection)).toBeNull();

        connectedOwner = listener.pid;
        parent = process.pid + 1;
        expect(yield* discovery.verifyTunnelListener(listener, connection)).toBeNull();

        truncated = true;
        expect(yield* discovery.verifyTunnelListener(listener)).toBeNull();
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("scans and discovers servers with web probing", async () => {
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("5173")) {
        return new Response("<!DOCTYPE html><html><body>App</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof globalThis.fetch;

    const mockProcessRunner = Layer.succeed(PortScanner.PortDiscoveryProcessRunner, {
      run: () =>
        Effect.succeed({
          stdout: "p1234\ncnode\nn*:5173\np5678\ncother\nn*:9999\n",
          stderr: "",
        }),
    });

    const mockNet = Layer.succeed(Net.NetService, {
      canListenOnHost: () => Effect.succeed(true),
      isPortAvailableOnLoopback: () => Effect.succeed(true),
      hasListenerOnHost: () => Effect.succeed(false),
      reserveLoopbackPort: () => Effect.succeed(40_000),
      findAvailablePort: (preferred) => Effect.succeed(preferred),
    });

    const testLayer = Layer.effect(PortScanner.PortDiscovery, PortScanner.make).pipe(
      Layer.provide(
        Layer.mergeAll(
          mockProcessRunner,
          mockNet,
          Layer.succeed(HostProcessPlatform, "darwin"),
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
          ),
        ),
      ),
    );

    const program = Effect.gen(function* () {
      const discovery = yield* PortScanner.PortDiscovery;
      return yield* discovery.scan();
    }).pipe(Effect.scoped, Effect.provide(testLayer));

    const result = await Effect.runPromise(program);
    expect(result).toHaveLength(1);
    expect(result[0]?.port).toBe(5173);
    expect(result[0]?.url).toBe("http://localhost:5173");
  });

  it("uses native Windows discovery for arbitrary dev ports and retains terminal ownership", async () => {
    const mockNet = Layer.succeed(Net.NetService, {
      canListenOnHost: () => Effect.succeed(true),
      isPortAvailableOnLoopback: () => Effect.succeed(true),
      hasListenerOnHost: () => Effect.succeed(false),
      reserveLoopbackPort: () => Effect.succeed(40_000),
      findAvailablePort: (preferred) => Effect.succeed(preferred),
    });
    const commandNames: string[] = [];
    const mockProcessRunner = Layer.succeed(PortScanner.PortDiscoveryProcessRunner, {
      run: ({ command, args }) =>
        Effect.sync(() => {
          commandNames.push(command);
          return {
            stdout: command.endsWith("tasklist.exe")
              ? '"node.exe","1234","Console","1","10 K"'
              : args.includes("tcp")
                ? "TCP  127.0.0.1:4729  0.0.0.0:0  LISTENING  1234"
                : "TCP  [::1]:4729  [::]:0  LISTENING  1234",
            stderr: "",
            code: 0,
          };
        }),
    });
    const testLayer = Layer.effect(PortScanner.PortDiscovery, PortScanner.make).pipe(
      Layer.provide(
        Layer.mergeAll(
          mockProcessRunner,
          mockNet,
          Layer.succeed(HostProcessPlatform, "win32"),
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockHtmlFetch)),
          ),
        ),
      ),
    );
    const found = await Effect.runPromise(
      Effect.gen(function* () {
        const discovery = yield* PortScanner.PortDiscovery;
        yield* discovery.registerTerminalProcesses({
          threadId: "thread",
          terminalId: "terminal",
          terminalPid: 1000,
          processIds: [1234],
        });
        return yield* discovery.scan();
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );
    expect(found).toMatchObject([
      {
        port: 4729,
        pid: 1234,
        processName: "node",
        canStop: true,
        terminal: { threadId: "thread", terminalId: "terminal" },
      },
    ]);
    expect(commandNames.map((command) => command.split("\\").at(-1))).toEqual([
      "netstat.exe",
      "netstat.exe",
      "tasklist.exe",
    ]);
  });

  it("validates ownership before stopping a Windows listener and rejects external or stale ones", async () => {
    const mockNet = Layer.succeed(Net.NetService, {
      canListenOnHost: () => Effect.succeed(true),
      isPortAvailableOnLoopback: () => Effect.succeed(true),
      hasListenerOnHost: () => Effect.succeed(false),
      reserveLoopbackPort: () => Effect.succeed(40_000),
      findAvailablePort: (preferred) => Effect.succeed(preferred),
    });
    let netstatFails = false;
    let netstatTcpStdout = "TCP  127.0.0.1:4729  0.0.0.0:0  LISTENING  999999";
    let psStdout = `1000|${process.pid}\r\n999999|1000`;
    const mockProcessRunner = Layer.succeed(PortScanner.PortDiscoveryProcessRunner, {
      run: ({ command, args }) =>
        Effect.sync(() => {
          if (command.endsWith("netstat.exe")) {
            if (netstatFails) return { stdout: "", stderr: "failed", code: 1 };
            return {
              stdout: args.includes("tcp") ? netstatTcpStdout : "",
              stderr: "",
              code: 0,
            };
          }
          if (command.endsWith("powershell.exe")) {
            return { stdout: psStdout, stderr: "", code: 0 };
          }
          return { stdout: "", stderr: "", code: 0 };
        }),
    });
    const testLayer = Layer.effect(PortScanner.PortDiscovery, PortScanner.make).pipe(
      Layer.provide(
        Layer.mergeAll(
          mockProcessRunner,
          mockNet,
          Layer.succeed(HostProcessPlatform, "win32"),
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockHtmlFetch)),
          ),
        ),
      ),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const discovery = yield* PortScanner.PortDiscovery;
        const threadId = ThreadId.makeUnsafe("thread");
        yield* discovery.registerTerminalProcesses({
          threadId,
          terminalId: "terminal",
          terminalPid: 1000,
          processIds: [1000, 999999],
        });

        // External/unregistered PID is rejected.
        const externalErr = yield* Effect.flip(
          discovery.stopServer({ threadId, pid: 888888, port: 4729 }),
        );
        expect(externalErr.reason).toBe("not-found");

        // Terminal shell PID itself is rejected.
        const shellErr = yield* Effect.flip(
          discovery.stopServer({ threadId, pid: 1000, port: 4729 }),
        );
        expect(shellErr.reason).toBe("not-found");

        // netstat failure fails closed as unsupported.
        netstatFails = true;
        const netstatErr = yield* Effect.flip(
          discovery.stopServer({ threadId, pid: 999999, port: 4729 }),
        );
        expect(netstatErr.reason).toBe("unsupported");
        netstatFails = false;

        // Missing or mismatched port/pid in live netstat is rejected.
        netstatTcpStdout = "TCP  127.0.0.1:4729  0.0.0.0:0  LISTENING  777777";
        const stalePortErr = yield* Effect.flip(
          discovery.stopServer({ threadId, pid: 999999, port: 4729 }),
        );
        expect(stalePortErr.reason).toBe("not-found");
        netstatTcpStdout = "TCP  127.0.0.1:4729  0.0.0.0:0  LISTENING  999999";

        // Process not parented by this backend's terminalPid is rejected.
        psStdout = `1000|1\r\n999999|1000`;
        const orphanErr = yield* Effect.flip(
          discovery.stopServer({ threadId, pid: 999999, port: 4729 }),
        );
        expect(orphanErr.reason).toBe("not-found");

        // Validated ownership succeeds (ESRCH on non-existent test PID is treated as exited).
        psStdout = `1000|${process.pid}\r\n999999|1000`;
        yield* discovery.stopServer({ threadId, pid: 999999, port: 4729 });
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );
  });
});
