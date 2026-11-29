import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as TanStackSourceApi from "../sourceControl/TanStackSourceApi.ts";
import * as TanStackSourcePullRequestProvider from "./TanStackSourcePullRequestProvider.ts";

const REPO_REF = {
  host: "source.tanstack.com",
  repository: "Acme/Web",
  cwd: "/repo",
  number: 42,
} as const;

const HEAD_SHA = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const RUN_ID = "12345678-1234-1234-1234-1234567890ab";

function basePull(overrides: Record<string, unknown> = {}) {
  return {
    number: 42,
    title: "Fix Source actions",
    state: "open",
    draft: false,
    author: "alice",
    labels: ["bug"],
    head: "Acme:fix/actions",
    createdAt: 1_000,
    body: "Original description",
    base: "main",
    headRepo: "Acme/Web",
    headSha: HEAD_SHA,
    mergedAt: null,
    mergeable: true,
    changedFiles: 1,
    reviewRequests: ["carol"],
    autoMerge: null,
    locked: false,
    ...overrides,
  };
}

function mockApi(
  handler: (req: {
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
  }) => unknown,
) {
  return Effect.provideService(
    TanStackSourceApi.TanStackSourceApi,
    TanStackSourceApi.TanStackSourceApi.of({
      request: (input) => {
        const req: TanStackSourceApi.TanStackSourceApiRequest =
          typeof input === "string" ? { method: "GET", path: input } : input;
        const result = handler({
          method: req.method ?? "GET",
          path: req.path,
          body: req.body,
        });
        return Effect.succeed(typeof result === "string" ? result : JSON.stringify(result));
      },
    }),
  );
}

it.effect("exposes full Source PR detail, checks, stack, permissions, and diff contents", () => {
  return Effect.gen(function* () {
    const provider = yield* TanStackSourcePullRequestProvider.make;
    assert.deepEqual(provider.capabilities.actions, [
      "merge",
      "ready",
      "draft",
      "close",
      "reopen",
      "update-branch",
      "enable-auto-merge",
      "disable-auto-merge",
    ]);
    assert.deepEqual(provider.capabilities.mergeMethods, ["merge", "squash"]);
    assert.deepEqual(provider.capabilities.updateMethods, ["merge", "rebase"]);
    assert.isTrue(provider.capabilities.edit?.changeRequest);
    assert.isTrue(provider.capabilities.edit?.comment);
    assert.isTrue(provider.capabilities.labels);
    assert.isTrue(provider.capabilities.reviewers.request);
    assert.isFalse(provider.capabilities.reviewers.listCandidates);

    const detail = yield* provider.getChangeRequest(REPO_REF);
    assert.equal(detail.checksState, "passing");
    assert.equal(detail.baseComparison, "behind");
    assert.equal(detail.autoMergeEnabled, false);
    assert.deepEqual(
      detail.reviewers.map((r) => r.login),
      ["carol"],
    );
    assert.deepEqual(detail.stack, { number: 41, position: 2, size: 2, base: "main" });
    assert.deepEqual(detail.checks, [
      {
        name: "CI/test",
        status: "success",
        description: "All tests green",
        url: `https://source.tanstack.com/@Acme/Web/ci/${RUN_ID}?job=test`,
        required: true,
      },
    ]);
    assert.deepEqual(detail.viewerPermissions, {
      actions: ["draft", "close", "merge", "update-branch", "enable-auto-merge"],
      comment: true,
      resolve: true,
      verdicts: ["approve", "request-changes", "comment"],
      requestReviewers: true,
      labels: true,
      updateMethods: ["merge", "rebase"],
    });

    const summary = yield* provider.getChangeRequestSummary!(REPO_REF);
    assert.equal(summary.checksState, "passing");

    const checks = yield* provider.getChangeRequestChecks!(REPO_REF);
    assert.equal(checks.state, "open");
    assert.equal(checks.checks[0]?.name, "CI/test");

    const stack = yield* provider.getChangeRequestStack!(REPO_REF);
    assert.equal(stack?.number, 41);
    assert.equal(stack?.layers.length, 2);

    const contents = yield* provider.getDiffFileContents!({
      ...REPO_REF,
      changeType: "change",
      oldPath: "src/app.ts",
      newPath: "src/app.ts",
    });
    assert.deepEqual(contents, { oldContents: "before", newContents: "after" });

    const createdContents = yield* provider.getDiffFileContents!({
      ...REPO_REF,
      changeType: "new",
      oldPath: "src/new.ts",
      newPath: "src/new.ts",
    });
    assert.deepEqual(createdContents, { oldContents: "", newContents: "after" });
  }).pipe(
    mockApi(({ path }) => {
      if (path === "/user") return { username: "bob" };
      if (path === "/repos/Acme/Web/pulls/42") return basePull();
      if (path === "/repos/Acme/Web/pulls/42/files") {
        return {
          available: true,
          truncated: false,
          mergeBaseSha: BASE_SHA,
          headSha: HEAD_SHA,
          files: [{ path: "src/app.ts", additions: 2, deletions: 1 }],
        };
      }
      if (path.startsWith("/repos/Acme/Web/check-runs?")) {
        return [
          {
            jobId: "job-1",
            name: "test",
            status: "completed",
            conclusion: "success",
            startedAt: 2_000,
            summary: "# All tests green\ndetails",
          },
        ];
      }
      if (path.startsWith("/repos/Acme/Web/ci/runs?")) {
        return {
          items: [
            {
              id: RUN_ID,
              workflow: "CI",
              headSha: HEAD_SHA,
              createdAt: 1_500,
              htmlUrl: `https://source.tanstack.com/@Acme/Web/ci/${RUN_ID}`,
            },
          ],
          next: null,
        };
      }
      if (path === `/repos/Acme/Web/ci/runs/${RUN_ID}`) {
        return { id: RUN_ID, jobs: [{ key: "test", name: "test", jobId: "job-1" }] };
      }
      if (path === "/repos/Acme/Web/pulls/42/checks") {
        return {
          checks: [{ name: "CI/test", state: "success" }],
          upToDate: false,
          mayMerge: true,
        };
      }
      if (path === "/repos/Acme/Web/pulls/42/stack") {
        return {
          members: [
            { number: 41, title: "Base PR", headRef: "base-feat", baseRef: "main", draft: false },
            {
              number: 42,
              title: "Top PR",
              headRef: "fix/actions",
              baseRef: "base-feat",
              draft: false,
            },
          ],
        };
      }
      if (path.startsWith("/repos/Acme/Web/contents/")) {
        return {
          binary: false,
          truncated: false,
          content: path.includes(`ref=${BASE_SHA}`) ? "before" : "after",
        };
      }
      throw new Error(`Unexpected Source route ${path}`);
    }),
  );
});

