import { OrchestratorMcpFailure, RELAY_ITEM_KINDS, RELAY_MAX_OPS } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/unstable/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as RelayNotebookService from "../../../relayNotebook/RelayNotebookService.ts";

// Loose on purpose: the handler decodes each op against the real RelayOp schema, and a small
// advertised schema keeps every agent's context cheap.
const RelayToolOp = Schema.Struct({
  op: Schema.Literals(["create", "update", "delete"]),
  id: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(RELAY_ITEM_KINDS)),
  title: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Literals(["open", "done"])),
  pinned: Schema.optional(Schema.Boolean),
  tags: Schema.optional(Schema.Array(Schema.String)),
  dueAt: Schema.optional(Schema.NullOr(Schema.String)),
  externalKey: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  personal: Schema.optional(Schema.Boolean),
});

export const RelayParameters = Schema.Struct({
  action: Schema.Literals(["read", "write"]),
  /** read: words to match; kind/status narrow it. */
  query: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(RELAY_ITEM_KINDS)),
  status: Schema.optional(Schema.Literals(["open", "done", "all"])),
  /** write: up to RELAY_MAX_OPS changes, applied in order. */
  ops: Schema.optional(Schema.Array(RelayToolOp)),
});

export const RelayTool = Tool.make("relay", {
  description: `Relay is the user's project notebook: to-dos, reminders, context and notes. The user may text you "@relay ..." (e.g. "@relay fetch the latest GitHub issues into my to-dos", "@relay remember we deploy from main"); do the work, then record the result here and reply in one short line. read{query?,kind?,status?: open(default)|done|all} lists this project's items plus personal ones. write{ops:[...]} (max ${RELAY_MAX_OPS}) ops: create{kind: todo|reminder|context|note, title, body?, tags?, dueAt? ISO-8601 with offset (required for reminder), pinned?, url?, externalKey?, personal?}, update{id, title?, body?, status? open|done, dueAt?, tags?, pinned?, kind?}, delete{id}. Use externalKey like "github:owner/repo#123" when importing so re-syncs update instead of duplicating. "context" items are facts any agent in this project should know; read them before planning.`,
  parameters: RelayParameters,
  success: Schema.Record(Schema.String, Schema.Unknown),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    RelayNotebookService.RelayNotebookService,
  ],
})
  .annotate(Tool.Title, "Relay notebook")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const RelayToolkit = Toolkit.make(RelayTool);
