import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@tabs/contracts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import { Console, Effect, FileSystem, Path, PlatformError, Result } from "effect";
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

function runWithFileSystem(args: readonly string[], fs: FileSystem.FileSystem) {
  return Effect.gen(function* () {
    const console = yield* TestConsole.make;
    const result = yield* Command.runWith(policyCommand, { version: "0.0.0" })(args).pipe(
      Effect.provideService(Console.Console, console),
      Effect.result,
    );
    return { result, output: (yield* console.logLines).join("\n") };
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provide(NodeServices.layer),
    Effect.provideService(HostProcessPlatform, "linux"),
  );
}

function run(args: readonly string[], files: Readonly<Record<string, string>> = {}) {
  return runWithFileSystem(
    args,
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

it.effect("writes machine policy templates and embeds a validated draft in the macOS profile", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-policy-templates-" });
    const output = path.join(root, "templates");
    const draft = path.join(root, "policy.json");
    const macos = path.join(output, "macos", "tabs.mobileconfig");
    const admx = path.join(output, "windows", "tabs.admx");
    const adml = path.join(output, "windows", "en-US", "tabs.adml");
    yield* fs.writeFileString(
      draft,
      JSON.stringify({
        ...document,
        organization: "Example & <Partners>",
        supportUrl: "https://example.com/help?a=1&b=2",
        limits: {
          maxRuntimeMode: "approval-required",
          providers: { instances: { codex: { locked: true, binaryPath: "/managed/mock-codex" } } },
        },
      }),
    );

    const generated = yield* runWithFileSystem(["templates", output, "--policy", draft], fs);
    assert.isTrue(Result.isSuccess(generated.result));
    assert.deepEqual(generated.output.split("\n"), [admx, adml, macos]);
    const profile = yield* fs.readFileString(macos);
    assert.include(profile, "<key>com.tabs.app</key>");
    assert.include(profile, "<key>mcx_preference_settings</key>");
    assert.include(profile, "<string>Example &amp; &lt;Partners&gt;</string>");
    assert.match(profile, /<key>maxRuntimeMode<\/key>\s*<string>approval-required<\/string>/);
    const definition = yield* fs.readFileString(admx);
    assert.include(definition, 'class="Machine"');
    assert.include(definition, String.raw`key="SOFTWARE\Policies\Tabs"`);
    assert.deepEqual(
      [...definition.matchAll(/valueName="([^"]+)"/g)].map((match) => match[1]),
      [
        "Organization",
        "SupportUrl",
        "Settings",
        "MaxRuntimeMode",
        "AllowedDrivers",
        ...Object.keys(DEFAULT_SERVER_SETTINGS.providers),
        "acpRegistry",
        "ProviderInstances",
        "Policy",
      ],
    );
    assert.include(
      definition,
      String.raw`key="SOFTWARE\Policies\Tabs\AllowedDrivers" valueName="codex"`,
    );
    assert.include(definition, '<disabledValue><decimal value="0" /></disabledValue>');
    assert.match(profile, /<key>binaryPath<\/key>\s*<string>\/managed\/mock-codex<\/string>/);
    const resources = yield* fs.readFileString(adml);
    assert.include(resources, 'refId="AllowedDrivers_codex" defaultChecked="true"');
    assert.include(resources, 'refId="ProviderInstances"');
    for (const [, id] of definition.matchAll(/\$\(string\.([^)]+)\)/g)) {
      assert.include(resources, `<string id="${id}">`);
    }

    const repeated = yield* runWithFileSystem(["templates", output], fs);
    assert.isTrue(Result.isFailure(repeated.result));
    assert.equal(yield* fs.readFileString(macos), profile);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("validates before writing and rolls back on a later template collision", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-policy-templates-" });
    const output = path.join(root, "templates");
    const draft = path.join(root, "policy.json");
    const runTemplates = (...args: string[]) =>
      runWithFileSystem(["templates", output, ...args], fs);

    assert.isTrue(Result.isFailure((yield* runTemplates("--policy", draft)).result));
    yield* fs.writeFileString(
      draft,
      JSON.stringify({
        ...document,
        settings: {
          defaultRuntimeMode: { value: "full-access", locked: true },
        },
        limits: { maxRuntimeMode: "approval-required" },
      }),
    );
    assert.isTrue(Result.isFailure((yield* runTemplates("--policy", draft)).result));
    yield* fs.writeFileString(
      draft,
      JSON.stringify({ ...document, organization: "Example\u0000Corp" }),
    );
    assert.isTrue(Result.isFailure((yield* runTemplates("--policy", draft)).result));
    yield* fs.writeFileString(
      draft,
      JSON.stringify({
        ...document,
        settings: { defaultModelSelection: { value: null, locked: true } },
      }),
    );
    assert.isTrue(Result.isSuccess((yield* runWithFileSystem(["check", draft], fs)).result));
    assert.isTrue(Result.isFailure((yield* runTemplates("--policy", draft)).result));
    assert.isFalse(yield* fs.exists(output));

    const macos = path.join(output, "macos", "tabs.mobileconfig");
    yield* fs.makeDirectory(path.dirname(macos), { recursive: true });
    yield* fs.writeFileString(macos, "existing profile");
    const collision = yield* runTemplates();
    assert.isTrue(Result.isFailure(collision.result));
    assert.equal(collision.output, "");
    assert.equal(yield* fs.readFileString(macos), "existing profile");
    assert.isFalse(yield* fs.exists(path.join(output, "windows", "tabs.admx")));
    assert.isFalse(yield* fs.exists(path.join(output, "windows", "en-US", "tabs.adml")));

    yield* fs.remove(macos);
    assert.isTrue(Result.isSuccess((yield* runTemplates()).result));
    assert.include(yield* fs.readFileString(macos), "Example Corp");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
