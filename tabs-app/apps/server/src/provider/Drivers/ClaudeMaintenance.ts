// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { ProviderDriverKind } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import { fromLenientJson } from "@tabs/shared/schemaJson";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import { collectUint8StreamText } from "../../stream/collectUint8StreamText.ts";
import {
  homebrewOwnershipFromCommandPath,
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  normalizeCommandPath,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilitiesResolver,
  type ProviderMaintenanceResolverServices,
} from "../providerMaintenance.modern.ts";
import { makeReleaseLookup } from "../providerReleaseLookup.ts";
import { resolveClaudeHomePath } from "./ClaudeHome.ts";

const DRIVER = ProviderDriverKind.make("claudeAgent");
const NATIVE_RELEASES = "https://downloads.claude.ai/claude-code-releases";
const Channel = Schema.Literals(["latest", "stable"]);
const decodeChannel = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Struct({ autoUpdatesChannel: Schema.optional(Channel) })),
);
const manual = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER,
  packageName: null,
});

// Leave ownership detection to the shared resolver before considering native
// paths. Even ~/.local/bin/claude can point to an npm global or a brew cask.
const packages = makePackageManagedProviderMaintenanceResolver({
  provider: DRIVER,
  npmPackageName: "@anthropic-ai/claude-code",
  mise: { tool: "claude" },
  nativeUpdate: { args: ["update"] },
});

const installation: ProviderMaintenanceCapabilitiesResolver = {
  resolve: (context) =>
    Effect.gen(function* () {
      if (!context) return manual;
      const capabilities = yield* packages.resolve(context);
      const update = capabilities.update;
      if (!update) return capabilities.manualCommand ? capabilities : manual;
      if (update.lockKey !== "claudeAgent-native") return capabilities;
      const real = normalizeCommandPath(context.realCommandPath);
      // Unproven package installations and version-manager shims must not
      // acquire the fallback native action just because the launcher is named claude.
      if (
        homebrewOwnershipFromCommandPath(real) ||
        /\/(?:nix\/store|\.asdf\/shims|\.volta\/bin)\//.test(real)
      ) {
        return manual;
      }
      const native =
        /\/claude\/versions\/\d+\.\d+\.\d+(?:\.exe)?$/.test(real) ||
        (context.platform === "win32" && real.endsWith("/.local/bin/claude.exe"));
      if (!native) return manual;

      // The updater runs under the server identity. Never take this setting,
      // credentials, or executable hooks from the provider account environment.
      const host = yield* HostProcessEnvironment;
      const directory = host.CLAUDE_CONFIG_DIR?.trim()
        ? yield* resolveClaudeHomePath({ homePath: "" }, host)
        : undefined;
      return {
        ...capabilities,
        packageName: null,
        latestVersion: null,
        requireVerifiedLatestVersion: true,
        update: directory ? { ...update, env: { CLAUDE_CONFIG_DIR: directory } } : update,
      } satisfies ProviderMaintenanceCapabilities;
    }),
};

const readUpdateChannel = Effect.fn("ClaudeMaintenance.readUpdateChannel")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcessEnvironment;
  const platform = yield* HostProcessPlatform;
  const managedDirectory =
    platform === "darwin"
      ? "/Library/Application Support/ClaudeCode"
      : platform === "win32"
        ? path.join(environment.PROGRAMFILES || "C:\\Program Files", "ClaudeCode")
        : "/etc/claude-code";
  const dropInDirectory = path.join(managedDirectory, "managed-settings.d");
  const dropIns = yield* fs.readDirectory(dropInDirectory).pipe(Effect.orElseSucceed(() => []));
  const config = yield* resolveClaudeHomePath({ homePath: "" }, environment);
  const files = [
    path.join(config, "settings.json"),
    path.join(managedDirectory, "managed-settings.json"),
    ...dropIns
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .toSorted()
      .map((name) => path.join(dropInDirectory, name)),
  ];
  const channels = yield* Effect.forEach(files, (file) =>
    fs.readFileString(file).pipe(
      Effect.flatMap(decodeChannel),
      Effect.map((settings) => settings.autoUpdatesChannel),
      Effect.orElseSucceed(() => undefined),
    ),
  );
  return channels.findLast((channel) => channel !== undefined) ?? "latest";
});

const fetchRelease = (client: HttpClient.HttpClient, channel: typeof Channel.Type) =>
  client.get(`${NATIVE_RELEASES}/${channel}`).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) =>
      collectUint8StreamText({ stream: response.stream, maxBytes: 128 }),
    ),
    Effect.map((body) => {
      const version = body.text.trim();
      return !body.truncated &&
        !body.invalidUtf8 &&
        /^\d+\.\d+\.\d+$/.test(version) &&
        version
          .split(".")
          .every((part) => Number.isSafeInteger(Number(part)) && String(Number(part)) === part)
        ? version
        : null;
    }),
    Effect.timeout("4 seconds"),
    Effect.orElseSucceed(() => null),
  );

export const makeClaudeMaintenanceResolution = Effect.fn("ClaudeMaintenance.make")(function* (
  options: Parameters<typeof resolveProviderMaintenanceCapabilitiesEffect>[1],
  checksEnabled: Effect.Effect<boolean>,
) {
  // Capturing the entire creation context would restore the old command cache
  // over a fresh check and miss a launcher that started shadowing this one.
  const services = (yield* Effect.context<ProviderMaintenanceResolverServices>()).pipe(
    Context.pick(
      FileSystem.FileSystem,
      Path.Path,
      ChildProcessSpawner.ChildProcessSpawner,
      HostProcessPlatform,
      HostProcessEnvironment,
    ),
  );
  const client = yield* HttpClient.HttpClient;
  const resolveInstallation = yield* makeCachedProviderMaintenanceResolution(
    resolveProviderMaintenanceCapabilitiesEffect(installation, options).pipe(
      Effect.provideContext(services),
    ),
  );
  const releases = {
    stable: yield* makeReleaseLookup(fetchRelease(client, "stable")),
    latest: yield* makeReleaseLookup(fetchRelease(client, "latest")),
  };
  const readChannel = readUpdateChannel().pipe(Effect.provideContext(services));
  return (request?: { readonly fresh?: boolean; readonly checkLatest?: boolean }) =>
    Effect.gen(function* () {
      const capabilities = yield* resolveInstallation(request);
      if (capabilities.update?.lockKey !== "claudeAgent-native") return capabilities;
      const channel = yield* readChannel;
      // Passive ownership checks bind the action to its channel without
      // initiating an HTTP request. A later policy change invalidates the ID.
      const native = { ...capabilities, releaseChannel: channel };
      if ((!request?.checkLatest && !request?.fresh) || !(yield* checksEnabled)) return native;
      const latestVersion = yield* releases[channel](request.fresh);
      // A preference or managed channel may change during a slow HTTP request.
      if (!latestVersion || !(yield* checksEnabled)) return native;
      const current = yield* readChannel;
      return current === channel
        ? { ...native, latestVersion }
        : { ...native, releaseChannel: current };
    });
});
