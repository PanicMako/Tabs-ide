import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { ProjectId } from "@tabs/contracts";
import {
  AZURE_DEVOPS_ISSUE_HOST,
  azureDevOpsIssueScopeFromRemote,
} from "@tabs/shared/threadIssueLinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";
import { describe, expect, it } from "vitest";
import { azureDevOpsIssues } from "./AzureDevOpsIssues.ts";

const scope = {
  projectId: ProjectId.make("azure-project"),
  tracker: "azure-devops",
  host: AZURE_DEVOPS_ISSUE_HOST,
  scope: "examples/Platform Tools",
} as const;
const createdAt = "2026-11-22T08:09:10Z";
const updatedAt = "2026-11-26T08:09:10.1234567Z";
const item = (id: number, project = "PLATFORM TOOLS") => ({
  id,
  fields: {
    "System.TeamProject": project,
    "System.Title": `Issue ${id}`,
    "System.State": "Doing",
    "System.CreatedDate": createdAt,
    "System.ChangedDate": updatedAt,
    "System.WorkItemType": "Bug",
    "System.Tags": "First; Second",
    "System.AssignedTo": { displayName: "Test Member", uniqueName: "member@example.test" },
    "Microsoft.VSTS.TCM.ReproSteps": "Click the issue link.",
  },
});

