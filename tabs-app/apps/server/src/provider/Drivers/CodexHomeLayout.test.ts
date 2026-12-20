// Shadow home regressions adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as PlatformError from "effect/PlatformError";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { CodexSettings } from "@tabs/contracts";
import {
  CodexShadowHomeError,
  materializeCodexShadowHome,
  withCodexSqliteHome,
  resolveCodexHomeLayout,
} from "./CodexHomeLayout";
const decodeCodexSettingsValue = Schema.decodeSync(CodexSettings);

const decodeCodexSettings = (input: {
  readonly enabled?: boolean;
  readonly homePath?: string;
  readonly shadowHomePath?: string;
  readonly customModels?: readonly string[];
  readonly binaryPath?: string;
}): CodexSettings => decodeCodexSettingsValue(input);

const makeTempDir = Effect.fn("CodexHomeLayout.test.makeTempDir")(function* (prefix: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix });
});

const writeTextFile = Effect.fn("CodexHomeLayout.test.writeTextFile")(function* (
  filePath: string,
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fileSystem.writeFileString(filePath, contents);
});

// Windows without Developer Mode: every symlink fails with EPERM, as Effect reports it there.
const onWindowsWithoutSymlinks = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const refusingFileSystem = FileSystem.FileSystem.of({
      ...fileSystem,
      symlink: (_target, link) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "Unknown",
            module: "FileSystem",
            method: "symlink",
            pathOrDescriptor: link,
            cause: Object.assign(new Error("EPERM: operation not permitted, symlink"), {
              code: "EPERM",
            }),
          }),
        ),
    });
    return yield* effect.pipe(
      Effect.provideService(FileSystem.FileSystem, refusingFileSystem),
      Effect.provideService(HostProcessPlatform, "win32"),
    );
  });

