/**
 * An app-owned task hosted on a linked environment has no child thread in this
 * database. Keep these predicates beside the projection schema so startup
 * recovery can index and revisit remote tasks without loading every task row.
 */
export const REMOTE_DELEGATED_TASK_CONDITION = `origin = 'app_owned' AND child_thread_id IS NULL
  AND json_valid(payload_json) AND json_type(payload_json, '$.remoteChild') = 'object'`;

/** Remote work to follow after startup, plus stopped tasks still owing a stop. */
export const OPEN_REMOTE_DELEGATED_TASK = `(
  json_type(payload_json, '$.result') = 'null'
  OR (
    json_extract(payload_json, '$.status') IN ('cancelled', 'interrupted')
    AND json_type(payload_json, '$.remoteChild.stoppedThere') IS NOT 'true'
  )
  OR json_type(payload_json, '$.remoteChild.stoppedThere') = 'false'
)`;

/** A lifecycle report is scoped to the parent record and the exact destination thread. */
export const remoteTaskScopeMatches = (input: {
  readonly taskThreadId: string;
  readonly parentThreadId: string;
  readonly reservedEnvironmentId: string;
  readonly reportedEnvironmentId: string;
  readonly reservedChildThreadId: string | undefined;
  readonly reportedChildThreadId: string;
}) =>
  input.taskThreadId === input.parentThreadId &&
  input.reservedEnvironmentId === input.reportedEnvironmentId &&
  (input.reservedChildThreadId === undefined ||
    input.reservedChildThreadId === input.reportedChildThreadId);
