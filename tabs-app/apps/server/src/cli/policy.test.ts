import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import { Effect, FileSystem, Layer, PlatformError, Result } from "effect";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/unstable/cli";

import { fromDocument, managedPolicyPath } from "../policy/ManagedPolicy.ts";
import { policyCommand } from "./policy.ts";

const document = {
  schemaVersion: 1,
  organization: "Example Corp",
  settings: { enableAgentBrowserAccess: { value: false, locked: true } },
};
const policyPath = managedPolicyPath("linux")!;

function run(args: readonly string[], files: Readonly<Record<string, string>> = {}) {
  return Effect.gen(function* () {
    const result = yield* Command.runWith(policyCommand, { version: "0.0.0" })(args).pipe(
      Effect.result,
    );
    return { result, output: (yield* TestConsole.logLines).join("\n") };
  }).pipe(
    Effect.provideService(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        readFileString: (path) => {
          const contents = files[path] ?? files[path.split(/[/\\]/).at(-1) ?? ""];
          return contents === undefined
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: path,
                }),
              )
            : Effect.succeed(contents);
        },
      }),
    ),
    Effect.provide(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
    Effect.provideService(HostProcessPlatform, "linux"),
  );
}

it.effect("checks policy JSON with the startup validator and lists manageable defaults", () =>
  Effect.gen(function* () {
    const checked = yield* run(["check", "policy.json"], {
      "policy.json": JSON.stringify({
        ...document,
        limits: { maxRuntimeMode: "approval-required" },
      }),
    });
    assert.isTrue(Result.isSuccess(checked.result));
    assert.include(checked.output, "enableAgentBrowserAccess = false (locked)");
    assert.include(checked.output, 'limits.maxRuntimeMode = "approval-required"');
    assert.include(checked.output, "Fingerprint ");
    const invalid = yield* run(["check", "policy.json"], { "policy.json": "{}" });
    const missing = yield* run(["check", "policy.json"]);
    assert.isTrue(Result.isFailure(invalid.result));
    assert.isTrue(Result.isFailure(missing.result));

    const settings = yield* run(["settings"]);
    assert.isTrue(Result.isSuccess(settings.result));
    assert.include(settings.output, "defaultRuntimeMode = ");
    assert.include(settings.output, "storageCleanup.logsAfterDays = ");
  }),
);

it.effect("compares the installed policy to the running server's fingerprint", () =>
  Effect.gen(function* () {
    const installed = yield* fromDocument(policyPath, document);
    const state = {
      version: 1,
      pid: process.pid,
      port: 3000,
      origin: "http://127.0.0.1:3000",
      startedAt: "2026-11-27T12:00:00.000Z",
    };
    const show = (managedPolicyFingerprint?: string | null) =>
      run(["show", "--base-dir", "/tabs-data"], {
        [policyPath]: JSON.stringify(document),
        "server-runtime.json": JSON.stringify({ ...state, managedPolicyFingerprint }),
      });
    const current = yield* show(installed.installed.fingerprint);
    assert.isTrue(Result.isSuccess(current.result));
    assert.include(current.output, "loaded this policy");
    assert.include((yield* show(null)).output, "Restart it to apply the installed policy");
    assert.include((yield* show()).output, "does not report a policy fingerprint");
  }),
);
