import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString, TurnItemId } from "./baseSchemas.ts";

export const McpAppTarget = {
  threadId: ThreadId,
  itemId: TurnItemId,
} as const;

const Name = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

export const McpAppToolInfoInput = Schema.Struct({ ...McpAppTarget, name: Name });
export type McpAppToolInfoInput = typeof McpAppToolInfoInput.Type;

export const McpAppToolInfo = Schema.Struct({
  callable: Schema.Boolean,
  readOnly: Schema.Boolean,
  title: Schema.optionalKey(Schema.String),
});
export type McpAppToolInfo = typeof McpAppToolInfo.Type;

export const McpAppCallToolInput = Schema.Struct({
  ...McpAppToolInfoInput.fields,
  arguments: Schema.Record(Schema.String, Schema.Json),
  confirmed: Schema.optionalKey(Schema.Boolean),
});
export type McpAppCallToolInput = typeof McpAppCallToolInput.Type;

export const McpAppCallToolResult = Schema.Struct({
  content: Schema.Array(Schema.Json),
  structuredContent: Schema.optionalKey(Schema.Json),
  isError: Schema.optionalKey(Schema.Boolean),
  _meta: Schema.optionalKey(Schema.Json),
});
export type McpAppCallToolResult = typeof McpAppCallToolResult.Type;

export const McpAppReadResourceInput = Schema.Struct({
  ...McpAppTarget,
  uri: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
export type McpAppReadResourceInput = typeof McpAppReadResourceInput.Type;

export const McpAppReadResourceResult = Schema.Struct({ contents: Schema.Array(Schema.Json) });
export type McpAppReadResourceResult = typeof McpAppReadResourceResult.Type;

export const McpAppInitialStateInput = Schema.Struct(McpAppTarget);
export type McpAppInitialStateInput = typeof McpAppInitialStateInput.Type;

export const McpAppInitialState = Schema.Struct({
  arguments: Schema.Record(Schema.String, Schema.Json),
  result: McpAppCallToolResult,
});
export type McpAppInitialState = typeof McpAppInitialState.Type;

/** Replaces prior context; no content clears it. */
export const McpAppUpdateModelContextInput = Schema.Struct({
  ...McpAppTarget,
  conversationThreadId: ThreadId,
  content: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  structuredContent: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type McpAppUpdateModelContextInput = typeof McpAppUpdateModelContextInput.Type;

export class McpAppRequestError extends Schema.TaggedError<McpAppRequestError>()(
  "McpAppRequestError",
  { threadId: ThreadId, detail: TrimmedNonEmptyString },
) {
  override get message() {
    return this.detail;
  }
}
