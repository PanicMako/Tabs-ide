/**
 * In-process PortScanner implementation.
 *
 * macOS/Linux: parses `lsof -iTCP -sTCP:LISTEN -P -n -F pcn` (-F output is a
 * stable line-prefixed field format).
 *
 * Windows: discovers IPv4 and IPv6 listeners through netstat, with
 * PowerShell and common development port fallbacks.
 *
 * Listening ports are published only after a bounded HTTP(S) probe finds a
 * successful HTML document or a redirect to one.
 * Positive and negative results are cached briefly by candidate URL and listener identity,
 * limiting repeated requests without leaving stale classifications around.
 *
 * Polling is reference-counted via scoped `retain`. A single layer-scoped fiber
 * polls forever, but each tick is a no-op when the retain count is zero.
 */
import {
  CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS,
  PREVIEW_URL_MAX_LENGTH,
  PreviewStopLocalServerError,
  type PreviewStopLocalServerInput,
  ThreadId,
  type DiscoveredLocalServer,
} from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Net from "@tabs/shared/Net";
import { isLoopbackHost, LSOF_LOCAL_HOST_TOKENS } from "@tabs/shared/preview";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { FetchHttpClient, HttpClient } from "effect/unstable/http";

import { runProcess } from "../processRunner.ts";

export interface ProcessRunnerShape {
  readonly run: (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly timeout?: Duration.Input | undefined;
    readonly maxOutputBytes?: number | undefined;
    readonly outputMode?: "error" | "truncate" | undefined;
  }) => Effect.Effect<
    {
      readonly stdout: string;
      readonly stderr: string;
      readonly code?: number | null;
      readonly timedOut?: boolean;
      readonly stdoutTruncated?: boolean | undefined;
    },
    unknown
  >;
}

export class PortDiscoveryProcessRunner extends Context.Service<
  PortDiscoveryProcessRunner,
  ProcessRunnerShape
>()("tabs/preview/PortScanner/ProcessRunner") {}

export const defaultProcessRunnerLive = Layer.succeed(PortDiscoveryProcessRunner, {
  run: (input) =>
    Effect.tryPromise(async (signal) => {
      const timeoutMs =
        input.timeout !== undefined
          ? Duration.toMillis(Duration.fromInputUnsafe(input.timeout))
          : undefined;
      const result = await runProcess(input.command, input.args, {
        signal,
        timeoutMs,
        maxBufferBytes: input.maxOutputBytes,
        outputMode: input.outputMode,
        allowNonZeroExit: true,
      });
      return result;
    }),
});

export type PreviewTunnelHost = "127.0.0.1" | "::1";

export interface PreviewTunnelListener {
  readonly threadId: string;
  readonly terminalId: string;
  readonly pid: number;
  readonly port: number;
}

