import { EnvironmentId, MessageId, ProviderInstanceId, ThreadId } from "@tabs/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  beginCodexComputerCheck,
  clearMcpProviderSession,
  readCodexComputerCheck,
  setMcpProviderSession,
  withAgentDeviceEnvironment,
  type ComputerUseRoute,
  type ComputerUseRouteReader,
} from "./McpProviderSession.ts";

describe("Codex desktop connection feedback", () => {
  const threadId = ThreadId.make("desktop-check");
  const first = MessageId.make("first");
  const second = MessageId.make("second");
  const session = {
    threadId,
    environmentId: EnvironmentId.make("desktop"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: "session",
    endpoint: "http://127.0.0.1/mcp",
    authorizationHeader: "Bearer private",
    browserToolsAvailable: true,
    computerUse: () => "codex" as const,
  };
  afterEach(() => clearMcpProviderSession(threadId));

  it("reports only the accepted turn and discards late replies for earlier checks", () => {
    setMcpProviderSession(session);
    const old = beginCodexComputerCheck(session, first);
    const current = beginCodexComputerCheck(session, second);
    expect(readCodexComputerCheck(threadId)).toBeUndefined();
    expect(old?.readRoute()).toBeUndefined();
    expect(current?.readRoute()).toBe("codex");
    current?.accept("codex-unverified");
    old?.accept("codex");
    expect(readCodexComputerCheck(threadId)).toEqual({ messageId: second, status: "unverified" });
    beginCodexComputerCheck(session, first)?.accept(undefined);
    expect(readCodexComputerCheck(threadId)).toBeUndefined();
  });

  it.each(["newer turn", "replacement session", "another Stop"] as const)(
    "cannot activate a late Codex confirmation after %s",
    (change) => {
      let token: symbol | undefined;
      let stopped = true;
      const current = {
        ...session,
        computerUse: ((probe) => {
          if (!probe) return stopped ? "released" : "codex";
          if (probe.phase === "begin") token = probe.newTask;
          if (token !== probe.newTask) return "released";
          if (probe.phase === "activate") stopped = false;
          return "codex";
        }) satisfies ComputerUseRouteReader,
      };
      setMcpProviderSession(current);
      const old = beginCodexComputerCheck(current, first)!;
      expect(old.readRoute({ phase: "begin", newTask: Symbol() })).toBe("codex");
      if (change === "newer turn") beginCodexComputerCheck(current, second);
      else if (change === "replacement session") setMcpProviderSession({ ...current });
      else token = undefined;
      old.accept("codex");
      expect(stopped).toBe(true);
      expect(readCodexComputerCheck(threadId)).toBeUndefined();
    },
  );

  it("can explain a failed new task after Stop without releasing the old window", () => {
    let activeProbe: symbol | undefined;
    const phases: string[] = [];
    const stopped = {
      ...session,
      computerUse: ((probe) => {
        if (!probe) return "released";
        phases.push(probe.phase);
        if (probe.phase === "begin") activeProbe = probe.newTask;
        return activeProbe === probe.newTask ? "codex" : "released";
      }) satisfies ComputerUseRouteReader,
    };
    setMcpProviderSession(stopped);
    const turn = beginCodexComputerCheck(stopped, second)!;
    expect(turn.readRoute()).toBe("released");
    expect(turn.readRoute({ phase: "begin", newTask: Symbol() })).toBe("codex");
    turn.accept("codex-unverified");
    expect(readCodexComputerCheck(threadId)).toEqual({ messageId: second, status: "unverified" });
    expect(turn.readRoute()).toBe("released");
    activeProbe = undefined;
    expect(readCodexComputerCheck(threadId)).toBeUndefined();
    expect(phases).toEqual(["begin", "check", "check"]);
  });

  it("cannot carry a result across credential replacement or thread release", () => {
    setMcpProviderSession(session);
    const old = beginCodexComputerCheck(session, first);
    const replacement = { ...session };
    setMcpProviderSession(replacement);
    beginCodexComputerCheck(replacement, second)?.accept("codex");
    expect(old?.readRoute()).toBeUndefined();
    old?.accept("codex-unverified");
    beginCodexComputerCheck(session, first)?.accept("codex-unverified");
    expect(readCodexComputerCheck(threadId)).toEqual({ messageId: second, status: "connected" });
    clearMcpProviderSession(threadId);
    expect(readCodexComputerCheck(threadId)).toBeUndefined();
    setMcpProviderSession(replacement);
    expect(readCodexComputerCheck(threadId)).toBeUndefined();
  });

  it.each(["tabs", "paused", "released", "disabled", undefined] as const)(
    "withdraws an old recommendation when the live route changes to %s",
    (route) => {
      let current: ComputerUseRoute | undefined = "codex";
      const active = { ...session, computerUse: () => current };
      setMcpProviderSession(active);
      beginCodexComputerCheck(active, first)?.accept("codex");
      expect(readCodexComputerCheck(threadId)).toEqual({ messageId: first, status: "connected" });
      current = route;
      expect(readCodexComputerCheck(threadId)).toBeUndefined();
      current = "codex";
      expect(readCodexComputerCheck(threadId)).toBeUndefined();
    },
  );
});

describe("device CLI environment", () => {
  it("preserves provider credentials and commands while routing devices to the owned daemon", () => {
    const environment = withAgentDeviceEnvironment(
      { PATH: "/provider/bin:/usr/bin", PROVIDER_KEY: "fixture" },
      {
        agentDeviceEnvironment: {
          PATH: "/t3/device/bin",
          PATH_SEPARATOR: ":",
          AGENT_DEVICE_DAEMON_BASE_URL: "http://127.0.0.1:9000",
          AGENT_DEVICE_DAEMON_AUTH_TOKEN: "fixture-device",
        },
      },
    );
    expect(environment).toEqual({
      PATH: "/t3/device/bin:/provider/bin:/usr/bin",
      PROVIDER_KEY: "fixture",
      AGENT_DEVICE_DAEMON_BASE_URL: "http://127.0.0.1:9000",
      AGENT_DEVICE_DAEMON_AUTH_TOKEN: "fixture-device",
    });
  });

  it("does not grant CLI access when device access was not supplied", () => {
    const environment = { PATH: "/usr/bin", PROVIDER_KEY: "fixture" };
    expect(withAgentDeviceEnvironment(environment, undefined)).toBe(environment);
    expect(withAgentDeviceEnvironment(environment, {})).toBe(environment);
  });
});
