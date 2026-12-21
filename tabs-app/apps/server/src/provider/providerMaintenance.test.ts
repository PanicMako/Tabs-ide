// @effect-diagnostics nodeBuiltinImport:off
import { afterEach, expect, it } from "@effect/vitest";
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import os from "node:os";
import path from "node:path";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@tabs/contracts";
import { randomUUID as nodeRandomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { enrichGrokSnapshot } from "./GrokProvider.ts";
import { enrichPiSnapshot } from "./PiProvider.ts";
import { buildServerProvider } from "./providerSnapshot.ts";
import {
  clearLatestProviderVersionCacheForTests,
  createProviderVersionAdvisory,
  makePackageManagedProviderMaintenanceResolver,
  makeProviderMaintenanceCapabilities,
  makeStaticProviderMaintenanceResolver,
  normalizeCommandPath,
  ProviderVersionCache,
  resolveLatestProviderVersion,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "./providerMaintenance";

// Returns distinct versions for the Homebrew formulae API vs the npm registry so
// a test can prove which source `resolveLatestProviderVersion` consulted.
const brewVsNpmHttpClient = () =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          request.url.includes("/api/cask/") || request.url.includes("/api/formula/")
            ? Response.json(
                { version: "2.1.153" },
                { headers: { "content-type": "application/json" } },
              )
            : Response.json(
                { version: "2.1.177" },
                { headers: { "content-type": "application/json" } },
              ),
        ),
      ),
    ),
  );

const driver = (value: string) => value as ProviderDriverKind;
const makeTempDir = (name: string) =>
  Effect.sync(() => path.join(os.tmpdir(), `${name}-${nodeRandomUUID()}`));
const isNativeTestCommandPath =
  (expectedPathSegment: string) =>
  (commandPath: string): boolean =>
    normalizeCommandPath(commandPath).includes(expectedPathSegment);
const packageToolUpdate = makePackageManagedProviderMaintenanceResolver({
  provider: driver("packageTool"),
  npmPackageName: "@example/package-tool",
  homebrewFormula: "package-tool",
  nativeUpdate: null,
});
const nativePackageToolUpdate = makePackageManagedProviderMaintenanceResolver({
  provider: driver("nativePackageTool"),
  npmPackageName: "@example/native-package-tool",
  homebrewFormula: "native-package-tool",
  nativeUpdate: {
    executable: "native-package-tool",
    args: ["update"],
    lockKey: "native-package-tool-native",
    isCommandPath: isNativeTestCommandPath("/.local/bin/native-package-tool"),
  },
});
const scopedPackageToolUpdate = makePackageManagedProviderMaintenanceResolver({
  provider: driver("scopedPackageTool"),
  npmPackageName: "@example/scoped-package-tool",
  homebrewFormula: "example/tap/scoped-package-tool",
  nativeUpdate: {
    executable: "scoped-package-tool",
    args: ["upgrade"],
    lockKey: "scoped-package-tool-native",
    isCommandPath: isNativeTestCommandPath("/.scoped-package-tool/bin/scoped-package-tool"),
  },
});
const staticToolUpdate = makeStaticProviderMaintenanceResolver(
  makeProviderMaintenanceCapabilities({
    provider: driver("staticTool"),
    packageName: null,
    updateExecutable: "static-tool",
    updateArgs: ["update"],
    updateLockKey: "static-tool",
  }),
);

afterEach(() => {
  clearLatestProviderVersionCacheForTests();
});

