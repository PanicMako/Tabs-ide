import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeClaudeModeLimitsReader } from "./ClaudeModeAvailability.ts";

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homePath = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-modes-" });
  const cwd = path.join(homePath, "project");
  yield* fileSystem.makeDirectory(cwd);
  const source = {
    fileSystem,
    path,
    homePath,
    settings: { homePath: "", launchArgs: "" },
    environment: { CLAUDE_CONFIG_DIR: homePath },
    resolve: async () => ({ effective: {}, provenance: {}, sources: [] }),
  };
  return {
    source,
    cwd,
    read: makeClaudeModeLimitsReader(source),
    write: (name: string, value: string) =>
      fileSystem.writeFileString(path.join(homePath, name), value),
  };
});

describe("Claude permission settings", () => {
  it.effect(
    "does not read the host user's settings for a custom account, and reports the broadest reason for each mode",
    () =>
      Effect.gen(function* () {
        const { source, cwd, write } = yield* setup;
        yield* write(
          "remote-settings.json",
          '{"permissions":{"disableBypassPermissionsMode":"disable","disableAutoMode":false},"managedSourcesBehavior":"merge"}',
        );
        yield* write("settings.json", '{ // local preference\n"disableAutoMode":"disable",}');
        const read = makeClaudeModeLimitsReader({
          ...source,
          resolve: async (args) => {
            assert.deepEqual(args?.settingSources, ["project", "local"]);
            assert.equal(args?.cwd, cwd);
            assert.deepEqual(args?.serverManagedSettings, {
              permissions: { disableBypassPermissionsMode: "disable" },
              managedSourcesBehavior: "merge",
            });
            return {
              effective: { disableAutoMode: "disable" },
              provenance: {},
              sources: [{ source: "project", settings: { disableAutoMode: "disable" } }],
            };
          },
        });
        assert.deepEqual(yield* read(cwd), [
          { mode: "auto", reason: "user-settings" },
          { mode: "full-access", reason: "managed-settings" },
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "honors project, local, managed and unknown provenance only for effective settings",
    () =>
      Effect.gen(function* () {
        const { source, cwd } = yield* setup;
        for (const [tier, reason] of [
          ["local", "project-settings"],
          ["project", "project-settings"],
          ["managed", "managed-settings"],
          ["user", "user-settings"],
          ["flag", "settings"],
        ] as const) {
          const read = makeClaudeModeLimitsReader({
            ...source,
            environment: {},
            resolve: async (args) => {
              assert.deepEqual(args?.settingSources, ["user", "project", "local"]);
              return {
                effective: { disableAutoMode: "disable" },
                provenance: {},
                sources: [
                  {
                    source: tier,
                    settings: {
                      disableAutoMode: "disable",
                      permissions: { disableBypassPermissionsMode: "disable" },
                    },
                  },
                ],
              };
            },
          });
          assert.deepEqual(yield* read(cwd), [{ mode: "auto", reason }]);
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rechecks malformed settings without exposing contents or persisting a failure", () =>
    Effect.gen(function* () {
      const { cwd, write, read } = yield* setup;
      assert.deepEqual(yield* read(cwd), []);
      for (const text of [
        '{"secret":"private"',
        '{"permissions":{"disableBypassPermissionsMode":true}}',
      ]) {
        yield* write("settings.json", text);
        assert.deepEqual(yield* read(cwd), [
          { mode: "auto", reason: "settings" },
          { mode: "full-access", reason: "settings" },
        ]);
      }
      yield* write(
        "settings.json",
        '{"disableAutoMode":false,"permissions":{"disableAutoMode":false,"disableBypassPermissionsMode":false}}',
      );
      assert.deepEqual(yield* read(cwd), []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads inline settings and a relative file against only the selected folder", () =>
    Effect.gen(function* () {
      const { source, cwd, write } = yield* setup;
      const text = '{"permissions":{"disableAutoMode":"disable"}}';
      yield* write("project/policy file.json", text);
      for (const launchArgs of ["--settings '" + text + "'", '--settings="policy file.json"']) {
        const read = makeClaudeModeLimitsReader({
          ...source,
          settings: { ...source.settings, launchArgs },
        });
        assert.deepEqual(yield* read(cwd), [{ mode: "auto", reason: "user-settings" }]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
