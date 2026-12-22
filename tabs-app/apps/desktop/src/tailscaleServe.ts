import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DesktopTailscaleServeState } from "@tabs/contracts";
import {
  DESKTOP_SERVE_PORT,
  getTailscaleStatus,
  readServeConfig,
  type TailscaleStatus,
} from "./tailscale";

// Only these messages may cross IPC. CLI output and fetch errors may contain private details.
class ServeError extends Error {}
const unavailable = "Could not verify private access. Check Tailscale and try again.";
const invalidConfig = "Tabs could not verify the existing Tailscale Serve configuration.";
const busy = `Tailscale port ${DESKTOP_SERVE_PORT} is already in use. Tabs left it unchanged.`;
const missingBackend = "The Tabs server is unavailable. Try again after it starts.";
const portKey = String(DESKTOP_SERVE_PORT);

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ServeError(invalidConfig);
  }
  return value as Record<string, unknown>;
}

/** A free port is required before launch. Afterwards only one matching
 * foreground session can claim it, even across other hostnames and services. */
function foregroundSession(config: unknown, host: string, target?: string): string | null {
  const root = record(config === null ? {} : config);
  let matching: string | null = null;
  const inspect = (entry: Record<string, unknown>, id?: string) => {
    const allowed =
      entry === root
        ? ["TCP", "Web", "AllowFunnel", "Foreground", "Services"]
        : ["TCP", "Web", "AllowFunnel", "Tun"];
    if (Object.keys(entry).some((key) => !allowed.includes(key)))
      throw new ServeError(invalidConfig);
    const tcp = record(entry.TCP ?? {});
    const web = record(entry.Web ?? {});
    const usesPort = (key: string) => key.endsWith(":" + portKey);
    const hosts = Object.keys(web).filter(usesPort);
    if (Object.keys(record(entry.AllowFunnel ?? {})).some(usesPort)) throw new ServeError(busy);
    if (!Object.hasOwn(tcp, portKey) && hosts.length === 0) return;
    if (!target || !id || matching || hosts.length !== 1 || hosts[0] !== host)
      throw new ServeError(busy);
    const handlers = record(record(web[host]).Handlers);
    if (
      record(tcp[portKey]).HTTPS !== true ||
      Object.keys(handlers).length !== 1 ||
      record(handlers["/"]).Proxy !== target
    )
      throw new ServeError(busy);
    matching = id;
  };
  inspect(root);
  for (const service of Object.values(record(root.Services ?? {}))) inspect(record(service));
  for (const [id, entry] of Object.entries(record(root.Foreground ?? {})))
    inspect(record(entry), id);
  return matching;
}

function privateEndpoint(status: TailscaleStatus): string {
  if (!status.running)
    throw new ServeError("Start Tailscale and sign in before enabling private access.");
  if (!status.httpsEnabled)
    throw new ServeError("Your tailnet needs HTTPS certificates enabled before Tabs can use it.");
  const name = status.magicDnsName;
  if (
    !name ||
    name.length > 253 ||
    !name.endsWith(".ts.net") ||
    name.split(".").length < 4 ||
    !name.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  ) {
    throw new ServeError("Tailscale did not provide a valid MagicDNS name.");
  }
  return `https://${name}:${portKey}`;
}

async function readApp(origin: string, signal: AbortSignal) {
  const options = {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
  } as const;
  const [descriptor, page] = await Promise.all([
    fetch(origin + "/.well-known/t3/environment", options),
    fetch(origin + "/pair", options),
  ]);
  if (!descriptor.ok || !page.ok) throw new Error();
  const data = await descriptor.json();
  const html = await page.text();
  if (
    typeof data?.environmentId !== "string" ||
    !data.environmentId.trim() ||
    data.capabilities?.tabsOrchestration !== true ||
    !page.headers.get("content-type")?.startsWith("text/html") ||
    !html.includes('id="root"') ||
    !/<script\b[^>]*type="module"[^>]*src="\/assets\/[^"/]+\.js"/.test(html)
  ) {
    throw new ServeError(
      "The bundled Tabs pairing page is unavailable. Check your desktop installation.",
    );
  }
  return { environmentId: data.environmentId as string, html };
}

interface Session {
  readonly controller: AbortController;
  readonly port: number;
  worker?: ChildProcess;
  closed?: Promise<void>;
  mapping?: string;
  pending?: Promise<DesktopTailscaleServeState>;
}