export class PortDiscovery extends Context.Service<
  PortDiscovery,
  {
    readonly scan: (
      configuredUrls?: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<DiscoveredLocalServer>>;
    readonly subscribe: (
      input: {
        readonly configuredUrls: ReadonlyArray<string>;
        readonly initialSnapshot: ReadonlyArray<DiscoveredLocalServer>;
      },
      listener: (servers: ReadonlyArray<DiscoveredLocalServer>) => Effect.Effect<void>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly retain: Effect.Effect<void, never, Scope.Scope>;
    readonly verifyTunnelListener: (
      listener: PreviewTunnelListener,
      connection?: { readonly host: PreviewTunnelHost; readonly clientPort: number },
    ) => Effect.Effect<PreviewTunnelHost | null>;
    readonly stopServer: (
      input: PreviewStopLocalServerInput,
    ) => Effect.Effect<void, PreviewStopLocalServerError>;
    readonly registerTerminalProcesses: (input: {
      readonly threadId: string;
      readonly terminalId: string;
      readonly processIds: ReadonlyArray<number>;
      readonly terminalPid?: number | undefined;
    }) => Effect.Effect<void>;
    readonly unregisterTerminal: (input: {
      readonly threadId: string;
      readonly terminalId: string;
    }) => Effect.Effect<void>;
  }
>()("tabs/preview/PortScanner/PortDiscovery") {}

export const COMMON_DEV_PORTS: ReadonlyArray<number> = Object.freeze([
  3000, 3001, 3333, 4173, 4200, 4321, 5000, 5173, 5174, 5175, 5500, 8000, 8080, 8081, 8888, 9000,
]);

const POLL_INTERVAL = Duration.seconds(3);
const LSOF_TIMEOUT_MS = 5_000;
const WINDOWS_LISTENER_TIMEOUT_MS = 5_000;
const WINDOWS_NETSTAT_MAX_OUTPUT = 16 * 1024 * 1024;
const WINDOWS_PROCESS_NAME_MAX_OUTPUT = 2 * 1024 * 1024;
const WEB_PROBE_TIMEOUT = Duration.seconds(1);
const WEB_PROBE_CACHE_TTL_MS = Duration.toMillis(Duration.seconds(15));
const WEB_PROBE_CONCURRENCY = 16;
const NAVIGATION_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type Listener = (servers: ReadonlyArray<DiscoveredLocalServer>) => Effect.Effect<void>;

interface ListenerSubscription {
  readonly configuredUrls: ReadonlyArray<string>;
  readonly lastSnapshot: ReadonlyArray<DiscoveredLocalServer>;
}

interface ScannerState {
  readonly listeners: ReadonlyMap<Listener, ListenerSubscription>;
  readonly terminalProcesses: ReadonlyMap<
    string,
    {
      readonly owner: TerminalProcessOwner;
      readonly processIds: ReadonlySet<number>;
      readonly terminalPid: number | undefined;
    }
  >;
  readonly retainCount: number;
}

interface TerminalProcessOwner {
  readonly threadId: ThreadId;
  readonly terminalId: string;
}

interface WebProbeCacheEntry {
  readonly pid: number | null;
  readonly isWeb: boolean;
  readonly expiresAtMillis: number;
}

interface WebProbeGroup {
  readonly server: DiscoveredLocalServer;
  readonly urls: ReadonlyArray<string>;
  readonly configuredKey: string | null;
}

interface WebProbeSnapshot {
  readonly discovered: ReadonlyArray<DiscoveredLocalServer>;
  readonly configured: ReadonlyMap<string, DiscoveredLocalServer>;
}

const terminalOwnerKey = (owner: {
  readonly threadId: string;
  readonly terminalId: string;
}): string => `${owner.threadId}\u0000${owner.terminalId}`;

const parseConfiguredUrl = (raw: string): URL | null => {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!isLoopbackHost(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
};

const localServerKey = (host: string, port: number): string =>
  `${isLoopbackHost(host) ? "loopback" : host.toLowerCase()}:${port}`;

const urlPort = (url: URL): number =>
  url.port.length > 0 ? Number.parseInt(url.port, 10) : url.protocol === "http:" ? 80 : 443;

const webProbeCacheKey = (raw: string): string => {
  const url = new URL(raw);
  url.hash = "";
  return url.href;
};

const normalizeConfiguredUrls = (urls: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    urls
      .slice(0, CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS)
      .filter((raw) => raw.length <= PREVIEW_URL_MAX_LENGTH)
      .map(parseConfiguredUrl)
      .filter((url): url is URL => url !== null && url.href.length <= PREVIEW_URL_MAX_LENGTH)
      .map((url) => {
        if (url.hostname === "0.0.0.0") url.hostname = "localhost";
        return url.href;
      })
      .filter((url) => url.length <= PREVIEW_URL_MAX_LENGTH),
  ),
];

const projectWebProbeSnapshot = (
  snapshot: WebProbeSnapshot,
  configuredUrls: ReadonlyArray<string>,
): ReadonlyArray<DiscoveredLocalServer> => {
  const visibleByServer = new Map<string, DiscoveredLocalServer>();
  for (const raw of normalizeConfiguredUrls(configuredUrls)) {
    const url = new URL(raw);
    const port = urlPort(url);
    const serverKey = localServerKey(url.hostname, port);
    if (visibleByServer.has(serverKey)) continue;
    const configured = snapshot.configured.get(webProbeCacheKey(raw));
    if (configured) visibleByServer.set(serverKey, { ...configured, url: raw });
  }
  for (const server of snapshot.discovered) {
    const key = localServerKey(server.host, server.port);
    if (!visibleByServer.has(key)) visibleByServer.set(key, server);
  }
  return [...visibleByServer.values()].toSorted((left, right) => left.port - right.port);
};

function parseTunnelLsofOutput(
  raw: string,
  listener: PreviewTunnelListener,
  connection: { readonly host: PreviewTunnelHost; readonly clientPort: number } | undefined,
): PreviewTunnelHost | null {
  let pid: number | null = null;
  let family: string | null = null;
  const hosts = new Set<PreviewTunnelHost>();
  for (const line of raw.split("\n")) {
    const field = line.slice(1).trim();
    switch (line[0]) {
      case "p":
        pid = Number(field);
        family = null;
        break;
      case "f":
        family = null;
        break;
      case "t":
        family = field;
        break;
      case "n": {
        if (pid !== listener.pid) break;
        if (connection) {
          const name = field.replace(/\[::ffff:(127\.0\.0\.1)\]/gi, "$1");
          const ip = connection.host === "::1" ? "[::1]" : connection.host;
          if (name === `${ip}:${listener.port}->${ip}:${connection.clientPort}`) {
            return connection.host;
          }
          break;
        }
        if (
          family === "IPv4" &&
          [`*:${listener.port}`, `0.0.0.0:${listener.port}`, `127.0.0.1:${listener.port}`].includes(
            field,
          )
        ) {
          hosts.add("127.0.0.1");
        }
        if (
          family === "IPv6" &&
          [`*:${listener.port}`, `[::]:${listener.port}`, `[::1]:${listener.port}`].includes(field)
        ) {
          hosts.add("::1");
        }
        break;
      }
    }
  }
  if (hosts.has("127.0.0.1")) return "127.0.0.1";
  return hosts.has("::1") ? "::1" : null;
}

function parsePosixProcessParents(raw: string): ReadonlyMap<number, number> {
  const parents = new Map<number, number>();
  for (const line of raw.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match) parents.set(Number(match[1]), Number(match[2]));
  }
  return parents;
}

function hasLocalTerminalAncestor(
  parents: ReadonlyMap<number, number>,
  childPid: number,
  terminalPid: number,
): boolean {
  const seen = new Set<number>();
  let child: number | undefined = childPid;
  while (child !== undefined && child !== terminalPid && !seen.has(child)) {
    seen.add(child);
    child = parents.get(child);
  }
  return child === terminalPid && parents.get(terminalPid) === process.pid;
}

export const parseLsofOutput = (
  raw: string,
  terminalByProcessId: ReadonlyMap<number, TerminalProcessOwner> = new Map(),
  stoppablePids: ReadonlySet<number> = new Set(),
): ReadonlyArray<DiscoveredLocalServer> => {
  const seen = new Map<string, DiscoveredLocalServer>();
  let pid: number | null = null;
  let processName: string | null = null;

  for (const line of raw.split("\n")) {
    if (line.length === 0) continue;
    const tag = line.charAt(0);
    const value = line.slice(1);
    if (tag === "p") {
      const parsed = Number.parseInt(value, 10);
      pid = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      processName = null;
      continue;
    }
    if (tag === "c") {
      processName = value.trim() || null;
      continue;
    }
    if (tag === "n") {
      const portMatch = parsePortFromLsofName(value);
      if (portMatch == null) continue;
      const url = `http://localhost:${portMatch}`;
      const key = `localhost:${portMatch}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        host: "localhost",
        port: portMatch,
        url,
        processName,
        pid,
        terminal: pid === null ? null : (terminalByProcessId.get(pid) ?? null),
        ...(pid !== null && stoppablePids.has(pid) ? { canStop: true } : {}),
      });
    }
  }

  return Array.from(seen.values()).toSorted((a, b) => a.port - b.port);
};

export const parsePortFromLsofName = (name: string): number | null => {
  const trimmed = name.split(" ", 1)[0]?.trim() ?? "";
  if (trimmed.length === 0) return null;
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon < 0) return null;
  const hostPart = trimmed.slice(0, lastColon);
  const portPart = trimmed.slice(lastColon + 1);
  if (!LSOF_LOCAL_HOST_TOKENS.has(hostPart)) return null;
  const port = Number.parseInt(portPart, 10);
  if (!Number.isFinite(port) || port <= 0 || port >= 65536) return null;
  return port;
};

export const parseWindowsListenerOutput = (
  raw: string,
  terminalByProcessId: ReadonlyMap<number, TerminalProcessOwner> = new Map(),
  stoppablePids: ReadonlySet<number> = new Set(),
): ReadonlyArray<DiscoveredLocalServer> => {
  const seen = new Map<number, DiscoveredLocalServer>();
  for (const line of raw.split(/\r?\n/g)) {
    const [hostRaw, portRaw, pidRaw, processNameRaw] = line.trim().split("|", 4);
    const host = hostRaw?.trim() ?? "";
    if (!LSOF_LOCAL_HOST_TOKENS.has(host) && host !== "::") continue;
    const port = Number(portRaw);
    const pid = Number(pidRaw);
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) continue;
    const normalizedPid = Number.isInteger(pid) && pid > 0 ? pid : null;
    if (seen.has(port)) continue;
    seen.set(port, {
      host: "localhost",
      port,
      url: `http://localhost:${port}`,
      processName: processNameRaw?.trim() || null,
      pid: normalizedPid,
      terminal: normalizedPid === null ? null : (terminalByProcessId.get(normalizedPid) ?? null),
      ...(normalizedPid !== null && stoppablePids.has(normalizedPid) ? { canStop: true } : {}),
    });
  }
  return [...seen.values()].toSorted((left, right) => left.port - right.port);
};

