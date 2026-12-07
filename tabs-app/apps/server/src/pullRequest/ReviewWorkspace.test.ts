import { assert, it } from "@effect/vitest";
import { ProjectId } from "@tabs/contracts";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import Migration from "../persistence/Migrations/075_ReviewWorkspace.ts";
import { reviewEvidence } from "./ReviewEvidence.ts";
import { reviewWorkflow, startDueReviewWorkflows } from "./ReviewWorkflow.ts";

const reference = {
  projectId: ProjectId.make("review-project"),
  repository: "org/repo",
  number: 4,
};
const key = { host: "github.com", repository: "org/repo", number: 4 };
const id = "55555555-5555-4555-8555-555555555555";
const content = Buffer.from("pass: regression fixture\n").toString("base64");

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("review workspace storage", (it) => {
  it.effect(
    "scopes artifacts to the project and preserves the verified revision across clients",
    () =>
      Effect.gen(function* () {
        yield* Migration;
        const sql = yield* SqlClient.SqlClient;
        const send = reviewEvidence(sql, reference, key);
        const artifact = {
          ...reference,
          id,
          expectedHeadSha: "head-a",
          kind: "test-log" as const,
          name: "test.log",
          base64: content,
        };
        assert.isTrue(Effect.isEffect(send.write(artifact, "head-a")));
        const stale = yield* Effect.result(send.write(artifact, "head-b"));
        assert.equal(stale._tag, "Failure");
        const saved = yield* send.write(artifact, "head-a");
        assert.equal(saved.items[0]?.headSha, "head-a");
        const duplicate = yield* send.write(artifact, "head-a");
        assert.equal(duplicate.items.length, 1);
        const receive = reviewEvidence(sql, reference, key);
        const current = yield* receive.list("head-b");
        assert.equal(current.currentHeadSha, "head-b");
        assert.equal(current.items[0]?.headSha, "head-a");
        assert.equal((yield* receive.read({ ...reference, id })).base64, content);
        const otherRef = { ...reference, projectId: ProjectId.make("other-project") };
        assert.deepEqual((yield* reviewEvidence(sql, otherRef, key).list("head-a")).items, []);
        assert.deepEqual((yield* receive.remove(id, "head-b")).items, []);
      }),
  );

  it.effect("resumes a workflow through another client and serializes competing decisions", () =>
    Effect.gen(function* () {
      yield* Migration;
      const sql = yield* SqlClient.SqlClient;
      const desktop = reviewWorkflow(sql, reference, key);
      const phone = reviewWorkflow(sql, reference, key);
      const started = yield* desktop.apply(
        {
          _tag: "start",
          id,
          headSha: "head-a",
          title: "Validate changes",
          steps: [
            { title: "Run the tests", kind: "work" },
            { title: "Review results", kind: "approval" },
          ],
        },
        "head-a",
      );
      assert.equal(started.runs[0]?.version, 0);
      const decision = (
        version: number,
        action: "complete-step" | "approve" | "pause" | "resume",
      ) => ({
        _tag: "transition" as const,
        id,
        version,
        action,
        note: "Checked the result.",
      });
      const skipped = yield* Effect.result(phone.apply(decision(0, "approve"), "head-a"));
      assert.equal(skipped._tag, "Failure");
      yield* desktop.apply(decision(0, "pause"), "head-a");
      assert.equal((yield* phone.list("head-a")).runs[0]?.status, "paused");
      yield* phone.apply(decision(1, "resume"), "head-a");
      const both = yield* Effect.all(
        [
          Effect.result(desktop.apply(decision(2, "complete-step"), "head-a")),
          Effect.result(phone.apply(decision(2, "complete-step"), "head-a")),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(both.filter((value) => value._tag === "Success").length, 1);
      const stale = yield* Effect.result(phone.apply(decision(3, "approve"), "head-b"));
      assert.equal(stale._tag, "Failure");
      const finished = yield* phone.apply(decision(3, "approve"), "head-a");
      assert.equal(finished.runs[0]?.status, "completed");
      assert.equal(finished.runs[0]?.activity.length, 4);
    }),
  );
  it.effect("starts due workflows once after downtime and preserves manual approval", () =>
    Effect.gen(function* () {
      yield* Migration;
      const sql = yield* SqlClient.SqlClient;
      const ref = { ...reference, projectId: ProjectId.make("scheduled-review") };
      const review = reviewWorkflow(sql, ref, key);
      const dueAt = Date.parse("2026-11-25T08:05:00.000Z");
      yield* TestClock.setTime(dueAt - 60_000);
      const start = {
        _tag: "start" as const,
        id,
        headSha: "head-a",
        title: "Scheduled review",
        startsAt: new Date(dueAt).toISOString(),
        steps: [{ title: "Approve evidence", kind: "approval" as const }],
      };
      assert.equal(
        (yield* Effect.result(review.apply({ ...start, startsAt: "invalid" }, "head-a")))._tag,
        "Failure",
      );
      assert.equal((yield* review.apply(start, "head-a")).runs[0]?.status, "scheduled");
      const approve = {
        _tag: "transition" as const,
        id,
        version: 0,
        action: "approve" as const,
        note: "",
      };
      assert.equal((yield* Effect.result(review.apply(approve, "head-a")))._tag, "Failure");

      const cancelledId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
      yield* review.apply({ ...start, id: cancelledId }, "head-a");
      yield* review.apply({ ...approve, id: cancelledId, action: "cancel" }, "head-a");
      yield* startDueReviewWorkflows(sql);
      assert.equal(
        (yield* review.list("head-a")).runs.find((run) => run.id === id)?.status,
        "scheduled",
      );

      yield* TestClock.setTime(dueAt + 60_000);
      yield* Effect.all([startDueReviewWorkflows(sql), startDueReviewWorkflows(sql)], {
        concurrency: "unbounded",
      });
      const { runs } = yield* review.list("head-b");
      assert.equal(runs.find((run) => run.id === cancelledId)?.status, "cancelled");
      const active = runs.find((run) => run.id === id);
      assert.equal(active?.status, "active");
      assert.equal(active?.version, 1);
      assert.deepEqual(
        active?.activity.map((entry) => entry.action),
        ["scheduled-start"],
      );
      assert.equal(
        (yield* Effect.result(review.apply({ ...approve, version: 1 }, "head-b")))._tag,
        "Failure",
      );
      const finished = yield* review.apply({ ...approve, version: 1 }, "head-a");
      assert.equal(finished.runs.find((run) => run.id === id)?.status, "completed");
    }),
  );
});
