// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import {
  buildTriageContext,
  buildTriageLaunchPrompt,
  buildTriageSeedPrompt,
  TABS_REPOSITORY_URL,
  type TriageContextInput,
  TRIAGE_PLAYBOOK,
} from "./triagePrompt.ts";

const samplePaths = {
  stateDir: "/home/u/.t3/userdata",
  dbPath: "/home/u/.t3/userdata/state.sqlite",
  settingsPath: "/home/u/.t3/userdata/settings.json",
  logsDir: "/home/u/.t3/userdata/logs",
  serviceLogPath: "/home/u/.t3/userdata/logs/boot-service.log",
  desktopBackendLogGlob: "/home/u/.t3/userdata/logs/server-child*.log*",
  serverTracePath: "/home/u/.t3/userdata/logs/server.trace.ndjson",
  providerEventLogPath: "/home/u/.t3/userdata/logs/provider/events.log",
  terminalLogsDir: "/home/u/.t3/userdata/logs/terminals",
  providerStatusCacheDir: "/home/u/.t3/caches",
  secretsDir: "/home/u/.t3/userdata/secrets",
  sourceCacheDir: "/home/u/.t3/source",
} satisfies TriageContextInput["paths"];

it("stays byte-identical to .github/triage/PLAYBOOK.md", () => {
  // Old releases fetch the repo copy from `main` and follow it when it differs
  // from their bundled playbook. The two must say the same thing at HEAD, or a
  // playbook edit silently changes behavior only for old (or only for new)
  // installs. Edit both files together.
  const canonicalPath = NodePath.join(
    import.meta.dirname,
    "../../../../.github/triage/PLAYBOOK.md",
  );
  assert.equal(TRIAGE_PLAYBOOK, NodeFS.readFileSync(canonicalPath, "utf8"));
});

it("seed prompt names the context file and embeds the playbook", () => {
  const prompt = buildTriageSeedPrompt("/tmp/triage-run/context.md");
  assert.include(prompt, "/tmp/triage-run/context.md");
  assert.include(prompt, TRIAGE_PLAYBOOK);
});

it("launch prompt stays a single argv-safe line naming the prompt file", () => {
  // The launch argument goes through cmd.exe on Windows (.cmd shims), which
  // cannot carry newlines; the playbook itself must stay on disk.
  const launch = buildTriageLaunchPrompt(String.raw`C:\Users\a b\.t3\userdata\triage\x\prompt.md`);
  assert.notInclude(launch, "\n");
  assert.include(launch, String.raw`C:\Users\a b\.t3\userdata\triage\x\prompt.md`);
  assert.isBelow(launch.length, 1_000);
});

it("context file carries every path the playbook depends on", () => {
  const context = buildTriageContext({
    generatedAt: "2026-08-13T00:00:00.000Z",
    version: "0.0.33",
    releaseTag: "v0.0.33",
    os: "linux x64 (7.0.0)",
    nodeVersion: "v24.0.0",
    launchedAs: "npx t3 triage",
    server: "running (pid 42, http://127.0.0.1:4501)",
    paths: samplePaths,
  });
  assert.include(context, "/home/u/.t3/userdata/state.sqlite");
  assert.include(context, "/home/u/.t3/userdata/logs/server.trace.ndjson");
  assert.include(context, "/home/u/.t3/userdata/logs/boot-service.log");
  assert.include(context, "/home/u/.t3/userdata/logs/server-child*.log*");
  assert.include(context, "/home/u/.t3/userdata/logs/provider/events.log");
  assert.include(context, "/home/u/.t3/userdata/secrets");
  assert.include(context, "/home/u/.t3/source");
  assert.include(context, "npx t3 triage");
  assert.include(context, "v0.0.33");
  assert.include(context, TABS_REPOSITORY_URL);
});

it("renders in-progress, exact, fallback, and failed source clone sections for desktop context", () => {
  const cloning = buildTriageContext({
    generatedAt: "2026-09-24T00:00:00.000Z",
    version: "2.10.0",
    releaseTag: "v2.10.0",
    os: "darwin arm64 (25.0.0)",
    nodeVersion: "v24.0.0",
    launchedAs: "Tabs desktop",
    server: "running (pid 42)",
    traceSummaryPath: "/home/u/.t3/userdata/triage/run/trace-summary.json",
    sourceClone: {
      kind: "cloning",
      directory: "/home/u/.t3/source/abc123",
      ref: "v2.10.0",
      commit: "abc123",
      serverVersion: "2.10.0",
      resolution: "release-tag",
      phase: "fetching",
    },
    paths: samplePaths,
  });
  assert.include(cloning, "## Source");
  assert.include(cloning, "/home/u/.t3/source/abc123  (v2.10.0, commit abc123)");
  assert.include(cloning, "current phase: fetching");
  assert.include(cloning, "Wait for it instead of");
  assert.notInclude(cloning, samplePaths.secretsDir);

  const mainFallback = buildTriageContext({
    generatedAt: "2026-09-24T00:00:00.000Z",
    version: "2.10.0-nightly.20260924.1",
    releaseTag: "v2.10.0-nightly.20260924.1",
    os: "darwin arm64 (25.0.0)",
    nodeVersion: "v24.0.0",
    launchedAs: "Tabs desktop",
    server: "running (pid 42)",
    traceSummaryPath: "/home/u/.t3/userdata/triage/run/trace-summary.json",
    sourceClone: {
      kind: "cloned",
      directory: "/home/u/.t3/source/def456",
      ref: "main",
      commit: "def456",
      serverVersion: "2.10.0-nightly.20260924.1",
      resolution: "main-fallback",
      shortCommit: "0123456789ab",
    },
    paths: samplePaths,
  });
  assert.include(mainFallback, "has no published release tag or full revision metadata");
  assert.include(mainFallback, "build commit prefix 0123456789ab");

  const failed = buildTriageContext({
    generatedAt: "2026-09-24T00:00:00.000Z",
    version: "2.10.0",
    releaseTag: "v2.10.0",
    os: "darwin arm64 (25.0.0)",
    nodeVersion: "v24.0.0",
    launchedAs: "Tabs desktop",
    server: "running (pid 42)",
    traceSummaryPath: "/home/u/.t3/userdata/triage/run/trace-summary.json",
    sourceClone: {
      kind: "failed",
      serverVersion: "2.10.0",
      reason: "Timed out resolving source ref after 5000ms.",
      repositoryUrl: TABS_REPOSITORY_URL,
      expectedTag: "v2.10.0",
    },
    paths: samplePaths,
  });
  assert.include(failed, "Timed out resolving source ref after 5000ms.");
  assert.include(failed, `Clone it from ${TABS_REPOSITORY_URL} (expected tag v2.10.0)`);
});
