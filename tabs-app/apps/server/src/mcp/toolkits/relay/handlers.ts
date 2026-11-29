import {
  OrchestratorMcpFailure,
  type ProjectId,
  type RelayItem,
  RelayNotebookError,
  RelayOp,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as RelayNotebookService from "../../../relayNotebook/RelayNotebookService.ts";
import { relayItemLine, searchRelayItems } from "../../../relayNotebook/relayNotebookLogic.ts";
import { readCaller, readMutationCaller } from "../../threadAccess.ts";
import { type RelayParameters, RelayToolkit } from "./tools.ts";

type Input = typeof RelayParameters.Type;
type ToolOp = NonNullable<Input["ops"]>[number];

const READ_LIMIT = 80;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const fromRelayError = (error: RelayNotebookError) => invalid(error.message);

const decodeOp = Schema.decodeUnknownExit(RelayOp);

/** Maps one loose tool op onto the real schema with a message an agent can fix. */
export function toRelayOp(raw: ToolOp, index: number): RelayOp | string {
  const where = `ops[${index}] (${raw.op})`;
  if (raw.dueAt !== undefined && raw.dueAt !== null && Number.isNaN(Date.parse(raw.dueAt))) {
    return `${where}: dueAt must be an ISO-8601 time, e.g. 2026-11-28T09:00:00+05:30.`;
  }
  const dueAt =
    raw.dueAt === undefined || raw.dueAt === null ? raw.dueAt : new Date(raw.dueAt).toISOString();
  let candidate: Record<string, unknown>;
  switch (raw.op) {
    case "create":
      if (raw.kind === "reminder" && (dueAt === undefined || dueAt === null)) {
        return `${where}: a reminder needs dueAt.`;
      }
      candidate = {
        op: "create",
        kind: raw.kind ?? "todo",
        title: raw.title,
        body: raw.body,
        pinned: raw.pinned,
        tags: raw.tags,
        dueAt,
        externalKey: raw.externalKey,
        url: raw.url,
        ...(raw.personal === true ? { projectId: null } : {}),
      };
      break;
    case "update":
      candidate = {
        op: "update",
        id: raw.id,
        kind: raw.kind,
        title: raw.title,
        body: raw.body,
        status: raw.status,
        pinned: raw.pinned,
        tags: raw.tags,
        dueAt,
        url: raw.url,
      };
      break;
    case "delete":
      candidate = { op: "delete", id: raw.id };
      break;
  }
  const defined = Object.fromEntries(
    Object.entries(candidate).filter(([, value]) => value !== undefined),
  );
  const decoded = decodeOp(defined);
  return decoded._tag === "Success"
    ? decoded.value
    : `${where}: needs ${raw.op === "create" ? "a non-empty title (max 300 chars)" : "an id"}; check field types.`;
}

const inScope = (projectId: ProjectId | null) => (item: RelayItem) =>
  projectId === null || item.projectId === null || item.projectId === projectId;

export const layer = RelayToolkit.toLayer({
  relay: (input) =>
    Effect.gen(function* () {
      const relay = yield* RelayNotebookService.RelayNotebookService;
      if (input.action === "read") {
        const { caller } = yield* readCaller();
        const projectId = caller?.projectId ?? null;
        const snapshot = yield* relay.snapshot.pipe(Effect.mapError(fromRelayError));
        const status = input.status ?? "open";
        const scoped = snapshot.items.filter(
          (item) =>
            inScope(projectId)(item) &&
            (input.kind === undefined || item.kind === input.kind) &&
            (status === "all" || item.status === status),
        );
        const matches = searchRelayItems(scoped, input.query ?? "");
        // Pinned and context first: they shape everything else the agent does.
        const ordered = matches.toSorted(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            Number(b.kind === "context") - Number(a.kind === "context"),
        );
        return {
          count: matches.length,
          items: ordered.slice(0, READ_LIMIT).map((item) => ({
            line: relayItemLine(item),
            ...(item.body.trim() === "" ? {} : { body: item.body.slice(0, 600) }),
          })),
          ...(matches.length > READ_LIMIT ? { truncated: true } : {}),
        };
      }

      const rawOps = input.ops ?? [];
      if (rawOps.length === 0) return yield* invalid("write needs ops.");
      const ops: RelayOp[] = [];
      for (const [index, raw] of rawOps.entries()) {
        const op = toRelayOp(raw, index);
        if (typeof op === "string") return yield* invalid(op);
        ops.push(op);
      }
      const { caller } = yield* readMutationCaller();
      const applied = yield* relay
        .apply(ops, {
          author: "agent",
          defaultProjectId: caller?.projectId ?? null,
          threadId: caller?.id ?? null,
        })
        .pipe(Effect.mapError(fromRelayError));
      return {
        ok: true,
        applied: applied.map((entry) => `${entry.op} ${relayItemLine(entry.item)}`),
      };
    }),
});