/** The foreign port of a listening TCP socket is zero in every Windows locale. */
export function parseWindowsNetstatListeners(
  raw: string,
  terminalByProcessId: ReadonlyMap<number, TerminalProcessOwner> = new Map(),
  stoppablePids: ReadonlySet<number> = new Set(),
): ReadonlyArray<DiscoveredLocalServer> {
  const listeners = raw.split(/\r?\n/).flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    const [protocol, local, foreign] = fields;
    if (protocol?.toUpperCase() !== "TCP" || !local || !foreign?.endsWith(":0")) return [];
    const colon = local.lastIndexOf(":");
    if (colon <= 0) return [];
    const host = local.slice(0, colon);
    const port = Number(local.slice(colon + 1));
    if (
      (!LSOF_LOCAL_HOST_TOKENS.has(host) && host !== "::") ||
      !Number.isInteger(port) ||
      port <= 0 ||
      port >= 65536
    )
      return [];
    const pid = Number(fields.at(-1));
    return [{ port, pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null }];
  });
  const byPort = new Map<number, DiscoveredLocalServer>();
  for (const { port, pid } of listeners) {
    const existing = byPort.get(port);
    if (existing) {
      // A different process on the same IPv4/IPv6 port makes ownership ambiguous.
      if (existing.pid !== pid) {
        const { canStop: _canStop, ...rest } = existing;
        byPort.set(port, { ...rest, pid: null, terminal: null });
      }
      continue;
    }
    byPort.set(port, {
      host: "localhost",
      port,
      url: `http://localhost:${port}`,
      processName: null,
      pid,
      terminal: pid === null ? null : (terminalByProcessId.get(pid) ?? null),
      ...(pid !== null && stoppablePids.has(pid) ? { canStop: true } : {}),
    });
  }
  return [...byPort.values()].toSorted((left, right) => left.port - right.port);
}