it.layer(NodeServices.layer)("CodexHomeLayout", (it) => {
  describe("resolveCodexHomeLayout", () => {
    it.effect("uses direct CODEX_HOME when no shadow home is configured", () =>
      Effect.gen(function* () {
        const homePath = yield* makeTempDir("t3code-codex-home-");

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath,
          }),
        );

        expect(layout).toMatchObject({
          mode: "direct",
          sharedHomePath: homePath,
          effectiveHomePath: homePath,
          continuationKey: `codex:home:${homePath}`,
        });
      }),
    );

    it.effect("uses the shared home for continuation and the shadow home for runtime", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sharedHome = yield* makeTempDir("t3code-codex-shared-");
        const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
        const shadowHome = path.join(shadowRoot, "shadow");

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          }),
        );

        expect(layout).toMatchObject({
          mode: "authOverlay",
          sharedHomePath: sharedHome,
          effectiveHomePath: shadowHome,
          continuationKey: `codex:home:${sharedHome}`,
        });
      }),
    );
  });

  describe("materializeCodexShadowHome", () => {
    it.effect(
      "opens SQLite once and removes links to private files without deleting originals",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const shared = yield* makeTempDir("tabs-codex-");
          const shadow = yield* makeTempDir("tabs-account-");
          const layout = yield* resolveCodexHomeLayout(
            decodeCodexSettings({ shadowHomePath: shadow }),
            { CODEX_HOME: shared },
          );
          const entries = [
            "state_5.sqlite",
            "state_5.sqlite-wal",
            "goals.sqlite-shm",
            "goals.sqlite-journal",
            "models_cache.json",
            "models_cache.tabs.dev.json",
            "auth.lock",
          ];
          for (const name of entries) {
            yield* writeTextFile(path.join(shared, name), "preserve");
            yield* fs.symlink(path.join(shared, name), path.join(shadow, name));
          }
          yield* fs.symlink(
            path.join(shared, "removed.sqlite"),
            path.join(shadow, "removed.sqlite"),
          );
          for (const name of [
            "auth.json",
            "models_cache.tab.json",
            ".DS_Store",
            "account.sqlite",
          ]) {
            yield* writeTextFile(path.join(shared, name), "shared");
            yield* writeTextFile(path.join(shadow, name), "private");
          }
          yield* writeTextFile(path.join(shared, ".sqlite-maintenance.lock"), "");
          yield* writeTextFile(path.join(shadow, ".sqlite-maintenance.lock"), "");
          yield* materializeCodexShadowHome(layout);
          yield* materializeCodexShadowHome(layout);
          expect(yield* fs.readLink(path.join(shadow, ".sqlite-maintenance.lock"))).toBe(
            path.join(shared, ".sqlite-maintenance.lock"),
          );
          expect(yield* fs.readDirectory(shadow)).not.toContain("removed.sqlite");
          for (const name of entries) {
            expect(yield* fs.exists(path.join(shadow, name))).toBe(false);
            expect(yield* fs.readFileString(path.join(shared, name))).toBe("preserve");
          }
          for (const name of ["auth.json", "models_cache.tab.json", ".DS_Store", "account.sqlite"])
            expect(yield* fs.readFileString(path.join(shadow, name))).toBe("private");
          expect(withCodexSqliteHome(layout, {}).CODEX_SQLITE_HOME).toBe(shared);
          const custom = { CODEX_SQLITE_HOME: "/explicit" };
          expect(withCodexSqliteHome(layout, custom)).toBe(custom);
          const direct = yield* resolveCodexHomeLayout(decodeCodexSettings({ homePath: shared }));
          expect(withCodexSqliteHome(direct, {}).CODEX_SQLITE_HOME).toBeUndefined();
        }),
    );

    it.effect("shares lock directories after the last local writer releases its lock", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const shared = yield* makeTempDir("tabs-codex-");
        const shadow = yield* makeTempDir("tabs-account-");
        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({ homePath: shared, shadowHomePath: shadow }),
        );
        const writers = path.join(shadow, "thread-writer-locks");
        yield* writeTextFile(path.join(writers, ".coordination.lock"), "");
        yield* writeTextFile(path.join(writers, "active.lock"), "busy");
        yield* fs.makeDirectory(path.join(shadow, "mcp-oauth-locks"));
        yield* materializeCodexShadowHome(layout);
        expect(yield* fs.readFileString(path.join(writers, "active.lock"))).toBe("busy");
        expect(yield* fs.readLink(path.join(shadow, "mcp-oauth-locks"))).toBe(
          path.join(shared, "mcp-oauth-locks"),
        );
        yield* fs.remove(path.join(writers, "active.lock"));
        yield* materializeCodexShadowHome(layout);
        expect(yield* fs.readLink(writers)).toBe(path.join(shared, "thread-writer-locks"));
      }),
    );

    it.effect("refuses aliases and linked credentials before changing the shared home", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const shared = yield* makeTempDir("tabs-codex-");
        const parent = yield* makeTempDir("tabs-account-");
        const shadow = path.join(parent, "alias");
        yield* writeTextFile(path.join(shared, "auth.json"), "original");
        yield* fs.symlink(shared, shadow);
        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({ homePath: shared, shadowHomePath: shadow }),
        );
        expect((yield* materializeCodexShadowHome(layout).pipe(Effect.flip)).operation).toBe(
          "realPath",
        );
        yield* fs.remove(shadow);
        yield* fs.makeDirectory(shadow);
        for (const link of [fs.link, fs.symlink]) {
          yield* link(path.join(shared, "auth.json"), path.join(shadow, "auth.json"));
          expect((yield* materializeCodexShadowHome(layout).pipe(Effect.flip)).entryName).toBe(
            "auth.json",
          );
          yield* fs.remove(path.join(shadow, "auth.json"));
        }
        expect(yield* fs.readFileString(path.join(shared, "auth.json"))).toBe("original");
      }),
    );
    it.effect("materializes a shadow home with shared state links and private auth", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedHome = yield* makeTempDir("t3code-codex-shared-");
        const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
        const shadowHome = path.join(shadowRoot, "shadow");

        yield* fileSystem.makeDirectory(path.join(sharedHome, "sessions"));
        yield* writeTextFile(path.join(sharedHome, "config.toml"), 'model = "gpt-5-codex"\n');
        yield* writeTextFile(path.join(sharedHome, "models_cache.json"), '{"models":["shared"]}\n');
        yield* writeTextFile(path.join(sharedHome, "auth.json"), '{"shared":true}\n');
        yield* fileSystem.makeDirectory(shadowHome, { recursive: true });
        yield* writeTextFile(path.join(shadowHome, "auth.json"), '{"shadow":true}\n');
        yield* fileSystem.symlink(
          path.join(sharedHome, "models_cache.json"),
          path.join(shadowHome, "models_cache.json"),
        );

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          }),
        );

        yield* materializeCodexShadowHome(layout);

        const sessionsTarget = yield* fileSystem.readLink(path.join(shadowHome, "sessions"));
        const configTarget = yield* fileSystem.readLink(path.join(shadowHome, "config.toml"));
        const modelsCacheExists = yield* fileSystem.exists(
          path.join(shadowHome, "models_cache.json"),
        );
        const authLinkResult = yield* fileSystem
          .readLink(path.join(shadowHome, "auth.json"))
          .pipe(Effect.result);
        const authContents = yield* fileSystem.readFileString(path.join(shadowHome, "auth.json"));

        expect(sessionsTarget).toBe(path.join(sharedHome, "sessions"));
        expect(configTarget).toBe(path.join(sharedHome, "config.toml"));
        expect(modelsCacheExists).toBe(false);
        expect(authLinkResult._tag).toBe("Failure");
        expect(authContents).toContain("shadow");
      }),
    );

    it.effect("accepts Codex-created shadow-local runtime directories", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedHome = yield* makeTempDir("t3code-codex-shared-");
        const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
        const shadowHome = path.join(shadowRoot, "shadow");

        yield* fileSystem.makeDirectory(path.join(sharedHome, "log"));
        yield* fileSystem.makeDirectory(path.join(sharedHome, "memories"));
        yield* fileSystem.makeDirectory(path.join(sharedHome, "tmp"));
        yield* writeTextFile(path.join(sharedHome, "config.toml"), 'model = "gpt-5-codex"\n');
        yield* writeTextFile(path.join(shadowHome, "auth.json"), '{"shadow":true}\n');
        yield* fileSystem.makeDirectory(path.join(shadowHome, "log"), { recursive: true });
        yield* fileSystem.makeDirectory(path.join(shadowHome, "memories"), { recursive: true });
        yield* fileSystem.makeDirectory(path.join(shadowHome, "tmp"), { recursive: true });

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          }),
        );

        yield* materializeCodexShadowHome(layout);

        const configTarget = yield* fileSystem.readLink(path.join(shadowHome, "config.toml"));
        const logLinkResult = yield* fileSystem
          .readLink(path.join(shadowHome, "log"))
          .pipe(Effect.result);
        const memoriesLinkResult = yield* fileSystem
          .readLink(path.join(shadowHome, "memories"))
          .pipe(Effect.result);
        const tmpLinkResult = yield* fileSystem
          .readLink(path.join(shadowHome, "tmp"))
          .pipe(Effect.result);

        expect(configTarget).toBe(path.join(sharedHome, "config.toml"));
        expect(logLinkResult._tag).toBe("Failure");
        expect(memoriesLinkResult._tag).toBe("Failure");
        expect(tmpLinkResult._tag).toBe("Failure");
      }),
    );

    it.effect("reports the failed account path and operation without including file contents", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* makeTempDir("tabs-codex-error-");
        const shadowHomePath = path.join(temp, "file");
        yield* fs.writeFileString(shadowHomePath, "private-marker");
        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({ homePath: path.join(temp, "home"), shadowHomePath }),
        );
        const error = yield* materializeCodexShadowHome(layout).pipe(Effect.flip);
        expect(error.path).toBe(shadowHomePath);
        expect(error.operation).toBeTruthy();
        expect(error.message).not.toContain("private-marker");
      }),
    );

    it.effect("rejects shadow homes that point at the shared home", () =>
      Effect.gen(function* () {
        const sharedHome = yield* makeTempDir("t3code-codex-shared-");
        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: sharedHome,
          }),
        );

        const error = yield* materializeCodexShadowHome(layout).pipe(Effect.flip);

        expect(error).toBeInstanceOf(CodexShadowHomeError);
      }),
    );

    it.effect("rejects shared entries that already exist in the shadow home as real files", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sharedHome = yield* makeTempDir("t3code-codex-shared-");
        const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
        const shadowHome = path.join(shadowRoot, "shadow");
        yield* writeTextFile(path.join(sharedHome, "config.toml"), 'model = "gpt-5-codex"\n');
        yield* writeTextFile(path.join(shadowHome, "config.toml"), 'model = "local"\n');

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          }),
        );

        const error = yield* materializeCodexShadowHome(layout).pipe(Effect.flip);

        expect(error.detail).toContain("already exists and is not a symlink");
      }),
    );
    it.effect("links shared directories as junctions when Windows refuses symlinks", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedHome = yield* makeTempDir("tabs-codex-shared-");
        const shadowRoot = yield* makeTempDir("tabs-codex-shadow-root-");
        const shadowHome = path.join(shadowRoot, "shadow");
        yield* fileSystem.makeDirectory(path.join(sharedHome, "sessions"));

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          }),
        );

        yield* onWindowsWithoutSymlinks(materializeCodexShadowHome(layout));
        // A second pass finds the junctions already in place.
        yield* onWindowsWithoutSymlinks(materializeCodexShadowHome(layout));
        yield* writeTextFile(path.join(shadowHome, "sessions", "rollout.jsonl"), "{}\n");

        expect(yield* fileSystem.readLink(path.join(shadowHome, "sessions"))).toBe(
          path.join(sharedHome, "sessions"),
        );
        expect(yield* fileSystem.exists(path.join(sharedHome, "sessions", "rollout.jsonl"))).toBe(
          true,
        );
      }),
    );

    it.effect("keeps shared files local when Windows refuses symlinks", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedHome = yield* makeTempDir("tabs-codex-shared-");
        const shadowRoot = yield* makeTempDir("tabs-codex-shadow-root-");
        const shadowHome = path.join(shadowRoot, "shadow");
        yield* writeTextFile(path.join(sharedHome, "config.toml"), 'model = "gpt-5-codex"\n');
        yield* writeTextFile(path.join(sharedHome, "installation_id"), "shared\n");
        // Codex created its own copy after an earlier pass could not link the shared one.
        yield* writeTextFile(path.join(shadowHome, "installation_id"), "shadow\n");

        const layout = yield* resolveCodexHomeLayout(
          decodeCodexSettings({
            homePath: sharedHome,
            shadowHomePath: shadowHome,
          }),
        );

        yield* onWindowsWithoutSymlinks(materializeCodexShadowHome(layout));

        expect(yield* fileSystem.exists(path.join(shadowHome, "config.toml"))).toBe(false);
        expect(yield* fileSystem.readFileString(path.join(shadowHome, "installation_id"))).toBe(
          "shadow\n",
        );
      }),
    );
  });
});
