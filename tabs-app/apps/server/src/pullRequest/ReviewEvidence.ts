import {
  REVIEW_EVIDENCE_MAX_BYTES,
  PullRequestOperationError,
  ReviewEvidenceDownload,
  ReviewEvidenceItem,
  type PullRequestRef,
  type ReviewEvidenceReadInput,
  type ReviewEvidenceWriteInput,
  type ThreadPullRequestKey,
} from "@tabs/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient } from "effect/unstable/sql/SqlClient";

const MAX_ITEMS_PER_PULL_REQUEST = 24;

export function validReviewEvidence(kind: ReviewEvidenceWriteInput["kind"], base64: string) {
  const bytes = Buffer.from(base64, "base64");
  if (
    !bytes.length ||
    bytes.length > REVIEW_EVIDENCE_MAX_BYTES ||
    bytes.toString("base64") !== base64
  )
    return false;
  if (kind === "screenshot")
    return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (kind === "browser-capture") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  // Log files are downloaded as plain text and must round-trip as UTF-8.
  return !bytes.includes(0) && Buffer.from(bytes.toString("utf8")).equals(bytes);
}

function fail(detail: string, cause?: unknown) {
  return new PullRequestOperationError({
    operation: "reviewEvidence",
    detail,
    ...(cause === undefined ? {} : { cause }),
  });
}

export function reviewEvidence(sql: SqlClient, ref: PullRequestRef, key: ThreadPullRequestKey) {
  const filter = sql`project_id = ${ref.projectId} AND host = ${key.host} AND repository = ${key.repository} AND number = ${key.number}`;
  const fields = sql`id, head_sha AS "headSha", kind, name, created_at AS "createdAt"`;
  const rows = sql`SELECT ${fields} FROM pull_request_review_evidence WHERE ${filter} ORDER BY created_at DESC, id`;
  const list = (currentHeadSha: string | null) =>
    rows.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ReviewEvidenceItem))),
      Effect.map((items) => ({ currentHeadSha, items })),
      Effect.mapError((cause) => fail("Could not read review evidence.", cause)),
    );
  const read = (input: ReviewEvidenceReadInput) =>
    sql`SELECT ${fields}, base64 FROM pull_request_review_evidence WHERE ${filter} AND id = ${input.id}`.pipe(
      Effect.flatMap(([item]) => Schema.decodeUnknownEffect(ReviewEvidenceDownload)(item)),
      Effect.mapError((cause) => fail("Review evidence is no longer available.", cause)),
    );
  const write = (input: ReviewEvidenceWriteInput, currentHeadSha: string | null) =>
    Effect.gen(function* () {
      if (currentHeadSha !== input.expectedHeadSha) {
        return yield* fail(
          "The pull request moved. Refresh and attach evidence to its current revision.",
        );
      }
      if (!validReviewEvidence(input.kind, input.base64) || !input.name.trim()) {
        return yield* fail("Choose a supported screenshot or UTF-8 log within the size limit.");
      }
      const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString();
      // The bounded insert and duplicate suppression are one statement, including for retries.
      yield* sql`
        INSERT INTO pull_request_review_evidence
          (project_id, host, repository, number, id, head_sha, kind, name, created_at, base64)
        SELECT ${ref.projectId}, ${key.host}, ${key.repository}, ${key.number}, ${input.id},
               ${currentHeadSha}, ${input.kind}, ${input.name.trim()}, ${createdAt}, ${input.base64}
        WHERE (SELECT COUNT(*) FROM pull_request_review_evidence WHERE ${filter}) < ${MAX_ITEMS_PER_PULL_REQUEST}
        ON CONFLICT DO NOTHING
      `.pipe(Effect.mapError((cause) => fail("Could not save review evidence.", cause)));
      const stored = yield* read(input);
      if (
        stored.headSha !== currentHeadSha ||
        stored.base64 !== input.base64 ||
        stored.kind !== input.kind
      ) {
        return yield* fail("This attachment ID already belongs to different evidence.");
      }
      return yield* list(currentHeadSha);
    });
  const remove = (id: string, currentHeadSha: string | null) =>
    sql`DELETE FROM pull_request_review_evidence WHERE ${filter} AND id = ${id}`.pipe(
      Effect.mapError((cause) => fail("Could not remove review evidence.", cause)),
      Effect.andThen(list(currentHeadSha)),
    );
  return { list, read, write, remove };
}
