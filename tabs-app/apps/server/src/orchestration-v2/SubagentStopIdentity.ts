import * as DateTime from "effect/DateTime";

export function sameSubagentStart(left: DateTime.Utc | null, right: DateTime.Utc | null) {
  return left === null || right === null
    ? left === right
    : DateTime.toEpochMillis(left) === DateTime.toEpochMillis(right);
}
