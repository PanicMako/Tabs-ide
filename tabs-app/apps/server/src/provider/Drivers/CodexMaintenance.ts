// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { ProviderDriverKind } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";

import { collectUint8StreamText } from "../../stream/collectUint8StreamText.ts";
import { stableRelease } from "../providerInstallerProbe.ts";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  type ProviderMaintenanceCapabilitiesResolver,
} from "../providerMaintenance.modern.ts";
import { makeReleaseLookup } from "../providerReleaseLookup.ts";

const DRIVER = ProviderDriverKind.make("codex");
const CHANNEL = "https://releases.openai.com/codex/channels/latest";
const decodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ tag_name: Schema.String })),
);

export function codexStandaloneHome(commandPath: string): string | null {
  // Replace separators without changing string indices. Unicode case folding
  // can change the length of the path we need to pass back to the installer.
  const home = /^(.*)\/packages\/standalone\//is.exec(commandPath.replaceAll("\\", "/"))?.[1];
  if (home === undefined) return null;
  // Preserve root separators. On Windows C: alone is drive-relative.
  const isRoot = home === "" || /^[a-z]:$/i.test(home);
  return commandPath.slice(0, home.length + (isRoot ? 1 : 0));
}

const manual = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER,
  packageName: null,
});

const packages = makePackageManagedProviderMaintenanceResolver({
  provider: DRIVER,
  npmPackageName: "@openai/codex",
  mise: { tool: "codex" },
  nativeUpdate: {
    args: ["update"],
    requiresCommandPath: true,
    isCommandPath: (file) => codexStandaloneHome(file) !== null,
    // Instances with different account and auth-overlay homes can share the
    // same executable. Only the installation's owner can run its updater.
    env: ({ realCommandPath }) => ({
      CODEX_HOME: codexStandaloneHome(realCommandPath) ?? undefined,
    }),
  },
});

// The standalone channel can lag the npm release. Bound headers and body
// together and never substitute the public registry when this channel fails.
const fetchRelease = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .get(CHANNEL)
    .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
  const body = yield* collectUint8StreamText({ stream: response.stream, maxBytes: 1024 * 1024 });
  if (body.truncated || body.invalidUtf8) return null;
  const release = yield* decodeRelease(body.text);
  return stableRelease(/^rust-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1]);
}).pipe(
  Effect.timeout("4 seconds"),
  Effect.orElseSucceed(() => null),
);

export const makeCodexMaintenanceResolver = Effect.fn("CodexMaintenance.make")(function* () {
  const lookupLatestVersion = yield* makeReleaseLookup(fetchRelease);
  return {
    resolve: (context) =>
      Effect.gen(function* () {
        const capabilities = yield* packages.resolve(context);
        const update = capabilities.update;
        if (!update) return capabilities.manualCommand ? capabilities : manual;
        if (update.lockKey !== "codex-native") return capabilities;
        // A launcher inside a standalone tree can point outside it. Do not
        // infer a second installation from the launcher or account home.
        if (!update.env?.CODEX_HOME) return manual;
        return {
          ...capabilities,
          packageName: null,
          latestVersion: null,
          releaseChannel: "latest",
          requireVerifiedLatestVersion: true,
          lookupLatestVersion,
        } as const;
      }),
  } satisfies ProviderMaintenanceCapabilitiesResolver;
});
