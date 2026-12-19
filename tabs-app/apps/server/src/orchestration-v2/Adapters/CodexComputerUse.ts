import type {
  V2ListMcpServerStatusParams,
  V2ListMcpServerStatusResponse,
} from "effect-codex-app-server/schema";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { isFailedMcpResult } from "@tabs/shared/toolOutput";
import type { ComputerUseRouteReader } from "../../mcp/McpProviderSession.ts";
import { computerUseIntent, type DesktopTask } from "../ProviderComposerPrompt.ts";

const unifiedServer = "cua_repl";
const directServer = "computer-use";
const legacyServer = "node_repl";
const computerServers = [unifiedServer, directServer, legacyServer];
const unifiedPlugin = "unified-computer-use@openai-bundled";
const desktopPlugin = "computer-use@openai-bundled";

export function isCodexComputerServer(name: unknown): boolean {
  return typeof name === "string" && computerServers.includes(name);
}

/** Presentation metadata can identify private screen data, never its provenance. */
export function codexComputerSurface(metadata: unknown): boolean | undefined {
  if (!Predicate.isObject(metadata) || !("codex/toolSurface" in metadata)) return undefined;
  const surface = metadata["codex/toolSurface"];
  return Predicate.isObject(surface) && surface.kind === "computerUse";
}

// Codex 0.160–0.178 can replace an entire large MCP result in item/completed
// with one JSON string clipped in the middle of its PNG. The model got the
// original image. Keep the intact metadata for details and receipts, without
// persisting a megabyte of unusable base64 or offering a broken preview.
export function clippedWindowImageMetadata(content: unknown) {
  if (!Array.isArray(content) || content.length !== 1) return undefined;
  const [block] = content;
  if (!Predicate.isObject(block) || block.type !== "text" || isFailedMcpResult(block))
    return undefined;
  const value = block.text;
  if (
    typeof value !== "string" ||
    value.length > 1_100_000 ||
    !value.startsWith('{"content":[') ||
    !value.includes(" chars truncated…")
  )
    return undefined;
  try {
    const envelope: unknown = JSON.parse(value);
    if (
      !Predicate.isObject(envelope) ||
      envelope.isError !== false ||
      isFailedMcpResult(envelope) ||
      !Array.isArray(envelope.content) ||
      envelope.content.length !== 2
    )
      return undefined;
    const [text, image] = envelope.content;
    if (
      !Predicate.isObject(text) ||
      text.type !== "text" ||
      typeof text.text !== "string" ||
      text.text.length > 65_536 ||
      isFailedMcpResult(text) ||
      !Predicate.isObject(image) ||
      image.type !== "image" ||
      image.mimeType !== "image/png" ||
      typeof image.data !== "string" ||
      !image.data.startsWith("iVBORw0KGgo") ||
      !/…\d+ chars truncated…/u.test(image.data) ||
      isFailedMcpResult(image)
    )
      return undefined;
    const metadata: unknown = JSON.parse(text.text);
    if (
      !Predicate.isObject(metadata) ||
      isFailedMcpResult(metadata) ||
      !Predicate.isObject(metadata.screenshot) ||
      metadata.screenshot.mimeType !== "image/png" ||
      typeof metadata.screenshot.imageId !== "string" ||
      "data" in metadata.screenshot
    )
      return undefined;
    return { ...metadata, imageHistory: "truncated" };
  } catch {
    // A partial JSON document cannot attest to a successful action.
    return undefined;
  }
}

type ServerStatus = V2ListMcpServerStatusResponse["data"][number];

function isBundledRegistration(server: ServerStatus): boolean {
  // Only Codex's registration source identifies the plugin. An arbitrary
  // server can advertise the same display name, metadata and descriptions.
  if (
    server.httpOrigin != null ||
    server.authStatus === "notLoggedIn" ||
    server.toolsError != null
  ) {
    return false;
  }
  if (server.name === unifiedServer) return server.pluginId === unifiedPlugin;
  if (server.name === legacyServer) return server.pluginId === desktopPlugin;
  return (
    server.name === directServer &&
    (server.pluginId === desktopPlugin || server.pluginId === unifiedPlugin)
  );
}

