// Adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import {
  isCustomClaudeEndpoint,
  makeClaudeCodeModelRoutes,
  makeClaudeRouteSettingsReader,
} from "./ClaudeCodeModelRoutes.ts";
import { resolveClaudeCatalogApiModelId } from "./ClaudeModelCatalog.ts";
import { SYNTHETIC_CLAUDE_MODEL_CATALOG as base } from "./ClaudeModelCatalog.testFixtures.ts";

const selection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-synthetic-capable",
};
const report = [{ value: "sonnet", resolvedModel: "us.anthropic.claude-synthetic-capable-v1:0" }];

describe("Claude Code model routes", () => {
  it("recognizes HTTP routers without treating malformed or first-party URLs as a custom login", () => {
    assert.isTrue(isCustomClaudeEndpoint("http://127.0.0.1:4321/api"));
    assert.isTrue(isCustomClaudeEndpoint("https://gateway.invalid/anthropic"));
    for (const value of [
      undefined,
      "",
      "invalid",
      "file:///tmp/test",
      "https://API.ANTHROPIC.COM./v1",
    ]) {
      assert.isFalse(isCustomClaudeEndpoint(value));
    }
  });
  it.effect("waits for the account probe and limits its routes to matching settings", () =>
    Effect.gen(function* () {
      let key = "first";
      const routes = yield* makeClaudeCodeModelRoutes(
        (cwd) => Effect.succeed(cwd === "/different" ? "changed" : key),
        "/probe",
      );
      const early = yield* routes
        .route(base, "/project")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* routes.record(report, "first");
      yield* routes.settle;
      assert.strictEqual(
        resolveClaudeCatalogApiModelId(yield* Fiber.join(early), selection),
        "sonnet[expanded]",
      );
      assert.strictEqual(yield* routes.route(base, "/different"), base);
      key = "second";
      assert.strictEqual(yield* routes.route(base, "/project"), base);
      yield* routes.record(report, "first");
      assert.strictEqual(yield* routes.route(base, "/project"), base);
      yield* routes.record(report, "second");
      assert.notStrictEqual(yield* routes.route(base, "/project"), base);
      yield* routes.record([], "second");
      assert.strictEqual(yield* routes.route(base, "/project"), base);
    }),
  );

  it.effect("releases sends after a missed or timed-out probe and accepts a late report", () =>
    Effect.gen(function* () {
      const routes = yield* makeClaudeCodeModelRoutes(() => Effect.succeed("same"), "/probe");
      const first = yield* routes
        .route(base, "/project")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("46 seconds");
      assert.strictEqual(yield* Fiber.join(first), base);
      assert.strictEqual(yield* routes.route(base, null), base);
      yield* routes.record(report, "same");
      assert.notStrictEqual(yield* routes.route(base, "/project"), base);
      const disabled = yield* makeClaudeCodeModelRoutes(() => Effect.succeed("same"), "/probe");
      yield* disabled.settle;
      assert.strictEqual(yield* disabled.route(base, null), base);
    }),
  );

  it.effect("does not use a different checkout's or cloud provider's quota route", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-route-check-" });
      const environment = { ANTHROPIC_BASE_URL: "https://proxy.invalid/team" };
      let env: Record<string, string> = {};
      const read = makeClaudeRouteSettingsReader({
        fileSystem,
        path,
        homePath: root,
        environment,
        resolve: async () => ({ effective: { env }, sources: [], provenance: {} }),
      });
      assert.isTrue((yield* read(root))?.usesInstanceEndpoint);
      env = { ANTHROPIC_BASE_URL: "https://proxy.invalid/other" };
      const changed = yield* read(root);
      assert.isFalse(changed?.usesInstanceEndpoint);
      assert.notInclude(JSON.stringify(changed), "proxy.invalid");
      env = { CLAUDE_CODE_USE_BEDROCK: "1" };
      assert.isFalse((yield* read(root))?.usesInstanceEndpoint);
      env = {};
      yield* fileSystem.writeFileString(
        path.join(root, "remote-settings.json"),
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.invalid/remote" } }),
      );
      assert.isFalse((yield* read(root))?.usesInstanceEndpoint);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fingerprints the selected account privately and skips ambiguous local overrides", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-routes-" });
      const homePath = path.join(root, "account");
      const repo = path.join(root, "repo");
      const nested = path.join(repo, "nested");
      yield* fileSystem.makeDirectory(homePath);
      yield* fileSystem.makeDirectory(path.join(repo, ".git"), { recursive: true });
      yield* fileSystem.makeDirectory(path.join(repo, ".claude"));
      yield* fileSystem.makeDirectory(nested);
      const read = makeClaudeRouteSettingsReader({
        fileSystem,
        path,
        homePath,
        environment: {},
        resolve: async (options) => {
          assert.deepEqual(options?.settingSources, ["project", "local"]);
          return { effective: { env: { LANG: options?.cwd ?? "" } }, sources: [], provenance: {} };
        },
      });
      const file = path.join(homePath, "settings.json");
      const before = yield* read(repo);
      assert.isDefined(before);
      yield* fileSystem.writeFileString(
        file,
        JSON.stringify({
          env: {
            ANTHROPIC_AUTH_TOKEN: "synthetic-sign-in",
            ANTHROPIC_BASE_URL: "https://gateway.invalid",
          },
        }),
      );
      const changed = yield* read(repo);
      assert.isTrue(changed?.customEndpoint);
      assert.notEqual(changed?.key, before?.key);
      assert.notInclude(changed?.key ?? "", "synthetic-sign-in");
      assert.deepEqual(yield* read(nested), changed);
      yield* fileSystem.writeFileString(
        path.join(repo, ".claude", "settings.local.json"),
        JSON.stringify({ modelOverrides: { sonnet: "other" } }),
      );
      assert.isUndefined(yield* read(nested));
      yield* fileSystem.writeFileString(file, "{");
      assert.isUndefined(yield* read(repo));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