it.layer(NodeServices.layer)("providerMaintenance", (it) => {
  it.effect.each([
    { name: "pi", enrich: enrichPiSnapshot, source: "npm" },
    { name: "grok", enrich: enrichGrokSnapshot, source: "brew" },
  ])("honors the update preference before looking up $name releases", ({ name, enrich, source }) =>
    Effect.gen(function* () {
      const provider = ProviderDriverKind.make(name);
      const snapshot: ServerProvider = {
        ...buildServerProvider({
          enabled: true,
          checkedAt: "2026-01-01T00:00:00.000Z",
          presentation: { displayName: name },
          models: [],
          probe: {
            installed: true,
            version: "1.0.0",
            status: "ready",
            auth: { status: "unknown" },
          },
        }),
        driver: provider,
        instanceId: ProviderInstanceId.make(name),
      };
      const maintenanceCapabilities = makeProviderMaintenanceCapabilities({
        provider,
        packageName: `@example/${name}`,
        updateExecutable: source,
        updateArgs:
          source === "brew" ? ["upgrade", name] : ["install", "-g", `@example/${name}@latest`],
        updateLockKey: source,
      });
      const requests: string[] = [];
      const publications: ServerProvider[] = [];
      const httpClient = HttpClient.make((request) => {
        requests.push(request.url);
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, Response.json({ version: "1.1.0" })),
        );
      });
      const publish = (enableProviderUpdateChecks?: boolean) =>
        enrich({
          snapshot: publications.at(-1) ?? snapshot,
          maintenanceCapabilities,
          ...(enableProviderUpdateChecks === undefined ? {} : { enableProviderUpdateChecks }),
          httpClient,
          publishSnapshot: (value) =>
            Effect.sync(() => {
              publications.push(value);
            }),
        });

      yield* publish(false);
      expect(requests).toEqual([]);
      expect(publications.at(-1)?.versionAdvisory).toMatchObject({
        currentVersion: "1.0.0",
        status: "unknown",
        latestVersion: null,
        checkedAt: snapshot.checkedAt,
      });
      yield* publish(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toContain(source === "brew" ? "formulae.brew.sh" : "registry.npmjs.org");
      expect(publications.at(-1)?.versionAdvisory).toMatchObject({
        status: "behind_latest",
        latestVersion: "1.1.0",
      });
      // Disabling checks also removes an old advisory while the version remains cached.
      yield* publish(false);
      expect(publications.at(-1)?.versionAdvisory).toMatchObject({
        status: "unknown",
        latestVersion: null,
      });
      yield* publish();
      expect(publications.at(-1)?.versionAdvisory?.latestVersion).toBe("1.1.0");
      expect(requests).toHaveLength(1);
      expect(publications).toHaveLength(4);
    }).pipe(Effect.provideService(ProviderVersionCache, new Map())),
  );

  it("marks providers with unknown current versions as unknown", () => {
    expect(
      createProviderVersionAdvisory({
        driver: driver("packageTool"),
        currentVersion: null,
        latestVersion: "9.9.9",
      }),
    ).toMatchObject({
      status: "unknown",
      currentVersion: null,
      latestVersion: "9.9.9",
    });
  });

  it("marks providers with unknown latest versions as unknown", () => {
    expect(
      createProviderVersionAdvisory({
        driver: driver("packageTool"),
        currentVersion: "1.0.0",
        latestVersion: null,
      }),
    ).toMatchObject({
      status: "unknown",
      currentVersion: "1.0.0",
      latestVersion: null,
      message: null,
    });
  });

  it("marks installed providers behind latest when a newer provider version is available", () => {
    expect(
      createProviderVersionAdvisory({
        driver: driver("nativePackageTool"),
        currentVersion: "2.1.110",
        latestVersion: "2.1.117",
        maintenanceCapabilities: nativePackageToolUpdate.resolve(),
      }),
    ).toMatchObject({
      status: "behind_latest",
      currentVersion: "2.1.110",
      latestVersion: "2.1.117",
      updateCommand: "npm install -g @example/native-package-tool@latest",
      canUpdate: true,
      message: "Install the update now or review provider settings.",
    });
  });

  it.effect(
    "sources the latest version from Homebrew (not npm) for Homebrew-managed installs",
    () =>
      Effect.gen(function* () {
        const capabilities = makeProviderMaintenanceCapabilities({
          provider: driver("claudeAgent"),
          packageName: "@anthropic-ai/claude-code",
          updateExecutable: "brew",
          updateArgs: ["upgrade", "claude-code"],
          updateLockKey: "homebrew",
        });
        const latest = yield* resolveLatestProviderVersion(capabilities).pipe(
          Effect.provide(brewVsNpmHttpClient()),
        );
        // The Homebrew cask version wins; the (newer) npm version is ignored so
        // the advisory reflects what `brew upgrade` can actually deliver.
        expect(latest).toBe("2.1.153");
      }),
  );

  it.effect("sources the latest version from npm for npm-managed installs", () =>
    Effect.gen(function* () {
      const capabilities = makeProviderMaintenanceCapabilities({
        provider: driver("claudeAgent"),
        packageName: "@anthropic-ai/claude-code",
        updateExecutable: "npm",
        updateArgs: ["install", "-g", "@anthropic-ai/claude-code@latest"],
        updateLockKey: "npm-global",
      });
      const latest = yield* resolveLatestProviderVersion(capabilities).pipe(
        Effect.provide(brewVsNpmHttpClient()),
      );
      expect(latest).toBe("2.1.177");
    }),
  );

  it("keeps update commands owned by provider maintenance capabilities", () => {
    expect(staticToolUpdate.resolve()).toEqual({
      provider: driver("staticTool"),
      packageName: null,
      update: {
        command: "static-tool update",

        executable: "static-tool",

        args: ["update"],

        lockKey: "static-tool",
      },
    });
  });

  it.effect(
    "switches package-managed providers to vite-plus updates when the resolved binary lives in vite-plus global bin",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* makeTempDir("t3-vite-plus-capabilities");
        const vitePlusBinDir = path.join(tempDir, ".vite-plus", "bin");
        mkdirSync(vitePlusBinDir, { recursive: true });
        const packageToolPath = path.join(vitePlusBinDir, "package-tool");
        writeFileSync(packageToolPath, "#!/bin/sh\n");
        chmodSync(packageToolPath, 0o755);

        expect(
          yield* resolveProviderMaintenanceCapabilitiesEffect(packageToolUpdate, {
            binaryPath: "package-tool",
            platform: "darwin",
            env: {
              PATH: vitePlusBinDir,
            },
          }),
        ).toEqual({
          commandPath: realpathSync(packageToolPath),
          provider: driver("packageTool"),
          packageName: "@example/package-tool",
          update: {
            env: { PATH: vitePlusBinDir },
            command: "vp i -g @example/package-tool",

            executable: "vp",

            args: ["i", "-g", "@example/package-tool"],

            lockKey: "vite-plus-global",
          },
        });
      }),
  );

  it.effect(
    "switches package-managed providers to bun updates when the resolved binary lives in bun's global bin",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* makeTempDir("t3-bun-capabilities");
        const bunBinDir = path.join(tempDir, ".bun", "bin");
        mkdirSync(bunBinDir, { recursive: true });
        writeFileSync(path.join(bunBinDir, "native-package-tool.exe"), "MZ");

        expect(
          nativePackageToolUpdate.resolve({
            binaryPath: "native-package-tool",
            resolvedCommandPath: path.join(bunBinDir, "native-package-tool.exe"),
            platform: "win32",
            env: {
              PATH: bunBinDir,
              PATHEXT: ".COM;.EXE;.BAT;.CMD",
            },
          }),
        ).toEqual({
          provider: driver("nativePackageTool"),
          packageName: "@example/native-package-tool",
          update: {
            command: "bun i -g @example/native-package-tool@latest",

            executable: "bun",

            args: ["i", "-g", "@example/native-package-tool@latest"],

            lockKey: "bun-global",
          },
        });
      }),
  );

  it.effect(
    "switches package-managed providers to pnpm updates when the resolved binary lives in pnpm's global bin",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* makeTempDir("t3-pnpm-capabilities");
        const pnpmHomeDir = path.join(tempDir, ".local", "share", "pnpm");
        mkdirSync(pnpmHomeDir, { recursive: true });
        const scopedPackageToolPath = path.join(pnpmHomeDir, "scoped-package-tool");
        writeFileSync(scopedPackageToolPath, "#!/bin/sh\n");
        chmodSync(scopedPackageToolPath, 0o755);

        expect(
          yield* resolveProviderMaintenanceCapabilitiesEffect(scopedPackageToolUpdate, {
            binaryPath: "scoped-package-tool",
            platform: "darwin",
            env: {
              PATH: pnpmHomeDir,
            },
          }),
        ).toEqual({
          commandPath: realpathSync(scopedPackageToolPath),
          provider: driver("scopedPackageTool"),
          packageName: "@example/scoped-package-tool",
          update: {
            env: { PATH: pnpmHomeDir },
            command: "pnpm add -g @example/scoped-package-tool@latest",

            executable: "pnpm",

            args: ["add", "-g", "@example/scoped-package-tool@latest"],

            lockKey: "pnpm-global",
          },
        });
      }),
  );

  it("switches package-tool to Homebrew updates when the binary resolves through Homebrew", () => {
    expect(
      packageToolUpdate.resolve({
        binaryPath: "/opt/homebrew/bin/package-tool",
        platform: "darwin",
        env: {
          PATH: "",
        },
      }),
    ).toEqual({
      provider: driver("packageTool"),
      packageName: "@example/package-tool",
      update: {
        command: "brew upgrade package-tool",

        executable: "brew",

        args: ["upgrade", "package-tool"],

        lockKey: "homebrew",
      },
    });
  });

  it.effect(
    "switches native-package-tool to native updates when the binary resolves through the native installer",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* makeTempDir("t3-native-package-tool-native-capabilities");
        const nativeBinDir = path.join(tempDir, ".local", "bin");
        mkdirSync(nativeBinDir, { recursive: true });
        const nativePackageToolPath = path.join(nativeBinDir, "native-package-tool");
        writeFileSync(nativePackageToolPath, "#!/bin/sh\n");
        chmodSync(nativePackageToolPath, 0o755);

        expect(
          yield* resolveProviderMaintenanceCapabilitiesEffect(nativePackageToolUpdate, {
            binaryPath: "native-package-tool",
            platform: "darwin",
            env: {
              PATH: nativeBinDir,
            },
          }),
        ).toEqual({
          commandPath: realpathSync(nativePackageToolPath),
          provider: driver("nativePackageTool"),
          packageName: "@example/native-package-tool",
          update: {
            env: { PATH: nativeBinDir },
            command: `${realpathSync(nativePackageToolPath)} update`,

            executable: realpathSync(nativePackageToolPath),

            args: ["update"],

            lockKey: "native-package-tool-native",
          },
        });
      }),
  );

  it.effect(
    "switches scoped-package-tool to native upgrades when the binary resolves through the standalone installer",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* makeTempDir("t3-scoped-package-tool-native-capabilities");
        const nativeBinDir = path.join(tempDir, ".scoped-package-tool", "bin");
        mkdirSync(nativeBinDir, { recursive: true });
        const scopedPackageToolPath = path.join(nativeBinDir, "scoped-package-tool");
        writeFileSync(scopedPackageToolPath, "#!/bin/sh\n");
        chmodSync(scopedPackageToolPath, 0o755);

        expect(
          yield* resolveProviderMaintenanceCapabilitiesEffect(scopedPackageToolUpdate, {
            binaryPath: "scoped-package-tool",
            platform: "darwin",
            env: {
              PATH: nativeBinDir,
            },
          }),
        ).toEqual({
          commandPath: realpathSync(scopedPackageToolPath),
          provider: driver("scopedPackageTool"),
          packageName: "@example/scoped-package-tool",
          update: {
            env: { PATH: nativeBinDir },
            command: `${realpathSync(scopedPackageToolPath)} upgrade`,

            executable: realpathSync(scopedPackageToolPath),

            args: ["upgrade"],

            lockKey: "scoped-package-tool-native",
          },
        });
      }),
  );

  it("switches native-package-tool to Homebrew updates when the binary resolves through Homebrew", () => {
    expect(
      nativePackageToolUpdate.resolve({
        binaryPath: "/opt/homebrew/bin/native-package-tool",
        platform: "darwin",
        env: {
          PATH: "",
        },
      }),
    ).toEqual({
      provider: driver("nativePackageTool"),
      packageName: "@example/native-package-tool",
      update: {
        command: "brew upgrade native-package-tool",

        executable: "brew",

        args: ["upgrade", "native-package-tool"],

        lockKey: "homebrew",
      },
    });
  });

  it("switches scoped-package-tool to Homebrew updates when the binary resolves through Homebrew", () => {
    expect(
      scopedPackageToolUpdate.resolve({
        binaryPath: "/opt/homebrew/bin/scoped-package-tool",
        platform: "darwin",
        env: {
          PATH: "",
        },
      }),
    ).toEqual({
      provider: driver("scopedPackageTool"),
      packageName: "@example/scoped-package-tool",
      update: {
        command: "brew upgrade example/tap/scoped-package-tool",

        executable: "brew",

        args: ["upgrade", "example/tap/scoped-package-tool"],

        lockKey: "homebrew",
      },
    });
  });

  it.effect("keeps npm updates for binaries symlinked into npm's global node_modules tree", () =>
    Effect.gen(function* () {
      const tempDir = yield* makeTempDir("t3-npm-capabilities");
      const binDir = path.join(tempDir, "bin");
      const packageBinDir = path.join(
        tempDir,
        "lib",
        "node_modules",
        "@example",
        "package-tool",
        "bin",
      );
      mkdirSync(binDir, { recursive: true });
      mkdirSync(packageBinDir, { recursive: true });
      const packageBinPath = path.join(packageBinDir, "package-tool.js");
      const symlinkPath = path.join(binDir, "package-tool");
      writeFileSync(packageBinPath, "#!/usr/bin/env node\n");
      chmodSync(packageBinPath, 0o755);
      symlinkSync(packageBinPath, symlinkPath);

      const capabilities = yield* resolveProviderMaintenanceCapabilitiesEffect(packageToolUpdate, {
        binaryPath: symlinkPath,
        platform: "darwin",
        env: {
          PATH: "",
        },
      });

      expect(capabilities).toEqual({
        commandPath: realpathSync(packageBinPath),
        provider: driver("packageTool"),
        packageName: "@example/package-tool",
        update: {
          env: { PATH: "" },
          command: `npm install -g --prefix ${realpathSync(tempDir)} --allow-scripts=@example/package-tool @example/package-tool@latest`,

          executable: "npm",

          args: [
            "install",
            "-g",
            "--prefix",
            realpathSync(tempDir),
            "--allow-scripts=@example/package-tool",
            "@example/package-tool@latest",
          ],

          lockKey: "npm-global",
        },
      });
    }),
  );

  it.effect("uses Effect FileSystem realPath when detecting pnpm global symlinks", () =>
    Effect.gen(function* () {
      const tempDir = yield* makeTempDir("t3-pnpm-realpath-capabilities");
      const binDir = path.join(tempDir, "bin");
      const packageBinDir = path.join(
        tempDir,
        ".local",
        "share",
        "pnpm",
        "global",
        "5",
        "node_modules",
        "@example",
        "package-tool",
        "bin",
      );
      mkdirSync(binDir, { recursive: true });
      mkdirSync(packageBinDir, { recursive: true });
      const packageBinPath = path.join(packageBinDir, "package-tool.js");
      const symlinkPath = path.join(binDir, "package-tool");
      writeFileSync(packageBinPath, "#!/usr/bin/env node\n");
      chmodSync(packageBinPath, 0o755);
      symlinkSync(packageBinPath, symlinkPath);

      const capabilities = yield* resolveProviderMaintenanceCapabilitiesEffect(packageToolUpdate, {
        binaryPath: symlinkPath,
        platform: "darwin",
        env: {
          PATH: "",
        },
      });

      expect(capabilities).toEqual({
        commandPath: realpathSync(packageBinPath),
        provider: driver("packageTool"),
        packageName: "@example/package-tool",
        update: {
          env: { PATH: "" },
          command: "pnpm add -g @example/package-tool@latest",

          executable: "pnpm",

          args: ["add", "-g", "@example/package-tool@latest"],

          lockKey: "pnpm-global",
        },
      });
    }),
  );

  it("disables one-click updates for explicit custom binary paths it cannot safely map", () => {
    expect(
      packageToolUpdate.resolve({
        binaryPath: "C:\\Tools\\package-tool\\package-tool.exe",
        platform: "win32",
        env: {
          PATH: "",
          PATHEXT: ".COM;.EXE;.BAT;.CMD",
        },
      }),
    ).toEqual({
      provider: driver("packageTool"),
      packageName: "@example/package-tool",
      update: null,
    });
  });
});