function windowsSystem32Path(environment: NodeJS.ProcessEnv, name: string) {
  const root =
    environment.SystemRoot ||
    environment.SYSTEMROOT ||
    environment.windir ||
    String.raw`C:\Windows`;
  return `${root}\\System32\\${name}`;
}

function windowsProcessNames(raw: string) {
  const names = new Map<number, string>();
  for (const line of raw.split(/\r?\n/)) {
    const result = /^"([^"]+)","(\d+)"/.exec(line.trim());
    if (result?.[1] && result[2]) names.set(Number(result[2]), result[1].replace(/\.exe$/i, ""));
  }
  return names;
}

const serversEqual = (
  left: ReadonlyArray<DiscoveredLocalServer>,
  right: ReadonlyArray<DiscoveredLocalServer>,
): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (
      a.host !== b.host ||
      a.port !== b.port ||
      a.url !== b.url ||
      a.processName !== b.processName ||
      a.pid !== b.pid ||
      a.canStop !== b.canStop ||
      a.terminal?.threadId !== b.terminal?.threadId ||
      a.terminal?.terminalId !== b.terminal?.terminalId
    ) {
      return false;
    }
  }
  return true;
};

export const make = Effect.gen(function* PortDiscoveryMake() {
  const net = yield* Net.NetService;
  const processRunner = yield* PortDiscoveryProcessRunner;
  const hostPlatform = yield* HostProcessPlatform;
  const hostEnvironment = yield* HostProcessEnvironment;
  const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  const stateRef = yield* Ref.make<ScannerState>({
    listeners: new Map(),
    terminalProcesses: new Map(),
    retainCount: 0,
  });
  const webProbeCacheRef = yield* Ref.make<ReadonlyMap<string, WebProbeCacheEntry>>(new Map());
  const scanSemaphore = yield* Semaphore.make(1);

  const probeCommonPorts = Effect.fn("PortDiscovery.probeCommonPorts")(function* () {
    const results = yield* Effect.forEach(
      COMMON_DEV_PORTS,
      (port) =>
        net.isPortAvailableOnLoopback(port).pipe(
          Effect.map((available) => ({
            port,
            listening: !available,
          })),
        ),
      { concurrency: "unbounded" },
    );
    return results
      .filter((result) => result.listening)
      .map<DiscoveredLocalServer>((result) => ({
        host: "localhost",
        port: result.port,
        url: `http://localhost:${result.port}`,
        processName: null,
        pid: null,
        terminal: null,
      }));
  });

  const probeWebUrl = Effect.fn("PortDiscovery.probeWebUrl")((url: string) =>
    httpClient.get(url).pipe(
      Effect.map((response) => {
        const location = response.headers.location?.trim();
        if (NAVIGATION_REDIRECT_STATUSES.has(response.status) && location) return url;
        if (response.status < 200 || response.status >= 300) return null;
        if (response.status === 204 || response.status === 205) return null;
        const contentType = response.headers["content-type"]
          ?.split(";", 1)[0]
          ?.trim()
          .toLowerCase();
        return contentType === "text/html" || contentType === "application/xhtml+xml" ? url : null;
      }),
      Effect.scoped,
      Effect.timeoutOption(WEB_PROBE_TIMEOUT),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    ),
  );

  const makeWebProbeGroups = (
    servers: ReadonlyArray<DiscoveredLocalServer>,
    configuredUrls: ReadonlyArray<string>,
  ): ReadonlyArray<WebProbeGroup> => {
    const serversByKey = new Map(
      servers.map((server) => [localServerKey(server.host, server.port), server] as const),
    );
    const groups: WebProbeGroup[] = [];
    const configuredResources = new Set<string>();

    for (const raw of configuredUrls) {
      const url = new URL(raw);
      const port = urlPort(url);
      const key = localServerKey(url.hostname, port);
      const resourceKey = webProbeCacheKey(raw);
      if (configuredResources.has(resourceKey)) continue;
      configuredResources.add(resourceKey);
      groups.push({
        server: serversByKey.get(key) ?? {
          host: url.hostname,
          port,
          url: raw,
          processName: null,
          pid: null,
          terminal: null,
        },
        urls: [raw],
        configuredKey: resourceKey,
      });
    }

    for (const server of servers) {
      groups.push({
        server,
        urls: [`http://${server.host}:${server.port}`, `https://${server.host}:${server.port}`],
        configuredKey: null,
      });
    }

    return groups;
  };

  const probeWebServers = Effect.fn("PortDiscovery.probeWebServers")(function* (
    servers: ReadonlyArray<DiscoveredLocalServer>,
    configuredUrls: ReadonlyArray<string>,
  ) {
    const nowMillis = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(webProbeCacheRef);
    const groups = makeWebProbeGroups(servers, configuredUrls);
    const batchProbes = new Map<
      string,
      Effect.Effect<{ readonly probe: WebProbeCacheEntry; readonly fresh: boolean }>
    >();
    const batchProbeSemaphore = yield* Semaphore.make(1);
    const getProbe = (url: string, pid: number | null) => {
      const key = webProbeCacheKey(url);
      const identity = `${key}\u0000${pid ?? ""}`;
      return batchProbeSemaphore
        .withPermits(1)(
          Effect.gen(function* () {
            const existing = batchProbes.get(identity);
            if (existing) return [existing] as const;
            const cachedProbe = cached.get(key);
            const cachedIsCurrent =
              cachedProbe?.pid === pid && cachedProbe.expiresAtMillis > nowMillis;
            const memoized = yield* Effect.cached(
              cachedIsCurrent
                ? Effect.succeed({ probe: cachedProbe, fresh: false })
                : probeWebUrl(url).pipe(
                    Effect.map((result) => ({
                      probe: { pid, isWeb: result !== null, expiresAtMillis: 0 },
                      fresh: true,
                    })),
                  ),
            );
            batchProbes.set(identity, memoized);
            return [memoized] as const;
          }),
        )
        .pipe(Effect.flatMap(([probe]) => probe));
    };
    const probed = yield* Effect.forEach(
      groups,
      (group) =>
        Effect.gen(function* () {
          const probes: Array<readonly [string, WebProbeCacheEntry, boolean]> = [];
          let visibleUrl: string | null = null;
          for (const url of group.urls) {
            const key = webProbeCacheKey(url);
            const { probe, fresh } = yield* getProbe(url, group.server.pid);
            probes.push([key, probe, fresh]);
            if (probe.isWeb) {
              visibleUrl = url;
              break;
            }
          }
          return { group, probes, visibleUrl };
        }),
      { concurrency: WEB_PROBE_CONCURRENCY },
    );
    const completedAtMillis = yield* Clock.currentTimeMillis;
    const nextCache = new Map(
      [...cached].filter(([, probe]) => probe.expiresAtMillis > completedAtMillis),
    );
    const discovered: DiscoveredLocalServer[] = [];
    const configured = new Map<string, DiscoveredLocalServer>();
    for (const { group, probes, visibleUrl } of probed) {
      for (const [key, probe, fresh] of probes) {
        nextCache.set(
          key,
          fresh ? { ...probe, expiresAtMillis: completedAtMillis + WEB_PROBE_CACHE_TTL_MS } : probe,
        );
      }
      if (visibleUrl === null) continue;
      const server = { ...group.server, url: visibleUrl };
      if (group.configuredKey === null) discovered.push(server);
      else configured.set(group.configuredKey, server);
    }
    yield* Ref.set(webProbeCacheRef, nextCache);
    return { discovered, configured } satisfies WebProbeSnapshot;
  });

  const completeWindowsResult = (result: {
    readonly code?: number | null;
    readonly timedOut?: boolean;
    readonly stdoutTruncated?: boolean | undefined;
  }) =>
    (result.code === undefined || result.code === 0) && !result.timedOut && !result.stdoutTruncated;

  const scanWindowsListeners = Effect.fn("PortDiscovery.scanWindowsListeners")(function* (
    terminalByProcessId: ReadonlyMap<number, TerminalProcessOwner>,
    stoppablePids: ReadonlySet<number> = new Set(),
  ) {
    const scan = (protocol: "tcp" | "tcpv6") =>
      processRunner.run({
        command: windowsSystem32Path(hostEnvironment, "netstat.exe"),
        args: ["-ano", "-p", protocol],
        timeout: Duration.millis(WINDOWS_LISTENER_TIMEOUT_MS),
        maxOutputBytes: WINDOWS_NETSTAT_MAX_OUTPUT,
      });
    const listeners = yield* Effect.all([scan("tcp"), scan("tcpv6")], { concurrency: 2 }).pipe(
      Effect.option,
    );
    if (
      Option.isNone(listeners) ||
      listeners.value.some((result) => !completeWindowsResult(result))
    ) {
      return null;
    }
    return parseWindowsNetstatListeners(
      listeners.value.map((result) => result.stdout).join("\n"),
      terminalByProcessId,
      stoppablePids,
    );
  });

  const addWindowsProcessNames = Effect.fn("PortDiscovery.addWindowsProcessNames")(function* (
    snapshot: WebProbeSnapshot,
  ) {
    const rows = [...snapshot.discovered, ...snapshot.configured.values()];
    if (!rows.some((row) => row.pid !== null && row.processName === null)) return snapshot;
    const result = yield* processRunner
      .run({
        command: windowsSystem32Path(hostEnvironment, "tasklist.exe"),
        args: ["/FO", "CSV", "/NH"],
        timeout: Duration.millis(WINDOWS_LISTENER_TIMEOUT_MS),
        maxOutputBytes: WINDOWS_PROCESS_NAME_MAX_OUTPUT,
      })
      .pipe(Effect.option);
    if (Option.isNone(result) || !completeWindowsResult(result.value)) return snapshot;
    const names = windowsProcessNames(result.value.stdout);
    const enrich = (row: DiscoveredLocalServer) =>
      row.pid === null || row.processName !== null
        ? row
        : { ...row, processName: names.get(row.pid) ?? null };
    return {
      discovered: snapshot.discovered.map(enrich),
      configured: new Map([...snapshot.configured].map(([key, row]) => [key, enrich(row)])),
    } satisfies WebProbeSnapshot;
  });

  const scanUnlocked = Effect.fn("PortDiscovery.scanUnlocked")(function* (
    configuredUrls: ReadonlyArray<string>,
  ) {
    const state = yield* Ref.get(stateRef);
    const terminalByProcessId = new Map<number, TerminalProcessOwner>();
    const stoppablePids = new Set<number>();
    for (const registration of state.terminalProcesses.values()) {
      for (const processId of registration.processIds) {
        terminalByProcessId.set(processId, registration.owner);
        if (registration.terminalPid !== undefined && processId !== registration.terminalPid) {
          stoppablePids.add(processId);
        }
      }
    }
    if (hostPlatform === "win32") {
      const native = yield* scanWindowsListeners(terminalByProcessId, stoppablePids);
      if (native !== null) {
        return yield* probeWebServers(native, configuredUrls).pipe(
          Effect.flatMap(addWindowsProcessNames),
        );
      }

      const command =
        'Get-NetTCPConnection -State Listen -ErrorAction Stop | ForEach-Object { $processName = (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName; Write-Output "$($_.LocalAddress)|$($_.LocalPort)|$($_.OwningProcess)|$processName" }';
      const listeners = yield* processRunner
        .run({
          command: windowsSystem32Path(
            hostEnvironment,
            String.raw`WindowsPowerShell\v1.0\powershell.exe`,
          ),
          args: ["-NoProfile", "-NonInteractive", "-Command", command],
          timeout: Duration.millis(WINDOWS_LISTENER_TIMEOUT_MS),
          maxOutputBytes: 1024 * 1024,
          outputMode: "truncate",
        })
        .pipe(
          Effect.map((result) =>
            completeWindowsResult(result)
              ? parseWindowsListenerOutput(result.stdout, terminalByProcessId, stoppablePids)
              : null,
          ),
          Effect.orElseSucceed(() => null),
        );
      if (listeners !== null) return yield* probeWebServers(listeners, configuredUrls);
      return yield* probeWebServers(yield* probeCommonPorts(), configuredUrls);
    }

    const lsofResult = yield* processRunner
      .run({
        command: "lsof",
        args: ["-iTCP", "-sTCP:LISTEN", "-P", "-n", "-F", "pcn"],
        timeout: Duration.millis(LSOF_TIMEOUT_MS),
        maxOutputBytes: 1024 * 1024,
        outputMode: "truncate",
      })
      .pipe(
        Effect.map((result) => parseLsofOutput(result.stdout, terminalByProcessId, stoppablePids)),
        Effect.orElseSucceed(() => null),
      );
    if (lsofResult !== null) return yield* probeWebServers(lsofResult, configuredUrls);
    return yield* probeWebServers(yield* probeCommonPorts(), configuredUrls);
  });

  const scanSnapshot = Effect.fn("PortDiscovery.scanSnapshot")(
    (configuredUrls: ReadonlyArray<string>) =>
      scanSemaphore.withPermits(1)(scanUnlocked(configuredUrls)),
  );

  const scanOnce: PortDiscovery["Service"]["scan"] = (configuredUrls = []) => {
    const normalized = normalizeConfiguredUrls(configuredUrls);
    return scanSnapshot(normalized).pipe(
      Effect.map((snapshot) => projectWebProbeSnapshot(snapshot, normalized)),
    );
  };

  const pollTick = Effect.fn("PortDiscovery.pollTick")(
    function* () {
      if ((yield* Ref.get(stateRef)).retainCount <= 0) return;
      const configuredUrls = [
        ...new Set(
          [...(yield* Ref.get(stateRef)).listeners.values()].flatMap(
            (subscription) => subscription.configuredUrls,
          ),
        ),
      ];
      const snapshot = yield* scanSnapshot(configuredUrls);
      const notifications = yield* Ref.modify(stateRef, (state) => {
        const listeners = new Map(state.listeners);
        const changed: Array<readonly [Listener, ReadonlyArray<DiscoveredLocalServer>]> = [];
        for (const [listener, subscription] of listeners) {
          const next = projectWebProbeSnapshot(snapshot, subscription.configuredUrls);
          if (serversEqual(subscription.lastSnapshot, next)) continue;
          listeners.set(listener, { ...subscription, lastSnapshot: next });
          changed.push([listener, next]);
        }
        return [changed, { ...state, listeners }];
      });
      yield* Effect.forEach(notifications, ([listener, servers]) => listener(servers), {
        discard: true,
      });
    },
    Effect.catchCause((cause: Cause.Cause<never>) =>
      Effect.logWarning("preview port scan failed", Cause.pretty(cause)),
    ),
  );

  yield* Effect.forkScoped(pollTick().pipe(Effect.repeat(Schedule.spaced(POLL_INTERVAL))));

  const acquireRetention = Effect.fn("PortDiscovery.retain")(function* () {
    const wasIdle = yield* Ref.modify(stateRef, (state) => [
      state.retainCount === 0,
      { ...state, retainCount: state.retainCount + 1 },
    ]);
    if (wasIdle) {
      yield* pollTick();
    }
  });

  const retain: PortDiscovery["Service"]["retain"] = Effect.acquireRelease(acquireRetention(), () =>
    Ref.update(stateRef, (state) => ({
      ...state,
      retainCount: Math.max(0, state.retainCount - 1),
    })),
  );

  const subscribe: PortDiscovery["Service"]["subscribe"] = Effect.fn("PortDiscovery.subscribe")(
    (input, listener) =>
      Effect.acquireRelease(
        Ref.update(stateRef, (state) => {
          const listeners = new Map(state.listeners);
          listeners.set(listener, {
            configuredUrls: normalizeConfiguredUrls(input.configuredUrls),
            lastSnapshot: input.initialSnapshot,
          });
          return { ...state, listeners };
        }),
        () =>
          Ref.update(stateRef, (state) => {
            const listeners = new Map(state.listeners);
            listeners.delete(listener);
            return { ...state, listeners };
          }),
      ),
  );

  const registerTerminalProcesses: PortDiscovery["Service"]["registerTerminalProcesses"] =
    Effect.fn("PortDiscovery.registerTerminalProcesses")(function* (input) {
      const owner = {
        threadId: ThreadId.make(input.threadId),
        terminalId: input.terminalId,
      };
      const processIds = new Set(
        input.processIds.filter((processId) => Number.isInteger(processId) && processId > 0),
      );
      yield* Ref.update(stateRef, (state) => {
        const terminalProcesses = new Map(state.terminalProcesses);
        const key = terminalOwnerKey(owner);
        if (processIds.size === 0) {
          terminalProcesses.delete(key);
        } else {
          terminalProcesses.set(key, { owner, processIds, terminalPid: input.terminalPid });
        }
        return { ...state, terminalProcesses };
      });
    });

  const unregisterTerminal: PortDiscovery["Service"]["unregisterTerminal"] = Effect.fn(
    "PortDiscovery.unregisterTerminal",
  )(function* (input) {
    yield* Ref.update(stateRef, (state) => {
      const terminalProcesses = new Map(state.terminalProcesses);
      terminalProcesses.delete(terminalOwnerKey(input));
      return { ...state, terminalProcesses };
    });
  });

  const verifyTunnelListener: PortDiscovery["Service"]["verifyTunnelListener"] = Effect.fn(
    "PortDiscovery.verifyTunnelListener",
  )(function* (listener, connection) {
    if (hostPlatform !== "darwin" && hostPlatform !== "linux") return null;
    if (!Number.isSafeInteger(listener.pid) || listener.pid <= 1 || listener.pid === process.pid) {
      return null;
    }

    const ownerKey = terminalOwnerKey(listener);
    const registration = (yield* Ref.get(stateRef)).terminalProcesses.get(ownerKey);
    if (registration?.terminalPid === undefined || !registration.processIds.has(listener.pid)) {
      return null;
    }

    const findOwnedSocket = processRunner
      .run({
        command: "lsof",
        args: [
          "-a",
          "-p",
          String(listener.pid),
          `-iTCP:${listener.port}`,
          connection ? "-sTCP:ESTABLISHED" : "-sTCP:LISTEN",
          "-P",
          "-n",
          "-F",
          "pftn",
        ],
        timeout: Duration.seconds(1),
        maxOutputBytes: 64 * 1024,
        outputMode: "truncate",
      })
      .pipe(
        Effect.map((output) =>
          output.code !== 0 || output.timedOut || output.stdoutTruncated
            ? null
            : parseTunnelLsofOutput(output.stdout, listener, connection),
        ),
        Effect.orElseSucceed(() => null),
      );
    let host = yield* findOwnedSocket;
    if (!host && connection) {
      // TCP connect can finish just before the listener accepts and owns its end.
      yield* Effect.sleep(Duration.millis(40));
      host = yield* findOwnedSocket;
    }
    if (!host) return null;

    // Confirm fresh ancestry once the other end of the actual connection is identified.
    if (connection) {
      const processTable = yield* processRunner
        .run({
          command: "ps",
          args: ["-axo", "pid=,ppid="],
          timeout: Duration.seconds(1),
          maxOutputBytes: 1024 * 1024,
          outputMode: "truncate",
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (
        !processTable ||
        processTable.code !== 0 ||
        processTable.timedOut ||
        processTable.stdoutTruncated ||
        !hasLocalTerminalAncestor(
          parsePosixProcessParents(processTable.stdout),
          listener.pid,
          registration.terminalPid,
        )
      ) {
        return null;
      }
    }

    const current = (yield* Ref.get(stateRef)).terminalProcesses.get(ownerKey);
    return current?.terminalPid === registration.terminalPid && current.processIds.has(listener.pid)
      ? host
      : null;
  });

  const verifyPosixListenerAndParents = Effect.fn("PortDiscovery.verifyPosixListenerAndParents")(
    function* (input: PreviewStopLocalServerInput) {
      // Recheck socket ownership without probing HTTP or accepting fallback ports.
      const socketLookup = yield* Effect.tryPromise({
        try: (signal) =>
          runProcess(
            "lsof",
            [
              "-a",
              "-p",
              String(input.pid),
              `-iTCP:${input.port}`,
              "-sTCP:LISTEN",
              "-P",
              "-n",
              "-F",
              "pn",
            ],
            {
              signal,
              timeoutMs: LSOF_TIMEOUT_MS,
              maxBufferBytes: 64 * 1024,
              allowNonZeroExit: true,
            },
          ),
        catch: () => new PreviewStopLocalServerError({ reason: "unsupported" }),
      });
      if (
        socketLookup.code !== 0 ||
        socketLookup.timedOut ||
        socketLookup.stdoutTruncated ||
        !parseLsofOutput(socketLookup.stdout).some(
          (listener) => listener.pid === input.pid && listener.port === input.port,
        )
      ) {
        return yield* new PreviewStopLocalServerError({ reason: "not-found" });
      }

      // The registration is only a hint. Check current ancestry all the way to
      // this Tabs backend before sending one positive-PID signal.
      const processTable = yield* Effect.tryPromise({
        try: (signal) =>
          runProcess("ps", ["-axo", "pid=,ppid="], {
            signal,
            timeoutMs: 1_000,
            maxBufferBytes: 1024 * 1024,
          }),
        catch: () => new PreviewStopLocalServerError({ reason: "unsupported" }),
      });
      if (processTable.code !== 0 || processTable.timedOut || processTable.stdoutTruncated) {
        return yield* new PreviewStopLocalServerError({ reason: "unsupported" });
      }
      return parsePosixProcessParents(processTable.stdout);
    },
  );

  const verifyWindowsListenerAndParents = Effect.fn(
    "PortDiscovery.verifyWindowsListenerAndParents",
  )(function* (input: PreviewStopLocalServerInput) {
    // Recheck socket ownership via netstat without probing HTTP or accepting fallback ports.
    const listeners = yield* scanWindowsListeners(new Map());
    if (listeners === null) {
      return yield* new PreviewStopLocalServerError({ reason: "unsupported" });
    }
    if (!listeners.some((listener) => listener.pid === input.pid && listener.port === input.port)) {
      return yield* new PreviewStopLocalServerError({ reason: "not-found" });
    }

    const command =
      'Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { Write-Output "$($_.ProcessId)|$($_.ParentProcessId)" }';
    const processTable = yield* processRunner
      .run({
        command: windowsSystem32Path(
          hostEnvironment,
          String.raw`WindowsPowerShell\v1.0\powershell.exe`,
        ),
        args: ["-NoProfile", "-NonInteractive", "-Command", command],
        timeout: Duration.millis(WINDOWS_LISTENER_TIMEOUT_MS),
        maxOutputBytes: 1024 * 1024,
        outputMode: "truncate",
      })
      .pipe(Effect.mapError(() => new PreviewStopLocalServerError({ reason: "unsupported" })));
    if (!completeWindowsResult(processTable)) {
      return yield* new PreviewStopLocalServerError({ reason: "unsupported" });
    }
    const parents = new Map<number, number>();
    for (const line of processTable.stdout.split(/\r?\n/g)) {
      const [pidRaw, ppidRaw] = line.trim().split("|", 2);
      const pid = Number(pidRaw);
      const ppid = Number(ppidRaw);
      if (Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid) && ppid >= 0) {
        parents.set(pid, ppid);
      }
    }
    return parents;
  });

  const stopServer: PortDiscovery["Service"]["stopServer"] = Effect.fn("PortDiscovery.stopServer")(
    function* (input) {
      if (hostPlatform !== "darwin" && hostPlatform !== "linux" && hostPlatform !== "win32") {
        return yield* new PreviewStopLocalServerError({ reason: "unsupported" });
      }
      if (!Number.isSafeInteger(input.pid) || input.pid <= 1 || input.pid === process.pid) {
        return yield* new PreviewStopLocalServerError({ reason: "not-found" });
      }

      const ownedListener = ({ terminalProcesses }: ScannerState) =>
        [...terminalProcesses.values()].find(
          (registration) =>
            registration.owner.threadId === input.threadId &&
            registration.terminalPid !== undefined &&
            registration.terminalPid !== input.pid &&
            registration.processIds.has(input.pid),
        );

      const registration = ownedListener(yield* Ref.get(stateRef));
      if (registration?.terminalPid === undefined) {
        return yield* new PreviewStopLocalServerError({ reason: "not-found" });
      }

      const parents =
        hostPlatform === "win32"
          ? yield* verifyWindowsListenerAndParents(input)
          : yield* verifyPosixListenerAndParents(input);

      if (!hasLocalTerminalAncestor(parents, input.pid, registration.terminalPid)) {
        return yield* new PreviewStopLocalServerError({ reason: "not-found" });
      }

      const current = ownedListener(yield* Ref.get(stateRef));
      if (
        !current ||
        current.terminalPid !== registration.terminalPid ||
        current.owner.terminalId !== registration.owner.terminalId
      ) {
        return yield* new PreviewStopLocalServerError({ reason: "not-found" });
      }

      yield* Effect.try({
        try: () => {
          try {
            process.kill(input.pid, "SIGTERM");
          } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== "ESRCH") throw cause;
          }
        },
        catch: () => new PreviewStopLocalServerError({ reason: "signal-failed" }),
      });
      yield* pollTick();
    },
  );

  return PortDiscovery.of({
    stopServer,
    verifyTunnelListener,
    scan: scanOnce,
    subscribe,
    retain,
    registerTerminalProcesses,
    unregisterTerminal,
  });
}).pipe(Effect.withSpan("PortDiscovery.make"));

export const layer = Layer.effect(PortDiscovery, make).pipe(
  Layer.provide(defaultProcessRunnerLive),
  Layer.provide(Net.layer),
  Layer.provide(FetchHttpClient.layer),
);
