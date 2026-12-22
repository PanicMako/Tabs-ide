import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDesktopTailscaleServe } from "./tailscaleServe";
import { runForegroundServe } from "./tailscale";

const { execFile, spawn } = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for("nodejs.util.promisify.custom")]: execFile }),
  spawn,
}));

const host = "office.example.ts.net";
const endpointUrl = "https://office.example.ts.net:13773";
const local = "http://127.0.0.1:51234";
const descriptor = { environmentId: "office", capabilities: { tabsOrchestration: true } };
const page =
  '<script type="module" crossorigin src="/assets/index-a1b2c3d4.js"></script><div id="root"></div>';
const running = {
  BackendState: "Running",
  Self: { DNSName: host + ".", CapMap: { https: null }, TailscaleIPs: ["100.64.0.2"] },
  CertDomains: [host],
};
const mapping = {
  TCP: { "13773": { HTTPS: true } },
  Web: { [host + ":13773"]: { Handlers: { "/": { Proxy: local } } } },
};
const occupied = { Foreground: { first: mapping } };
const disabled = { enabled: false, endpointUrl: null, error: null };
const enabled = { enabled: true, endpointUrl, error: null };

function setup() {
  const worker = Object.assign(new EventEmitter(), {
    connected: true,
    disconnect: vi.fn(() => {
      worker.connected = false;
      worker.emit("close", 0);
    }),
  });
  const backend = { port: 51234 as number | null };
  const api = createDesktopTailscaleServe(() => backend.port);
  const cli = { status: running as unknown, config: null as unknown };
  execFile.mockImplementation(async (_name, args) => {
    if (args.join(" ") === "status --json") return { stdout: JSON.stringify(cli.status) };
    if (args.join(" ") === "serve status --json") return { stdout: JSON.stringify(cli.config) };
    throw new Error("Unexpected command");
  });
  spawn.mockImplementation(() => {
    cli.config = occupied;
    return worker;
  });
  const respond = (url: string) =>
    url.endsWith("/pair")
      ? new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } })
      : Response.json(descriptor);
  const request = vi.fn(async (url: string) => respond(url));
  vi.stubGlobal("fetch", request);
  return { api, cli, worker, backend, request, respond };
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const name of ["T3CODE_TAILSCALE_SERVE", "T3CODE_PORT", "T3CODE_HOST", "T3CODE_MODE"]) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("private desktop phone access", () => {
  it("reads the machine status without changing Serve or probing a network endpoint", async () => {
    const { api, request } = setup();
    expect(await api.getStatus()).toEqual({
      available: true,
      running: true,
      magicDnsName: host,
      ipv4: "100.64.0.2",
      serve: disabled,
    });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(spawn).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("coalesces opt-ins, checks both environments and pages, and stops only its foreground process", async () => {
    const { api, request, worker, cli } = setup();
    cli.config = { TCP: { "443": { HTTPS: true } }, AllowFunnel: { [host + ":8443"]: true } };
    expect(await Promise.all([api.setEnabled(true), api.setEnabled(true)])).toEqual([
      enabled,
      enabled,
    ]);
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [expect.stringMatching(/tailscaleServeWorker\.js$/), "51234"],
      expect.objectContaining({ windowsHide: true }),
    );
    for (const origin of [local, endpointUrl]) {
      for (const path of ["/.well-known/t3/environment", "/pair"]) {
        expect(request).toHaveBeenCalledWith(
          origin + path,
          expect.objectContaining({ redirect: "error", credentials: "omit", cache: "no-store" }),
        );
      }
    }
    expect(await api.setEnabled(false)).toEqual(disabled);
    expect(await api.setEnabled(false)).toEqual(disabled);
    expect(worker.disconnect).toHaveBeenCalledOnce();
    expect(execFile.mock.calls.every(([, args]) => args.includes("status"))).toBe(true);
  });

  it.each([
    { BackendState: "NeedsLogin" },
    { ...running, Self: { DNSName: host } },
    { ...running, CertDomains: ["different.example.ts.net"] },
    { ...running, Self: { ...running.Self, DNSName: "evil.com@office.example.ts.net" } },
    { ...running, Self: { ...running.Self, DNSName: "office.example.ts.net.evil.com" } },
  ])("won't launch setup or trust unverified HTTPS names", async (invalid) => {
    const { api, cli, request } = setup();
    cli.status = invalid;
    expect(await api.setEnabled(true)).toMatchObject({ ...disabled, error: expect.any(String) });
    expect(spawn).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    mapping,
    occupied,
    { Services: { "svc:other": mapping } },
    { AllowFunnel: { "different.example.ts.net:13773": true } },
    { Web: { "different.example.ts.net:13773": {} } },
    { Foreground: [] },
    { unexpected: { routes: [] } },
    "not a config",
  ])("refuses occupied or unknown configurations", async (config) => {
    const { api, cli } = setup();
    cli.config = config;
    expect(await api.setEnabled(true)).toMatchObject({ ...disabled, error: expect.any(String) });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("preserves externally managed settings and refuses a conflicting desktop opt-in", async () => {
    const { api, request } = setup();
    vi.stubEnv("T3CODE_TAILSCALE_SERVE", "true");
    expect(await api.setEnabled(true)).toMatchObject({ ...disabled, error: expect.any(String) });
    expect(spawn).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("requires the bundled UI before starting Serve and redacts failures", async () => {
    const { api, request } = setup();
    request.mockImplementationOnce(async () => Response.json(descriptor));
    request.mockImplementationOnce(async () => new Response("Dev page"));
    expect(await api.setEnabled(true)).toMatchObject({ ...disabled, error: expect.any(String) });
    expect(spawn).not.toHaveBeenCalled();
    execFile.mockRejectedValue(new Error("secret-token"));
    expect(JSON.stringify(await api.setEnabled(true))).not.toContain("secret-token");
  });

  it.each(["descriptor", "page"] as const)("stops on another server's %s", async (mismatch) => {
    const { api, request, respond, worker } = setup();
    request.mockImplementation(async (url) => {
      if (!url.startsWith(endpointUrl)) return respond(url);
      if (mismatch === "descriptor" && url.endsWith("/environment"))
        return Response.json({ ...descriptor, environmentId: "different" });
      if (mismatch === "page" && url.endsWith("/pair"))
        return new Response("Placeholder", { headers: { "Content-Type": "text/html" } });
      return respond(url);
    });
    expect(await api.setEnabled(true)).toMatchObject({ ...disabled, error: expect.any(String) });
    expect(worker.disconnect).toHaveBeenCalledOnce();
  });

  it("cannot start after cancellation during preflight", async () => {
    const { api } = setup();
    let resolve!: (value: { stdout: string }) => void;
    execFile.mockImplementationOnce(() => new Promise((done) => (resolve = done)));
    const starting = api.setEnabled(true);
    await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
    expect(await api.setEnabled(false)).toEqual(disabled);
    resolve({ stdout: JSON.stringify(running) });
    expect(await starting).toEqual(disabled);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("invalidates a route after backend replacement, foreground exit, or loss of ownership", async () => {
    for (const cause of ["port", "exit", "owner", "funnel"]) {
      const { api, cli, worker, backend } = setup();
      expect(await api.setEnabled(true)).toEqual(enabled);
      if (cause === "port") backend.port = 56789;
      if (cause === "exit") worker.emit("close", 1);
      if (cause === "owner") cli.config = { Foreground: { other: mapping } };
      if (cause === "funnel")
        cli.config = { ...occupied, AllowFunnel: { [host + ":13773"]: true } };
      expect((await api.getStatus()).serve).toMatchObject({
        ...disabled,
        error: expect.any(String),
      });
      if (cause !== "exit") expect(worker.disconnect).toHaveBeenCalledOnce();
    }
  });
});

describe("foreground worker", () => {
  it("keeps Serve private and stops it when desktop IPC closes, even after a crash", () => {
    const cli = Object.assign(new EventEmitter(), {
      kill: vi.fn(),
      exitCode: null,
      signalCode: null,
    });
    spawn.mockReturnValue(cli);
    const owner = Object.assign(new EventEmitter(), { connected: true, disconnect: vi.fn() });
    runForegroundServe(51234, owner);
    expect(spawn).toHaveBeenCalledWith(
      expect.stringMatching(/^tailscale(\.exe)?$/),
      ["serve", "--https=13773", local],
      expect.objectContaining({ stdio: "ignore", windowsHide: true }),
    );
    owner.emit("disconnect");
    expect(cli.kill).toHaveBeenCalledOnce();
    cli.emit("close", 0);
  });
});