function disabled(error: string | null = null): DesktopTailscaleServeState {
  return { enabled: false, endpointUrl: null, error };
}

export function createDesktopTailscaleServe(getBackendPort: () => number | null) {
  let current: Session | null = null;
  let state = disabled();
  let stopping: Promise<void> | undefined;

  async function stop(error: string | null = null) {
    const session = current;
    current = null;
    state = disabled(error);
    session?.controller.abort();
    if (session?.worker?.connected) {
      stopping = session.closed;
      session.worker.disconnect();
    }
    await stopping;
    return state;
  }

  function startWorker(session: Session) {
    // A short-lived Node supervisor receives an IPC disconnect even if Electron is killed.
    const worker = spawn(
      process.execPath,
      [join(__dirname, "tailscaleServeWorker.js"), String(session.port)],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
      },
    );
    session.worker = worker;
    session.closed = new Promise<void>((resolve) => {
      const closed = () => {
        resolve();
        if (current !== session) return;
        current = null;
        session.controller.abort();
        state = disabled(
          "Tailscale Serve stopped. Check Tailscale and enable private access again.",
        );
      };
      worker.once("close", closed);
      worker.once("error", closed);
    });
  }

  async function verify(session: Session, status?: TailscaleStatus) {
    const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(15000)]);
    const ensureCurrent = () => {
      signal.throwIfAborted();
      if (session.port !== getBackendPort()) throw new ServeError(missingBackend);
    };
    const endpointUrl = privateEndpoint(status ?? (await getTailscaleStatus()));
    ensureCurrent();
    const host = new URL(endpointUrl).host;
    const target = `http://127.0.0.1:${session.port}`;
    const app = await readApp(target, signal);
    if (!session.worker) {
      await stopping;
      foregroundSession(await readServeConfig(signal), host);
      ensureCurrent();
      startWorker(session);
    }
    // A new foreground session and its HTTPS certificate can take a moment.
    for (let attempt = 0; attempt < 8; attempt++) {
      ensureCurrent();
      const id = foregroundSession(await readServeConfig(signal), host, target);
      if (session.mapping && session.mapping !== id) throw new ServeError(unavailable);
      if (id) {
        session.mapping = id;
        try {
          const remote = await readApp(endpointUrl, signal);
          if (remote.environmentId !== app.environmentId || remote.html !== app.html)
            throw new ServeError("The Tailscale address does not match this Tabs server.");
          ensureCurrent();
          state = { enabled: true, endpointUrl, error: null };
          return state;
        } catch (cause) {
          if (cause instanceof ServeError) throw cause;
        }
      }
      await delay(500, undefined, { signal });
    }
    throw new ServeError(unavailable);
  }

  function refresh(session: Session, status?: TailscaleStatus) {
    session.pending ??= verify(session, status)
      .catch((cause) =>
        current === session
          ? stop(cause instanceof ServeError ? cause.message : unavailable)
          : state,
      )
      .finally(() => {
        delete session.pending;
      });
    return session.pending;
  }

  return {
    async getStatus() {
      const session = current;
      const status = await getTailscaleStatus();
      if (session && current === session) await refresh(session, status);
      const { available, running, magicDnsName, ipv4 } = status;
      return { available, running, magicDnsName, ipv4, serve: state };
    },
    async setEnabled(enabled: boolean) {
      if (!enabled) return stop();
      if (current) return refresh(current);
      const port = getBackendPort();
      if (!port || !Number.isInteger(port) || port < 1 || port > 65535) return stop(missingBackend);
      const env = process.env;
      if (
        (env.T3CODE_MODE && env.T3CODE_MODE !== "desktop") ||
        (env.T3CODE_HOST && env.T3CODE_HOST !== "127.0.0.1") ||
        (env.T3CODE_PORT && Number(env.T3CODE_PORT) !== port) ||
        (env.T3CODE_TAILSCALE_SERVE && !/^(false|0|off|no)$/i.test(env.T3CODE_TAILSCALE_SERVE))
      ) {
        return stop("This server uses custom network settings. Manage Tailscale Serve there.");
      }
      current = { controller: new AbortController(), port };
      state = disabled();
      return refresh(current);
    },
    stop: () => stop(),
  };
}
