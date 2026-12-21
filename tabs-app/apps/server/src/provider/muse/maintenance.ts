// Adapted from T3 Code's Muse provider. Copyright (c) 2026 T3 Tools Inc. (MIT).
import { ProviderDriverKind } from "@tabs/contracts";
import { compareSemverVersions } from "@tabs/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";

import { collectUint8StreamText } from "../../stream/collectUint8StreamText.ts";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilitiesResolver,
} from "../providerMaintenance.modern.ts";

const DRIVER = ProviderDriverKind.make("muse");
const MAX_LAUNCHER_BYTES = 128 * 1024;
const REVISION = /-R(\d+)(?:\.(\d+))?$/u;
const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+-R\d+(?:\.\d+)?$/u)),
    }),
  ),
);

/** Prefer a release build over other version numbers printed by the launcher. */
export function parseMuseVersion(output: string): string | null {
  const version =
    output.match(/(?<![\w.+-])v?(\d+\.\d+\.\d+-R\d+(?:\.\d+)?)(?![\w.+-])/u)?.[1] ??
    output.match(/(?<![\w.+-])v?(\d+\.\d+\.\d+)(?![\w.+-])/u)?.[1];
  return version &&
    version.length <= 96 &&
    version.split(/-R|\./u).every((part) => Number.isSafeInteger(Number(part)))
    ? version
    : null;
}

// Older CLIs only reported the base version. Compare revisions when both are known.
export function compareMuseVersions(left: string, right: string): number {
  const revisions = REVISION.test(left) && REVISION.test(right);
  const comparable = (version: string) =>
    version.replace(REVISION, (_match, revision: string, patch?: string) =>
      revisions ? "-release." + revision + "." + (patch ?? "0") : "",
    );
  return compareSemverVersions(comparable(left), comparable(right));
}

const channelFor = (environment: NodeJS.ProcessEnv) => {
  const channel = environment.MUSE_CHANNEL || "muse-stable";
  return channel === "muse-stable" || channel === "muse-canary" ? channel : null;
};

export const manualMuseMaintenance: ProviderMaintenanceCapabilities = {
  ...makeManualOnlyProviderMaintenanceCapabilities({ provider: DRIVER, packageName: null }),
  compareVersions: compareMuseVersions,
  requireVerifiedLatestVersion: true,
  latestVersion: null,
};

function shellQuote(word: string) {
  return /^[\w./:@=-]+$/u.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";
}

const isOfficialLauncher = Effect.fn("Muse.isOfficialLauncher")(
  function* (file: string) {
    const fs = yield* FileSystem.FileSystem;
    const stat = yield* fs.stat(file);
    if (stat.type !== "File" || Number(stat.size) > MAX_LAUNCHER_BYTES) return false;
    const source = yield* collectUint8StreamText({
      stream: fs.stream(file, { bytesToRead: MAX_LAUNCHER_BYTES + 1 }),
      maxBytes: MAX_LAUNCHER_BYTES,
    });
    return (
      !source.truncated &&
      !source.invalidUtf8 &&
      /^#!\s*\/(?:usr\/)?bin\/(?:env\s+)?(?:ba)?sh\b/u.test(source.text) &&
      source.text.includes("muse-code/launcher-") &&
      source.text.includes("MUSE_SYNC_UPDATE") &&
      !/\bmise\s+(?:x|exec|use|run|which)\b/u.test(source.text)
    );
  },
  Effect.orElseSucceed(() => false),
);

/** Only the default Muse launcher knows how to refresh its own installation. */
export const museMaintenance: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("Muse.resolveMaintenance")(function* (context) {
    if (!context || context.platform === "win32" || context.binaryPath !== "muse")
      return manualMuseMaintenance;
    const { env, resolvedCommandPath, realCommandPath } = context;
    const channel = channelFor(env);
    const miseRoot = env.MISE_DATA_DIR?.replace(/\/+$/u, "");
    if (
      !channel ||
      !resolvedCommandPath.endsWith("/muse") ||
      [resolvedCommandPath, realCommandPath].some(
        (path) =>
          !path.startsWith("/") ||
          /[\r\n]/u.test(path) ||
          path.includes("\0") ||
          /\/(?:\.?mise|\.asdf|shims|node_modules|cellar|caskroom|\.volta)\//iu.test(path) ||
          (miseRoot && path.startsWith(miseRoot + "/")),
      ) ||
      !(yield* isOfficialLauncher(realCommandPath))
    )
      return manualMuseMaintenance;

    // The launcher has no update subcommand. Only the explicit update runs its
    // synchronous download path. Never copy credentials or arbitrary instance env.
    const updateEnv = {
      MUSE_CHANNEL: channel,
      MUSE_NO_AUTO_UPDATE: "0",
      MUSE_SYNC_UPDATE: "1",
      MUSE_UPDATE_INTERVAL_SECONDS: "0",
    };
    return {
      ...makeProviderMaintenanceCapabilities({
        provider: DRIVER,
        packageName: null,
        updateExecutable: resolvedCommandPath,
        updateArgs: ["--version"],
        updateCommand: [
          ...Object.entries(updateEnv).map(([key, value]) => key + "=" + shellQuote(value)),
          shellQuote(resolvedCommandPath),
          "--version",
        ].join(" "),
        updateLockKey: "muse:" + realCommandPath,
        platform: context.platform,
        env: {
          HOME: env.HOME,
          XDG_DATA_HOME: env.XDG_DATA_HOME,
          XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
          XDG_CACHE_HOME: env.XDG_CACHE_HOME,
          ...updateEnv,
        },
      }),
      compareVersions: compareMuseVersions,
      requireVerifiedLatestVersion: true as const,
    };
  }),
};

export const latestMuseVersion = Effect.fn("Muse.latestVersion")(
  function* (environment: NodeJS.ProcessEnv) {
    const channel = channelFor(environment);
    if (!channel) return null;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(HttpClientRequest.get("https://api.meta.ai/muse-code/channels/" + channel))
      .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
    const body = yield* collectUint8StreamText({ stream: response.stream, maxBytes: 64 * 1024 });
    if (body.truncated || body.invalidUtf8) return null;
    const manifest = yield* decodeManifest(body.text);
    return parseMuseVersion(manifest.version);
  },
  Effect.timeout("4 seconds"),
  Effect.orElseSucceed(() => null),
);
