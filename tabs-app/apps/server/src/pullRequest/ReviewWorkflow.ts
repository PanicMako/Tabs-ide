import {
  PullRequestOperationError,
  ReviewWorkflowRun,
  type PullRequestRef,
  type ReviewWorkflowAction,
  type ThreadPullRequestKey,
} from "@tabs/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient } from "effect/unstable/sql/SqlClient";

export function advanceReviewWorkflow(
  run: ReviewWorkflowRun,
  action: Extract<ReviewWorkflowAction, { _tag: "transition" }>,
  at: string,
): ReviewWorkflowRun | null {
  if (run.id !== action.id || run.version !== action.version) return null;
  if (run.status !== "active" && run.status !== "paused" && run.status !== "scheduled") return null;
  // Bound optional activity without preventing a paused run from finishing.
  if (action.action === "pause" && run.activity.length >= 30) return null;
  const current = run.steps[run.nextStep];
  if (!current) return null;

  let status: ReviewWorkflowRun["status"] = run.status;
  let nextStep = run.nextStep;
  if (action.action === "cancel") {
    status = "cancelled";
  } else if (action.action === "resume" && run.status === "paused") {
    status = "active";
  } else if (run.status !== "active") {
    return null;
  } else if (action.action === "pause") {
    status = "paused";
  } else if (action.action === "reject" && current.kind === "approval") {
    status = "rejected";
  } else if (
    (action.action === "complete-step" && current.kind === "work") ||
    (action.action === "approve" && current.kind === "approval")
  ) {
    nextStep += 1;
    if (nextStep === run.steps.length) status = "completed";
  } else {
    return null;
  }
  return {
    ...run,
    version: run.version + 1,
    nextStep,
    status,
    activity: [
      ...run.activity,
      { at, action: action.action, step: run.nextStep, note: action.note },
    ],
  };
}

const Json = Schema.fromJsonString(ReviewWorkflowRun);
const Decode = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ run: Json })));
const Encode = Schema.encodeEffect(Json);

function fail(detail: string, cause?: unknown) {
  return new PullRequestOperationError({
    operation: "reviewWorkflow",
    detail,
    ...(cause === undefined ? {} : { cause }),
  });
}

/** One atomic state change per due run, including recovery after a server restart. */
export const startDueReviewWorkflows = Effect.fn("startDueReviewWorkflows")(function* (
  sql: SqlClient,
) {
  const now = new Date(yield* Clock.currentTimeMillis).toISOString();
  yield* sql`
    UPDATE pull_request_review_workflows
    SET scheduled_at = NULL, version = version + 1,
        run_json = json_insert(
          json_set(run_json, '$.status', 'active', '$.version', version + 1),
          '$.activity[#]', json_object('at', ${now}, 'action', 'scheduled-start', 'step', 0, 'note', '')
        )
    WHERE scheduled_at <= ${now}
  `;
});

export function reviewWorkflow(sql: SqlClient, ref: PullRequestRef, key: ThreadPullRequestKey) {
  const filter = sql`project_id = ${ref.projectId} AND host = ${key.host} AND repository = ${key.repository} AND number = ${key.number}`;
  const list = (currentHeadSha: string | null) =>
    sql`SELECT run_json AS run FROM pull_request_review_workflows WHERE ${filter} ORDER BY created_at DESC, id`.pipe(
      Effect.flatMap(Decode),
      Effect.map((rows) => ({ currentHeadSha, runs: rows.map(({ run }) => run) })),
      Effect.mapError((cause) => fail("Could not read workflows.", cause)),
    );
  const apply = (action: ReviewWorkflowAction, currentHeadSha: string | null) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString();
      const current = (yield* list(currentHeadSha)).runs.find((run) => run.id === action.id);
      if (action._tag === "start") {
        if (current) return yield* list(currentHeadSha);
        if (currentHeadSha !== action.headSha)
          return yield* fail("Start the workflow on the current revision.");
        if (!action.title.trim() || action.steps.some(({ title }) => !title.trim())) {
          return yield* fail("Name the workflow and each step.");
        }
        const startTime = action.startsAt === undefined ? null : Date.parse(action.startsAt);
        if (startTime !== null && !(startTime > Date.parse(at))) {
          return yield* fail("Choose a start time in the future.");
        }
        const scheduledAt = startTime === null ? null : new Date(startTime).toISOString();
        const encoded = yield* Encode({
          ...action,
          createdAt: at,
          status: scheduledAt === null ? "active" : "scheduled",
          nextStep: 0,
          version: 0,
          activity: [],
        });
        const changed = yield* sql`
          INSERT INTO pull_request_review_workflows
          (project_id, host, repository, number, id, created_at, version, run_json, scheduled_at)
          SELECT ${ref.projectId}, ${key.host}, ${key.repository}, ${key.number}, ${action.id}, ${at}, 0, ${encoded}, ${scheduledAt}
          WHERE (SELECT COUNT(*) FROM pull_request_review_workflows WHERE ${filter}) < 32
          ON CONFLICT DO NOTHING
          RETURNING id
        `;
        if (!changed.length) {
          const refreshed = yield* list(currentHeadSha);
          if (refreshed.runs.some((run) => run.id === action.id)) return refreshed;
          return yield* fail("This pull request already has the maximum of 32 workflows.");
        }
      } else {
        if (!current) return yield* fail("Workflow is no longer available.");
        if (action.action !== "cancel" && currentHeadSha !== current.headSha) {
          return yield* fail(
            "This workflow belongs to an earlier revision. Start a new one for the current revision.",
          );
        }
        const next = advanceReviewWorkflow(current, action, at);
        if (!next) return yield* fail("That action is no longer available. Refresh the workflow.");
        const encoded = yield* Encode(next);
        const changed = yield* sql`
          UPDATE pull_request_review_workflows SET run_json = ${encoded}, version = ${next.version}, scheduled_at = NULL
          WHERE ${filter} AND id = ${action.id} AND version = ${action.version}
          RETURNING id
        `;
        if (!changed.length) return yield* fail("The workflow changed. Refresh and try again.");
      }
      return yield* list(currentHeadSha);
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof PullRequestOperationError
          ? cause
          : fail("Could not update the workflow.", cause),
      ),
    );
  return { list, apply };
}
