import { execFile, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { promisify } from "node:util";

const exec = promisify(execFile);
const executable = process.platform === "win32" ? "tailscale.exe" : "tailscale";
// A dedicated private HTTPS port, outside the ports supported by Funnel.
export const DESKTOP_SERVE_PORT = 13773;

export interface TailscaleStatus {
  available: boolean;
  running: boolean;
  magicDnsName: string | null;
  ipv4: string | null;
  httpsEnabled: boolean;
}

function firstString(value: unknown): string | null {
  return Array.isArray(value) && typeof value[0] === "string" ? value[0] : null;
}

function parseStatus(value: unknown): TailscaleStatus {
  if (typeof value !== "object" || value === null) {
    throw new Error("Tailscale returned an invalid status response.");
  }
  const record = value as Record<string, unknown>;
  const self =
    typeof record.Self === "object" && record.Self !== null
      ? (record.Self as Record<string, unknown>)
      : null;
  const dnsName = typeof self?.DNSName === "string" ? self.DNSName.replace(/\.$/, "") : null;
  const hasHttps =
    self?.CapMap && typeof self.CapMap === "object"
      ? Object.hasOwn(self.CapMap, "https")
      : Array.isArray(self?.Capabilities) && self.Capabilities.includes("https");
  return {
    available: true,
    running: record.BackendState === "Running",
    magicDnsName: dnsName && dnsName.length > 0 ? dnsName : null,
    ipv4: firstString(self?.TailscaleIPs),
    httpsEnabled:
      hasHttps &&
      (record.CertDomains === undefined ||
        (Array.isArray(record.CertDomains) && record.CertDomains.includes(dnsName))),
  };
}

export async function getTailscaleStatus(): Promise<TailscaleStatus> {
  try {
    const { stdout } = await exec(executable, ["status", "--json"], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return parseStatus(JSON.parse(stdout) as unknown);
  } catch (cause) {
    // A stopped or signed-out daemon is different from an absent executable;
    // the UI should suggest starting Tailscale rather than reinstalling it.
    const code =
      typeof cause === "object" && cause !== null && "code" in cause
        ? (cause as { code?: unknown }).code
        : undefined;
    return {
      available: code !== "ENOENT",
      running: false,
      magicDnsName: null,
      ipv4: null,
      httpsEnabled: false,
    };
  }
}

export async function readServeConfig(signal: AbortSignal): Promise<unknown> {
  const { stdout } = await exec(executable, ["serve", "status", "--json"], {
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    signal,
  });
  return JSON.parse(stdout);
}

/** The IPC pipe closes on both clean shutdown and a desktop crash. The
 * foreground Serve rule belongs to the CLI's own IPN session and dies with it. */
export function runForegroundServe(
  port: number,
  owner: EventEmitter & { connected?: boolean; disconnect?: () => void },
): void {
  if (!owner.connected || !Number.isInteger(port) || port < 1 || port > 65535) return;
  const child = spawn(
    executable,
    ["serve", `--https=${DESKTOP_SERVE_PORT}`, `http://127.0.0.1:${port}`],
    { stdio: "ignore", windowsHide: true },
  );
  let timer: NodeJS.Timeout | undefined;
  const stop = () => {
    if (timer || child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 2000);
    timer.unref();
  };
  owner.once("disconnect", stop);
  owner.once("SIGTERM", stop);
  owner.once("SIGINT", stop);
  const finish = () => {
    clearTimeout(timer);
    if (owner.connected) owner.disconnect?.();
  };
  child.once("error", finish);
  child.once("close", finish);
}
