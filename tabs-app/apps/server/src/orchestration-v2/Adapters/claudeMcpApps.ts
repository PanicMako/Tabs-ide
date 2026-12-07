import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { normalizeMcpAppToolResult } from "@tabs/shared/mcpApp";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export const CLAUDE_MCP_APP_CAPABILITIES = [
  "mcp_tool_ui_meta_v1",
  "mcp_read_resource_v1",
  "mcp_call_result_not_for_model_v1",
] as const;

export const supportsClaudeMcpApps = (capabilities: ReadonlySet<string>) =>
  CLAUDE_MCP_APP_CAPABILITIES.every((capability) => capabilities.has(capability));

const PermissionRules = Schema.Struct({
  state: Schema.Struct({
    rules: Schema.Array(
      Schema.Struct({
        behavior: Schema.Literals(["allow", "deny", "ask"]),
        rule: Schema.String,
        notInEffect: Schema.optionalKey(Schema.Boolean),
      }),
    ),
    errors: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
});
export type ClaudeMcpPermissionRule = (typeof PermissionRules.Type.state.rules)[number];
export const decodeClaudeMcpPermissionRules = Schema.decodeUnknownEffect(PermissionRules);

/** Claude may match aliases outside the advertised status list, so deny broadly. */
export function claudeDeniesMcpAppCalls(rules: readonly ClaudeMcpPermissionRule[]): boolean {
  return rules.some(({ behavior, rule, notInEffect }) => {
    const tool = rule.split("(", 1)[0]?.trim().toLowerCase() ?? "";
    return (
      behavior === "deny" &&
      notInEffect !== true &&
      (tool.startsWith("mcp__") || tool.includes("*"))
    );
  });
}

const namePart = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

function serverPrefix(server: string) {
  const normalized = namePart(server);
  const prefix = server.startsWith("claude.ai ")
    ? normalized.replace(/_+/g, "_").replace(/^_|_$/g, "")
    : normalized;
  return `mcp__${prefix}__`;
}

export const claudeMcpAppToolName = (server: string, tool: string) =>
  `${serverPrefix(server)}${namePart(tool)}`;

type StatusTool = NonNullable<McpServerStatus["tools"]>[number];

export function uniqueClaudeMcpAppTool(
  statuses: readonly McpServerStatus[],
  qualifiedTool: string,
): { readonly server: string; readonly tool: StatusTool } | undefined {
  const matches = statuses.flatMap((status) => {
    if (status.status !== "connected" || status.source === "sdk") return [];
    return (status.tools ?? [])
      .filter((tool) => claudeMcpAppToolName(status.name, tool.name) === qualifiedTool)
      .map((tool) => ({ status, tool }));
  });
  if (matches.length !== 1) return undefined;
  const match = matches[0]!;
  const prefix = serverPrefix(match.status.name);
  const ambiguous = statuses.some((status) => {
    if (status === match.status) return false;
    const other = serverPrefix(status.name);
    return prefix.startsWith(other) || other.startsWith(prefix);
  });
  return ambiguous ? undefined : { server: match.status.name, tool: match.tool };
}

/** Claude flattens model-facing result content to text in the user frame. */
export function normalizeClaudeMcpAppResult(value: unknown) {
  const record = Predicate.isObject(value) && !Array.isArray(value) ? value : undefined;
  const content = record ? record.content : value;
  return normalizeMcpAppToolResult({
    content: typeof content === "string" ? [{ type: "text", text: content }] : content,
    structuredContent: record?.structuredContent,
    isError: record?.isError,
    _meta: record?.["_meta"],
  });
}
