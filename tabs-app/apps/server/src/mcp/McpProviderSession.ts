import type {
  EnvironmentId,
  MessageId,
  NativeComputerState,
  ProviderInstanceId,
  ServerSettings,
  ThreadId,
} from "@tabs/contracts";
import type { DesktopTaskProbe } from "../computerUse/nativeWindows.ts";

/** A routing hint for a turn. The live window grant still authorizes every Tabs operation. */
export type ComputerUseRoute =
  | ServerSettings["computerUsePreferredProvider"]
  | "codex-unverified"
  | "disabled"
  | "paused"
  | "released";

export type ComputerUseRouteReader = (probe?: DesktopTaskProbe) => ComputerUseRoute | undefined;

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /**
   * Whether this credential includes the "preview" capability. Adapters read
   * it to keep developer instructions truthful: when the user withholds agent
   * browser access, the prompt must not advertise `preview_*` tools that every
   * call would reject.
   */
  readonly browserToolsAvailable: boolean;
  /** Read at dispatch so a preference change or takeover also reaches an existing session. */
  readonly computerUse?: ComputerUseRouteReader;
  /** Capabilities the credential grants ("preview", "device"). */
  readonly capabilities?: ReadonlySet<string>;
  /**
   * Set when the session may drive devices. Adapters spread this into the
   * provider subprocess environment so the `agent-device` CLI is on PATH and
   * already pointed at the server's daemon; the agent never handles a token.
   */
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
}

/** Provider env with the device variables applied over `base`, or `base` untouched. */
export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}

interface ProviderSession {
  readonly config: McpProviderSessionConfig;
  codexCheck?: NativeComputerState["codexCheck"];
  /** Recheck only this attempt to start an unrelated task after Stop. */
  newTask?: symbol;
}

const sessionsByThread = new Map<ThreadId, ProviderSession>();

export function setMcpProviderSession(config: McpProviderSessionConfig): void {
  sessionsByThread.set(config.threadId, { config });
}

export function readMcpProviderSession(threadId: ThreadId): McpProviderSessionConfig | undefined {
  return sessionsByThread.get(threadId)?.config;
}

/** Publish only after turn/start succeeds. Recheck both the session and the
 * original Stop token before activating an accepted task on a new target. */
export function beginCodexComputerCheck(config: McpProviderSessionConfig, messageId: MessageId) {
  if (readMcpProviderSession(config.threadId) !== config) return;
  const turn: ProviderSession = { config };
  sessionsByThread.set(config.threadId, turn);
  return {
    readRoute(probe?: DesktopTaskProbe) {
      if (sessionsByThread.get(config.threadId) !== turn) return;
      if (probe?.phase === "begin") turn.newTask = probe.newTask;
      return config.computerUse?.(probe);
    },
    accept(route: ComputerUseRoute | undefined) {
      if (sessionsByThread.get(config.threadId) !== turn) return;
      if (
        route === "codex" &&
        turn.newTask &&
        config.computerUse?.({ phase: "activate", newTask: turn.newTask }) !== "codex"
      )
        return;
      if (route === "codex" || route === "codex-unverified") {
        turn.codexCheck = { messageId, status: route === "codex" ? "connected" : "unverified" };
      }
    },
  };
}

export function readCodexComputerCheck(threadId: ThreadId) {
  const session = sessionsByThread.get(threadId);
  if (!session?.codexCheck) return;
  // An unavailable plugin keeps Stop in force. Check the original probe
  // without activating it, so a later Stop invalidates this hint too.
  const probe =
    session.codexCheck.status === "unverified" && session.newTask
      ? { phase: "check" as const, newTask: session.newTask }
      : undefined;
  if (session.config.computerUse?.(probe) === "codex") return session.codexCheck;
  delete session.codexCheck;
}

export function clearMcpProviderSession(threadId: ThreadId): void {
  sessionsByThread.delete(threadId);
}

export function clearAllMcpProviderSessions(): void {
  sessionsByThread.clear();
}
