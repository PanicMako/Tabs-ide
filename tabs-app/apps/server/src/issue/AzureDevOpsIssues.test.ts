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
    const calls: Array<{ args: readonly string[]; body: unknown }> = [];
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
            calls.push({ args, body });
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
            } else if (resource === "comments" && !args.includes("POST")) {
              json = {
                comments: [
                  {
                    id: 2,
                    text: "Latest",
                    createdBy: { displayName: "Owner" },
                    createdDate: updatedAt,
                  },
                  { id: 1, text: "Deleted", createdDate: createdAt, isDeleted: true },
                ],
                continuationToken: args.includes("continuationToken=older") ? null : "older",
              };
            } else if (args.includes("show")) {
              const key = Number(args[args.indexOf("--id") + 1]);
              json = item(key, key === 7 ? "Other project" : "Platform Tools");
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
          comments: [{ id: "2", author: "Owner" }],
          nextCommentCursor: "older",
        });
        expect((yield* driver.comments("12", "older")).nextCursor).toBeNull();

        for (const operation of [
          driver.verify("7"),
          driver.comment("7", "out of scope"),
          driver.setState("7", "Verified"),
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
});