it.effect("runs all PR actions, metadata updates, reviews, comments, and thread operations", () => {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  return Effect.gen(function* () {
    const provider = yield* TanStackSourcePullRequestProvider.make;

    yield* provider.runAction({ ...REPO_REF, action: "merge", mergeMethod: "squash" });
    yield* provider.runAction({ ...REPO_REF, action: "ready" });
    yield* provider.runAction({ ...REPO_REF, action: "draft" });
    yield* provider.runAction({ ...REPO_REF, action: "close" });
    yield* provider.runAction({ ...REPO_REF, action: "reopen" });
    yield* provider.runAction({ ...REPO_REF, action: "update-branch", updateMethod: "rebase" });
    yield* provider.runAction({ ...REPO_REF, action: "enable-auto-merge", mergeMethod: "squash" });
    yield* provider.runAction({ ...REPO_REF, action: "disable-auto-merge" });

    yield* provider.updateChangeRequest!({ ...REPO_REF, title: "New title", body: "New body" });
    yield* provider.comment({ ...REPO_REF, body: "Hello PR" });
    yield* provider.updateComment!({
      ...REPO_REF,
      commentId: "99",
      kind: "issue-comment",
      body: "Edited PR",
    });

    yield* provider.submitReview({
      ...REPO_REF,
      verdict: "request-changes",
      body: "Please update",
      comments: [
        {
          path: "src/app.ts",
          position: { kind: "added", newLine: 12 },
          body: "Inline remark",
        },
      ],
    });

    const reviewerCandidates = yield* provider.listReviewerCandidates(REPO_REF);
    assert.deepEqual(reviewerCandidates, { candidates: [], truncated: false });
    yield* provider.setReviewerRequest({
      ...REPO_REF,
      reviewers: [{ id: "carol", kind: "user" }],
      requested: true,
    });
    yield* provider.setReviewerRequest({
      ...REPO_REF,
      reviewers: [{ id: "carol", kind: "user" }],
      requested: false,
    });

    const labelCandidates = yield* provider.listLabelCandidates!(REPO_REF);
    assert.deepEqual(labelCandidates, {
      candidates: [
        { name: "bug", color: "d73a4a", description: "Bug", isApplied: true },
        { name: "docs", color: null, description: null, isApplied: false },
      ],
      truncated: false,
    });
    const repoLabels = yield* provider.listRepositoryLabels!(REPO_REF);
    assert.equal(repoLabels.items.length, 2);

    yield* provider.setLabels!({ ...REPO_REF, labels: ["docs"], applied: true });
    yield* provider.setLabels!({ ...REPO_REF, labels: ["bug fix"], applied: false });

    yield* provider.replyToThread({ ...REPO_REF, threadId: "7", body: "Fixed" });
    yield* provider.setThreadResolution({ ...REPO_REF, threadId: "7", resolved: true });

    const invalidComment = yield* Effect.flip(
      provider.updateComment!({
        ...REPO_REF,
        commentId: "not-a-number",
        kind: "issue-comment",
        body: "x",
      }),
    );
    assert.equal(invalidComment.reason, "failed");

    const invalidThread = yield* Effect.flip(
      provider.replyToThread({ ...REPO_REF, threadId: "../evil", body: "x" }),
    );
    assert.equal(invalidThread.reason, "failed");

    const reactionErr = yield* Effect.flip(
      provider.setReaction({ ...REPO_REF, content: "thumbs-up", reacted: true }),
    );
    assert.equal(reactionErr.reason, "failed");

    assert.deepEqual(calls, [
      {
        method: "PUT",
        path: "/repos/Acme/Web/pulls/42/merge",
        body: { merge_method: "squash", sha: HEAD_SHA },
      },
      { method: "PUT", path: "/repos/Acme/Web/pulls/42/ready", body: undefined },
      { method: "DELETE", path: "/repos/Acme/Web/pulls/42/ready", body: undefined },
      { method: "PATCH", path: "/repos/Acme/Web/pulls/42", body: { state: "closed" } },
      { method: "PATCH", path: "/repos/Acme/Web/pulls/42", body: { state: "open" } },
      {
        method: "POST",
        path: "/repos/Acme/Web/pulls/42/update-branch",
        body: { rebase: true, sha: HEAD_SHA },
      },
      {
        method: "PUT",
        path: "/repos/Acme/Web/pulls/42/auto-merge",
        body: { merge_method: "squash" },
      },
      { method: "DELETE", path: "/repos/Acme/Web/pulls/42/auto-merge", body: undefined },
      {
        method: "PATCH",
        path: "/repos/Acme/Web/pulls/42",
        body: { title: "New title", body: "New body" },
      },
      { method: "POST", path: "/repos/Acme/Web/issues/42/comments", body: { body: "Hello PR" } },
      {
        method: "PATCH",
        path: "/repos/Acme/Web/issues/comments/99",
        body: { body: "Edited PR" },
      },
      {
        method: "POST",
        path: "/repos/Acme/Web/pulls/42/reviews",
        body: {
          verdict: "changes_requested",
          body: "Please update",
          comments: [
            {
              path: "src/app.ts",
              side: "new",
              line: 12,
              commitId: HEAD_SHA,
              body: "Inline remark",
            },
          ],
        },
      },
      {
        method: "POST",
        path: "/repos/Acme/Web/pulls/42/reviewers",
        body: { add: ["carol"] },
      },
      {
        method: "POST",
        path: "/repos/Acme/Web/pulls/42/reviewers",
        body: { remove: ["carol"] },
      },
      {
        method: "POST",
        path: "/repos/Acme/Web/issues/42/labels",
        body: { labels: ["docs"] },
      },
      {
        method: "DELETE",
        path: "/repos/Acme/Web/issues/42/labels/bug%20fix",
        body: undefined,
      },
      {
        method: "POST",
        path: "/repos/Acme/Web/pulls/42/comments",
        body: { replyTo: 7, body: "Fixed" },
      },
      {
        method: "PUT",
        path: "/repos/Acme/Web/pulls/42/threads/7",
        body: { resolved: true },
      },
    ]);
  }).pipe(
    mockApi((req) => {
      if (req.method === "GET") {
        if (req.path === "/repos/Acme/Web/pulls/42") return basePull();
        if (req.path === "/repos/Acme/Web/labels") {
          return [
            { name: "bug", color: "d73a4a", description: "Bug" },
            { name: "docs", color: null, description: null },
          ];
        }
        throw new Error(`Unexpected GET ${req.path}`);
      }
      calls.push(req);
      return {};
    }),
  );
});

it.effect("narrows viewer permissions for draft, authored, locked, and closed PRs", () => {
  let current = basePull({ draft: true, author: "alice", locked: true });
  return Effect.gen(function* () {
    const provider = yield* TanStackSourcePullRequestProvider.make;
    const draftAuthored = yield* provider.getViewerPermissions(REPO_REF);
    assert.deepEqual(draftAuthored, {
      actions: ["ready", "close", "update-branch", "enable-auto-merge"],
      comment: false,
      resolve: true,
      verdicts: ["comment"],
      requestReviewers: true,
      labels: true,
      updateMethods: ["merge", "rebase"],
    });

    current = basePull({
      state: "closed",
      author: "bob",
      autoMerge: { method: "squash" },
    });
    const closed = yield* provider.getViewerPermissions(REPO_REF);
    assert.deepEqual(closed.actions, ["reopen"]);
    assert.isFalse(closed.requestReviewers);
    assert.deepEqual(closed.updateMethods, []);
  }).pipe(
    mockApi(({ path }) => {
      if (path === "/user") return { username: "alice" };
      if (path === "/repos/Acme/Web/pulls/42") return current;
      throw new Error(`Unexpected GET ${path}`);
    }),
  );
});
