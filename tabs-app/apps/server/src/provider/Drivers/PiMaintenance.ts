// Pi maintenance adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. (MIT).
import { ProviderDriverKind } from "@tabs/contracts";
import { HostProcessHomeDirectory } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { collectUint8StreamText } from "../../stream/collectUint8StreamText.ts";
import { stableRelease } from "../providerInstallerProbe.ts";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  resolveLatestProviderVersion,
  type ProviderMaintenanceCapabilitiesResolver,
  type ProviderMaintenanceResolutionContext,
} from "../providerMaintenance.modern.ts";

const provider = ProviderDriverKind.make("pi");
const packageName = "@earendil-works/pi-coding-agent";
export const manualPiMaintenance = makeManualOnlyProviderMaintenanceCapabilities({
  provider,
  packageName: null,
});
const packages = makePackageManagedProviderMaintenanceResolver({
  provider,
  npmPackageName: packageName,
  mise: { tool: "pi" },
  nativeUpdate: { args: ["update", "--self"] },
});

const decodePackage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.Literal(packageName),
      bin: Schema.Struct({ pi: Schema.Literals(["dist/cli.js", "./dist/cli.js"]) }),
      version: Schema.String,
    }),
  ),
);
const decodeSettings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ selfUpdateCommand: Schema.optional(Schema.Array(Schema.String)) }),
  ),
);

const readSmall = Effect.fn("PiMaintenance.readSmall")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const limit = 64 * 1024;
  const info = yield* fs.stat(file);
  if (info.type !== "File" || Number(info.size) > limit) return "";
  const body = yield* collectUint8StreamText({
    stream: fs.stream(file, { bytesToRead: limit + 1 }),
    maxBytes: limit,
  });
  return body.invalidUtf8 || body.truncated ? "" : body.text;
});

// The standalone build refuses --self. Distributions also ship small shell
// wrappers around this binary. npm keeps its export-html assets inside dist/.
const isStandalone = Effect.fn("PiMaintenance.isStandalone")(
  function* (file: string) {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    if (!/^pi(?:\.exe)?$/iu.test(path.basename(file))) return false;
    const hasAssets = (binary: string) => fs.exists(path.join(path.dirname(binary), "export-html"));
    if (yield* hasAssets(file)) return true;
    const script = yield* readSmall(file);
    if (!script.startsWith("#!")) return false;
    const exec = /^[ \t]*exec[ \t]+(?:"(\/[^"\n]+)"|'(\/[^'\n]+)'|(\/\S+))/mu.exec(script);
    const target = exec?.[1] ?? exec?.[2] ?? exec?.[3];
    return target ? yield* hasAssets(yield* fs.realPath(target)) : false;
  },
  // A missing or unreadable wrapper target cannot establish an updatable release.
  Effect.orElseSucceed(() => true),
);

// A filename alone cannot distinguish a distribution script or local checkout.
// Accept only the account's Pi launcher pointing at its own declared Node entry.
const nativeHome = Effect.fn("PiMaintenance.nativeHome")(
  function* (context: ProviderMaintenanceResolutionContext) {
    const { env, realCommandPath: real, resolvedCommandPath: launcher } = context;
    if (context.platform === "win32" || env.PI_SELF_UPDATE_COMMAND?.trim()) return null;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = env.HOME || (yield* HostProcessHomeDirectory);
    if (
      !path.isAbsolute(home) ||
      ![path.join(home, ".local/bin/pi"), path.join(home, ".pi/bin/pi")].includes(launcher)
    )
      return null;
    const roots = [
      path.join(home, ".pi"),
      path.join(env.XDG_DATA_HOME || path.join(home, ".local/share"), "pi"),
    ];
    const root = roots.find((dir) => real === path.join(dir, "dist/cli.js"));
    if (!root) return null;
    const manifest = yield* decodePackage(yield* readSmall(path.join(root, "package.json")));
    if (!stableRelease(manifest.version) || (yield* fs.stat(real)).type !== "File") return null;
    const header = yield* collectUint8StreamText({
      stream: fs.stream(real, { bytesToRead: 128 }),
      maxBytes: 128,
    });
    if (!/^#!(?:\/usr\/bin\/env node|\/(?:usr\/)?bin\/node)\r?\n/u.test(header.text)) return null;

    // The updater receives HOME, not an arbitrary account-specific settings
    // directory or hook. Never let a different settings file choose the command.
    const agent = path.join(home, ".pi/agent");
    if (env.PI_CODING_AGENT_DIR && env.PI_CODING_AGENT_DIR !== agent) return null;
    const settings = path.join(agent, "settings.json");
    if (yield* fs.exists(settings)) {
      const config = yield* decodeSettings(yield* readSmall(settings));
      if (config.selfUpdateCommand?.length) return null;
    }
    return home;
  },
  Effect.orElseSucceed(() => null),
);

export const PiMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("PiMaintenance.resolve")(function* (context) {
    if (!context || (yield* isStandalone(context.realCommandPath))) return manualPiMaintenance;
    const capabilities = yield* packages.resolve(context);
    const update = capabilities.update;
    if (!update) return manualPiMaintenance;
    // A verified package manager updates the package directly without invoking Pi's hooks.
    if (update.lockKey !== "pi-native") return capabilities;
    const home = yield* nativeHome(context);
    if (!home) return manualPiMaintenance;
    return {
      ...capabilities,
      update: {
        ...update,
        env: {
          HOME: home,
          ...(context.env.XDG_DATA_HOME ? { XDG_DATA_HOME: context.env.XDG_DATA_HOME } : {}),
        },
      },
      requireVerifiedLatestVersion: true,
      lookupLatestVersion: (fresh = false) =>
        resolveLatestProviderVersion(capabilities, { fresh }).pipe(Effect.map(stableRelease)),
    };
  }),
};