function fixture() {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const calls: Array<{
      args: readonly string[];
      body: unknown;
      text: Record<string, { path: string; contents: string }>;
    }> = [];
    const driver = azureDevOpsIssues(
      {
        execute: ({ args }) =>
          Effect.gen(function* () {
            expect(args).toContain("https://dev.azure.com/examples");
            expect(args).toContain("false");
            const file = args[args.indexOf("--in-file") + 1];
            const body =
              args.includes("--in-file") && file
                ? JSON.parse(yield* fs.readFileString(file).pipe(Effect.orDie))
                : null;
            const text: Record<string, { path: string; contents: string }> = {};
            for (const arg of args) {
              const split = arg.indexOf("=@");
              if (split < 0) continue;
              const path = arg.slice(split + 2);
              text[arg.slice(0, split)] = {
                path,
                contents: yield* fs.readFileString(path).pipe(Effect.orDie),
              };
            }
            calls.push({ args, body, text });
            const resource = args[args.indexOf("--resource") + 1];
            let json: unknown;
            if (resource === "workitemtypes") {
              json = {
                value: [
                  {
                    name: "Bug",
                    states: [
                      { name: "Doing", category: "InProgress" },
                      { name: "Verified", category: "Completed" },
                    ],
                  },
                ],
              };
            } else if (resource === "wiql") {
              json = { workItems: [{ id: 12 }, { id: 7 }, { id: 6 }, { id: 3 }] };
            } else if (resource === "workitemsbatch") {
              json = { value: [item(6), item(12), item(7, "Other project"), item(99)] };
            } else if (resource === "updates") {
              const skip = Number(
                args.find((entry) => entry.startsWith("$skip="))?.slice(6) ?? "0",
              );
              json = {
                value: Array.from({ length: 100 }, (_, index) => ({
                  id: skip + index + 2,
                  revisedDate: "9999-01-01T00:00:00Z",
                  revisedBy: { displayName: "Owner" },
                  ...(index === 0
                    ? {
                        fields: {
                          "System.ChangedDate": { newValue: updatedAt },
                          "System.State": { oldValue: "Doing", newValue: "Verified" },
                          "System.Title": { oldValue: "Before", newValue: "After" },
                          "System.Tags": { oldValue: "old; unchanged", newValue: "unchanged; new" },
                          "System.AssignedTo": {
                            oldValue: "Avery",
                            newValue: { displayName: "Riley" },
                          },
                        },
                      }
                    : {}),
                })),
              };
            } else if (resource === "tags") {
              json = { value: [{ name: "Ready" }, { name: " Ready " }] };
            } else if (args.includes("list-member")) {
              json = [
                { identity: { uniqueName: "me@example.test", displayName: "Me" } },
                { identity: { uniqueName: "team", isContainer: true } },
              ];
            } else if (args.includes("team") && args.includes("list")) {
              json = [{ id: "2d7216c8-a15a-4b7c-a50d-9a653a4f6e45" }, { id: "@outside-file" }];
            } else if (args.includes("repos") && args.includes("pr")) {
              json = {
                pullRequestId: 37,
                title: "A related PR",
                sourceRefName: "refs/heads/task",
                targetRefName: "refs/heads/main",
                status: "active",
                _links: {
                  web: {
                    href: "https://examples.visualstudio.com/Platform%20Tools/_git/Mono/pullrequest/37",
                  },
                },
              };
            } else if (args.includes("create")) {
              json = item(43);
            } else if (resource === "comments" && !args.includes("POST")) {
              json = {
                comments: [
                  {
                    id: 2,
                    text: "Latest",
                    createdBy: { displayName: "Owner" },
                    createdDate: updatedAt,
                    reactions: [{ type: "like", count: 2, isCurrentUserEngaged: true }],
                  },
                  { id: 1, text: "Deleted", createdDate: createdAt, isDeleted: true },
                ],
                continuationToken: args.includes("continuationToken=older") ? null : "older",
              };
            } else if (args.includes("show")) {
              const key = Number(args[args.indexOf("--id") + 1]);
              json = {
                ...item(key, key === 7 ? "Other project" : "Platform Tools"),
                relations: [
                  { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/project%2Frepo%2F37" },
                  { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/%bad-encoding" },
                ],
              };
            } else {
              json = {};
            }
            return {
              stdout: JSON.stringify(json),
              stderr: "",
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }),
      },
      fs,
      "/workspace",
      scope,
    );
    return { calls, driver };
  });
}

describe("Azure DevOps issues", () => {
  it("derives the Boards project from modern and legacy Git clone URLs", () => {
    for (const remote of [
      "https://dev.azure.com/examples/Platform%20Tools/_git/Monorepo",
      "git@ssh.dev.azure.com:v3/examples/Platform%20Tools/Monorepo",
      "https://examples.visualstudio.com/DefaultCollection/Platform%20Tools/_git/Monorepo",
      "git@vs-ssh.visualstudio.com:v3/examples/Platform%20Tools/Monorepo",
    ]) {
      expect(azureDevOpsIssueScopeFromRemote(remote)).toBe("examples/platform tools");
    }
    expect(
      azureDevOpsIssueScopeFromRemote("https://dev.azure.com/examples/%40file/_git/Monorepo"),
    ).toBeNull();
  });

  it("pages one scoped WIQL query and hydrates bounded IDs in the original order", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { calls, driver } = yield* fixture();
        const page = yield* driver.list({
          ...scope,
          state: "open",
          limit: 3,
          query: "can't",
          sort: "created",
          labels: ["First"],
        });
        expect(page.entries.map(({ key }) => key)).toEqual(["12", "6"]);
        expect(page.entries[0]).toMatchObject({
          ...scope,
          url: "https://dev.azure.com/examples/Platform%20Tools/_workitems/edit/12",
        });
        expect(page.nextCursor).toBe(`${createdAt}|6`);
        expect(calls[1]?.body).toMatchObject({
          query: expect.stringContaining(
            "WHERE [System.TeamProject] = 'Platform Tools' AND [System.State] NOT IN ('Verified') AND [System.Title] CONTAINS 'can''t'",
          ),
        });
        expect(calls[1]?.args).toContain("$top=4");
        expect(calls[2]?.body).toMatchObject({ ids: [12, 7, 6] });

        const invalid = yield* Effect.flip(
          driver.list({ ...scope, state: "all", cursor: "bad|1" }),
        );
        expect(invalid.detail).toContain("Invalid Azure DevOps issue page cursor");
        expect(calls).toHaveLength(3);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
  });

  it("checks project ownership before reading comments and posting writes", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { calls, driver } = yield* fixture();
        const details = yield* driver.detail("12");
        expect(details).toMatchObject({
          title: "Issue 12",
          body: "Click the issue link.",
          states: [
            { name: "Doing", category: "open" },
            { name: "Verified", category: "closed" },
          ],
          comments: [
            {
              id: "2",
              author: "Owner",
              reactions: [{ content: "thumbs-up", count: 2, viewerHasReacted: true }],
            },
          ],
          nextCommentCursor: "older",
        });
        expect(details.events?.slice(0, 6).map(({ kind, detail }) => [kind, detail])).toEqual([
          ["closed", "Verified"],
          ["renamed", "After"],
          ["unlabeled", "old"],
          ["labeled", "new"],
          ["unassigned", "Avery"],
          ["assigned", "Riley"],
        ]);
        expect(details.events).toHaveLength(30);
        expect(details.linkedPullRequests).toMatchObject([
          {
            number: 37,
            title: "A related PR",
            url: "https://dev.azure.com/examples/platform%20tools/_git/mono/pullrequest/37",
            closesIssue: false,
          },
        ]);
        expect(calls.filter(({ args }) => args.includes("updates"))).toHaveLength(5);
        expect((yield* driver.comments("12", "older")).nextCursor).toBeNull();

        for (const operation of [
          driver.verify("7"),
          driver.comment("7", "out of scope"),
          driver.setState("7", "Verified"),
          driver.update("7", { ...scope, key: "7", title: "Do not update" }),
          driver.setReaction({
            ...scope,
            key: "7",
            subjectId: "2",
            content: "heart",
            reacted: true,
          }),
        ]) {
          const failure = yield* Effect.flip(operation);
          expect(failure.detail).toContain("does not belong to the selected project");
        }
        const wrongState = yield* Effect.flip(driver.setState("12", "@file"));
        expect(wrongState.detail).toContain("state supported");
        const unsafe = yield* Effect.flip(driver.comments("12", "@file"));
        expect(unsafe.detail).toContain("Invalid Azure DevOps comments cursor");
        expect(calls.every(({ args }) => !args.includes("POST") && !args.includes("update"))).toBe(
          true,
        );

        yield* driver.comment("12", "@body with arbitrary text");
        expect(calls.at(-1)?.body).toEqual({ text: "@body with arbitrary text" });
        expect(calls.at(-1)?.args).toContain("workItemId=12");
        yield* driver.setState("12", "Verified");
        expect(calls.at(-1)?.args).toContain("--state=Verified");
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
  });
  it("creates and edits in one scoped CLI write and cleans up staged private text", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { calls, driver } = yield* fixture();
        const input = {
          ...scope,
          title: "@user-supplied-path",
          body: "@another-path\nReproduce with keyboard",
          labels: ["One", "Two"],
          assignees: ["@literal"],
        };
        expect((yield* driver.create(input)).key).toBe("43");
        const created = calls.at(-1)!;
        expect(created.args).toContain("--type=Bug");
        expect(created.args).toContain("--project=Platform Tools");
        expect(created.args).toContain("System.Tags=One; Two");
        expect(created.text["--title"]?.contents).toBe(input.title);
        expect(created.text["Microsoft.VSTS.TCM.ReproSteps"]?.contents).toBe(input.body);
        expect(created.text["System.AssignedTo"]?.contents).toBe("@literal");
        for (const { path } of Object.values(created.text)) {
          expect(yield* fs.exists(path)).toBe(false);
        }
        expect(created.args).not.toContain("--title=@user-supplied-path");

        yield* driver.update("12", { ...input, key: "12", labels: [], assignees: [] });
        expect(calls.filter(({ args }) => args.includes("update"))).toHaveLength(1);
        const updated = calls.at(-1)!;
        expect(updated.args).toContain("System.Tags=");
        expect(updated.args).toContain("System.AssignedTo=");
        expect(updated.text["Microsoft.VSTS.TCM.ReproSteps"]?.contents).toBe(input.body);

        const invalid = yield* Effect.flip(
          driver.update("12", { ...scope, key: "12", labels: ["x;y"] }),
        );
        expect(invalid.detail).toContain("semicolon");
        expect(calls.filter(({ args }) => args.includes("update"))).toHaveLength(1);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
  });

  it("samples project candidates and changes only supported comment reactions", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { calls, driver } = yield* fixture();
        const candidates = yield* driver.candidates();
        expect(candidates.labels.map(({ name }) => name)).toEqual(["Ready"]);
        expect(candidates.assignees.map(({ login }) => login)).toEqual(["me@example.test"]);
        expect(candidates.truncated).toBe(true);
        expect(calls.filter(({ args }) => args.includes("list-member"))).toHaveLength(1);

        const target = { ...scope, key: "12", subjectId: "2", reacted: true } as const;
        const failed = yield* Effect.flip(driver.setReaction({ ...target, content: "rocket" }));
        expect(failed.detail).toContain("supported Azure DevOps comment reaction");
        expect(calls.some(({ args }) => args.includes("commentsReactions"))).toBe(false);
        yield* driver.setReaction({ ...target, content: "heart" });
        expect(calls.at(-1)?.args).toEqual(
          expect.arrayContaining([
            "commentsReactions",
            "workItemId=12",
            "commentId=2",
            "reactionType=heart",
            "PUT",
          ]),
        );
        yield* driver.setReaction({ ...target, content: "heart", reacted: false });
        expect(calls.at(-1)?.args).toContain("DELETE");
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
  });
});