function hasNativeControls(server: ServerStatus): boolean {
  if (server.runtimeStatus !== "connected" || !isBundledRegistration(server)) return false;
  const has = (tool: string) => server.tools[tool]?.name === tool;
  if (server.name === unifiedServer || server.name === legacyServer) {
    // The app-managed runtime can serve browsers alone. The existence of a
    // JavaScript tool or the Stop hook says nothing about desktop support.
    const js = server.tools.js;
    if (js?.name !== "js") return false;
    const surface = codexComputerSurface(js._meta);
    if (surface !== undefined) return surface;
    // Older builds include the configured use case. The unified runtime
    // can replace it with a surface-specific API guide, without _meta.
    const description = js.description ?? "";
    return (
      /^\s*(?:[-*] )?Control desktop apps on (?:macOS|Windows) through Computer Use\.\s*$/im.test(
        description,
      ) ||
      (server.name === unifiedServer &&
        /^Control native apps(?: or browsers)? on the user[’']s computer by reading or operating UI\./u.test(
          description,
        ) &&
        /^[ \t]*(?:let|const) app = await cua\.getApp\(/mu.test(description))
    );
  }
  return (
    (has("list_apps") || has("list_windows")) &&
    (has("get_app_state") || has("get_window_state") || has("screenshot")) &&
    (has("click") || has("type_text") || has("set_value"))
  );
}

// Codex 0.156.1 ignores serverName and returns the whole inventory. The thread
// normally includes t3-code alongside the desktop plugin. Never merge separate
// results, accept a repeated name, or guess between two desktop controllers.
function inventoryController(servers: V2ListMcpServerStatusResponse["data"]) {
  const candidates = servers.filter((server) => isCodexComputerServer(server.name));
  if (new Set(candidates.map((server) => server.name)).size !== candidates.length) return undefined;
  const eligible = candidates.filter(
    (server) =>
      hasNativeControls(server) ||
      (server.runtimeStatus === "starting" && isBundledRegistration(server)),
  );
  return eligible.length === 1 ? eligible[0] : undefined;
}

/** Only suggest a native driver after checking the current native thread's real connection. */
export const resolveCodexComputerUse = Effect.fn("CodexComputerUse.resolve")(function* (input: {
  readonly nativeThreadId: string;
  readonly readRoute: ComputerUseRouteReader;
  readonly message: DesktopTask;
  readonly continuation?: boolean;
  readonly hadComputerContext?: boolean;
  readonly list: (
    params: V2ListMcpServerStatusParams,
  ) => Effect.Effect<V2ListMcpServerStatusResponse, unknown>;
}) {
  const initial = input.readRoute();
  const intent = computerUseIntent(input.message);
  // Removing a key from additionalContext does not remove old developer
  // messages. An explicit desktop request can also follow a provider restart.
  if (!initial) {
    return input.hadComputerContext || intent !== "none" ? ("disabled" as const) : undefined;
  }
  if (initial !== "codex" && initial !== "released") return initial;
  const stopped = initial === "released" ? initial : undefined;
  if (intent === "tabs") return stopped ?? ("tabs" as const);
  if (input.continuation || intent === "continue" || intent === "none") return stopped;
  const newTask = stopped ? Symbol() : undefined;
  if (newTask) {
    if (intent !== "new-target") return stopped;
    const fresh = input.readRoute({ newTask, phase: "begin" });
    if (fresh !== "codex") return fresh ?? ("disabled" as const);
  }

  // A cold bundled plugin can take several hundred milliseconds to answer.
  // Only recheck a single trusted registration that explicitly reports startup.
  // The deadline covers all probes, including the time spent waiting between them.
  const native = yield* Effect.gen(function* () {
    let inventory: ServerStatus | undefined;
    for (const serverName of computerServers) {
      for (const delay of [0, 100, 200, 400]) {
        if (delay) yield* Effect.sleep(delay);
        if (input.readRoute(newTask ? { newTask, phase: "check" } : undefined) !== "codex")
          return false;
        const result = yield* input
          .list({
            threadId: input.nativeThreadId,
            serverName,
            detail: "toolsAndAuthOnly",
          })
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!result) {
          if (inventory) return false;
          break;
        }
        if (result.nextCursor != null) return false;
        if (inventory || result.data.length > 1) {
          const candidate = inventoryController(result.data);
          if (
            !candidate ||
            (inventory &&
              (candidate.name !== inventory.name || candidate.pluginId !== inventory.pluginId))
          )
            return false;
          if (hasNativeControls(candidate)) return true;
          inventory = candidate;
          continue;
        }
        const [server] = result.data;
        if (!server) break;
        // The legacy inventory can consist of just t3-code when no plugin is installed.
        if (!isCodexComputerServer(server.name)) return false;
        if (server.name !== serverName) break;
        if (hasNativeControls(server)) return true;
        if (server.runtimeStatus !== "starting" || !isBundledRegistration(server)) break;
      }
      if (inventory) return false;
    }
    return false;
  }).pipe(
    Effect.timeout("1200 millis"),
    Effect.orElseSucceed(() => false),
  );
  // Discovery only selects the instructions to send. The provider may
  // decline the turn, so keep Stop in force through turn/start.
  const current = input.readRoute(newTask ? { newTask, phase: "check" } : undefined);
  return current === "codex" && !native
    ? ("codex-unverified" as const)
    : (current ?? ("disabled" as const));
});
