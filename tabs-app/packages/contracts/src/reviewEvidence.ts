import * as Schema from "effect/Schema";
import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { PullRequestRef } from "./pullRequest.ts";

export const REVIEW_EVIDENCE_MAX_BYTES = 768 * 1024;
const EvidenceId = Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/));
const EvidenceKind = Schema.Literals(["screenshot", "browser-capture", "test-log"]);
export const ReviewEvidenceItem = Schema.Struct({
  id: EvidenceId,
  headSha: TrimmedNonEmptyString,
  kind: EvidenceKind,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(180)),
  createdAt: IsoDateTime,
});
export type ReviewEvidenceItem = typeof ReviewEvidenceItem.Type;

export const ReviewEvidenceList = Schema.Struct({
  currentHeadSha: Schema.NullOr(TrimmedNonEmptyString),
  items: Schema.Array(ReviewEvidenceItem),
});
export type ReviewEvidenceList = typeof ReviewEvidenceList.Type;

export const ReviewEvidenceReadInput = Schema.Struct({ ...PullRequestRef.fields, id: EvidenceId });
export type ReviewEvidenceReadInput = typeof ReviewEvidenceReadInput.Type;

export const ReviewEvidenceWriteInput = Schema.Struct({
  ...PullRequestRef.fields,
  id: EvidenceId,
  expectedHeadSha: TrimmedNonEmptyString,
  kind: EvidenceKind,
  name: ReviewEvidenceItem.fields.name,
  base64: Schema.String.check(
    Schema.isMinLength(4),
    Schema.isMaxLength((REVIEW_EVIDENCE_MAX_BYTES * 4) / 3),
  ),
});
export type ReviewEvidenceWriteInput = typeof ReviewEvidenceWriteInput.Type;

export const ReviewEvidenceDownload = Schema.Struct({
  ...ReviewEvidenceItem.fields,
  base64: ReviewEvidenceWriteInput.fields.base64,
});
export type ReviewEvidenceDownload = typeof ReviewEvidenceDownload.Type;
