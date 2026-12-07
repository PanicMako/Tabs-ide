import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { PullRequestRef } from "./pullRequest.ts";

const RunId = Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/));
const Label = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120));
const Note = Schema.String.check(Schema.isMaxLength(1000));
export const ReviewWorkflowStep = Schema.Struct({
  title: Label,
  kind: Schema.Literals(["work", "approval"]),
});
export type ReviewWorkflowStep = typeof ReviewWorkflowStep.Type;

export const ReviewWorkflowStart = Schema.TaggedStruct("start", {
  id: RunId,
  headSha: TrimmedNonEmptyString,
  title: Label,
  startsAt: Schema.optionalKey(IsoDateTime),
  steps: Schema.Array(ReviewWorkflowStep).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
});
const Action = Schema.TaggedStruct("transition", {
  id: RunId,
  version: NonNegativeInt,
  action: Schema.Literals(["complete-step", "approve", "reject", "pause", "resume", "cancel"]),
  note: Note,
});
export const ReviewWorkflowAction = Schema.Union([ReviewWorkflowStart, Action]);
export type ReviewWorkflowAction = typeof ReviewWorkflowAction.Type;

export const ReviewWorkflowRun = Schema.Struct({
  ...ReviewWorkflowStart.fields,
  version: NonNegativeInt,
  status: Schema.Literals(["scheduled", "active", "paused", "completed", "rejected", "cancelled"]),
  nextStep: NonNegativeInt,
  createdAt: IsoDateTime,
  activity: Schema.Array(
    Schema.Struct({
      at: IsoDateTime,
      action: Schema.Union([Action.fields.action, Schema.Literal("scheduled-start")]),
      step: NonNegativeInt,
      note: Note,
    }),
  ),
});
export type ReviewWorkflowRun = typeof ReviewWorkflowRun.Type;

export const ReviewWorkflowActionInput = Schema.Struct({
  ...PullRequestRef.fields,
  action: ReviewWorkflowAction,
});
export type ReviewWorkflowActionInput = typeof ReviewWorkflowActionInput.Type;

export const ReviewWorkflowList = Schema.Struct({
  currentHeadSha: Schema.NullOr(TrimmedNonEmptyString),
  runs: Schema.Array(ReviewWorkflowRun),
});
export type ReviewWorkflowList = typeof ReviewWorkflowList.Type;
