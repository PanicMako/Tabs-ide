// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";
import {
  HostProcessArchitecture,
  HostProcessPlatform,
  HostProcessUserId,
} from "@tabs/shared/hostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { collectUint8StreamText } from "../../stream/collectUint8StreamText.ts";
import { FX_DRIVER_KIND } from "../acp/FxAcpSupport.ts";
import { BUNDLED_MODEL_MANIFEST, ModelManifest } from "../ModelManifest.ts";
import { resolveProviderCompatibility } from "../providerCompatibility.ts";
import { installerEnvironment } from "../providerInstallationIdentity.ts";
import {
  homebrewOwnershipFromCommandPath,
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilitiesResolver,
  type ProviderMaintenanceResolutionContext,
} from "../providerMaintenance.modern.ts";
import { makeReleaseLookup } from "../providerReleaseLookup.ts";

const FX_LATEST_RELEASE_URL = "https://releases.fx.sh/latest.txt";
const fx = { provider: FX_DRIVER_KIND, packageName: null };
const noChannel = { ...makeManualOnlyProviderMaintenanceCapabilities(fx), latestVersion: null };
const manual = { ...noChannel, releaseChannel: "fx-stable" };

export const FxKernelRelease = Context.Reference<string>("@tabs/provider/FxKernelRelease", {
  defaultValue: () => NodeOS.release(),
});

function stableVersion(value: string): string | null {
  const version = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/u.exec(value.trim())?.[1];
  return version?.split(".").every((part) => Number.isSafeInteger(Number(part))) ? version : null;
}

/** The stable channel used by both the setup script and `fx upgrade`. */
export const fetchLatestFxVersion = Effect.fn("fetchLatestFxVersion")(function* () {
  const client = yield* HttpClient.HttpClient;
  return yield* client.execute(HttpClientRequest.get(FX_LATEST_RELEASE_URL)).pipe(
    Effect.flatMap((response) =>
      response.status >= 200 && response.status < 300
        ? collectUint8StreamText({ stream: response.stream, maxBytes: 128 }).pipe(
            Effect.map((body) =>
              body.truncated || body.invalidUtf8 ? null : stableVersion(body.text),
            ),
          )
        : Effect.succeed(null),
    ),
    Effect.timeout("4 seconds"),
    Effect.orElseSucceed(() => null),
  );
});

const readProbe = Effect.fn("FxMaintenance.readProbe")(
  function* (executable: string, args: ReadonlyArray<string>, env: Record<string, string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(executable, args, {
        env,
        extendEnv: false,
        shell: false,
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    const [output, code] = yield* Effect.all(
      [collectUint8StreamText({ stream: child.stdout, maxBytes: 128 * 1024 }), child.exitCode],
      { concurrency: "unbounded" },
    );
    return Number(code) === 0 && !output.truncated && !output.invalidUtf8
      ? output.text.trim()
      : null;
  },
  Effect.scoped,
  Effect.timeout("4 seconds"),
  Effect.orElseSucceed(() => null),
);

const decodeFxStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literal("status"),
      auth: Schema.NonEmptyString,
      model: Schema.NonEmptyString,
    }),
  ),
);

const decodeBrewInfo = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      formulae: Schema.Array(
        Schema.Struct({
          name: Schema.Literal("fx-agent"),
          versions: Schema.Struct({ stable: Schema.String }),
          installed: Schema.Array(Schema.Struct({ version: Schema.String })),
        }),
      ),
    }),
  ),
);

const readBrewRelease = Effect.fn("FxMaintenance.readBrewRelease")(function* (
  owner: ProviderMaintenanceCapabilities,
) {
  const path = yield* Path.Path;
  if (!owner.update || !owner.commandPath) return null;
  const { executable, env } = owner.update;
  const info = yield* readProbe(executable, ["info", "--json=v2", "fx-agent"], { ...env });
  const formulae = Option.getOrUndefined(decodeBrewInfo(info))?.formulae;
  const formula = formulae?.[0];
  const prefix = path.dirname(path.dirname(executable));
  const keg = path.join(prefix, "Cellar", "fx-agent", "/");
  const installed = owner.commandPath.slice(keg.length).split("/")[0];
  if (
    formulae?.length !== 1 ||
    !formula ||
    !formula.installed.some(({ version }) => version === installed)
  )
    return null;
  return stableVersion(formula.versions.stable);
});

function misePath(command: string, env: NodeJS.ProcessEnv, path: Path.Path): boolean {
  if (/\/\.?mise\//iu.test(command)) return true;
  return Object.entries(env).some(
    ([name, root]) =>
      /^MISE_(?:SYSTEM_)?(?:DATA|SHIMS|INSTALLS|INSTALL_STORE)_DIR$/u.test(name) &&
      !!root &&
      path.isAbsolute(root) &&
      command.startsWith(path.join(root, "/")),
  );
}

// Never infer the agent from a file name alone. The unrelated JSON viewer
// also installs an executable named fx. Require a native build and the agent's
// structured status, even for an explicitly configured path.
const nativeAgentVersion = Effect.fn("FxMaintenance.nativeAgentVersion")(function* (
  context: ProviderMaintenanceResolutionContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* fs.open(context.realCommandPath, { flag: "r" });
  const magic = yield* file.readAlloc(4);
  if (Option.isNone(magic) || magic.value.length !== 4) return null;
  const header = new DataView(magic.value.buffer, magic.value.byteOffset, 4).getUint32(0);
  if (
    context.platform === "linux"
      ? header !== 0x7f454c46
      : ![0xcffaedfe, 0xfeedfacf, 0xcafebabe, 0xcafebabf].includes(header)
  )
    return null;
  const env = installerEnvironment(context.env);
  const versionOutput = yield* readProbe(context.resolvedCommandPath, ["--version"], env);
  const version = versionOutput?.startsWith("fx ") ? stableVersion(versionOutput.slice(3)) : null;
  if (!version) return null;
  const status = yield* readProbe(context.resolvedCommandPath, ["status", "--json"], env);
  return status && Option.isSome(decodeFxStatus(status)) ? version : null;
}, Effect.scoped);

const resolveOwner: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("FxMaintenance.resolveOwner")(
    function* (context) {
      if (!context) return noChannel;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { realCommandPath, resolvedCommandPath, platform, env } = context;
      const paths = [resolvedCommandPath, realCommandPath];
      if (paths.some((command) => !path.isAbsolute(command))) return noChannel;
      // Another manager's release cadence may differ from the vendor's.
      if (
        paths.some((command) =>
          /\/(?:\.asdf|\.volta|\.bun|node_modules|\.nix-profile|nix\/store|opt\/local|macports)\//iu.test(
            command,
          ),
        )
      )
        return noChannel;
      const info = yield* fs.stat(realCommandPath);
      if (info.type !== "File" || !(info.mode & 0o111)) return noChannel;
      const installed = yield* nativeAgentVersion(context);
      if (!installed) return noChannel;
      // Mise installs the standalone payload, but Fx has no mise registry tool.
      if (paths.some((command) => misePath(command, env, path))) return manual;

      const brew = homebrewOwnershipFromCommandPath(realCommandPath);
      if (brew) {
        if (brew.kind !== "formula" || brew.name !== "fx-agent") return noChannel;
        const executable = path.join(brew.prefix, "bin", "brew");
        const brewEnv = { ...installerEnvironment(env), HOMEBREW_NO_AUTO_UPDATE: "1" };
        const executableInfo = yield* fs.stat(executable);
        if (executableInfo.type !== "File" || !(executableInfo.mode & 0o111)) return noChannel;
        const prefix = yield* readProbe(executable, ["--prefix"], brewEnv);
        if (!prefix || (yield* fs.realPath(prefix)) !== brew.prefix) return noChannel;
        const keg = path.join(brew.prefix, "Cellar", "fx-agent", "/");
        const version = realCommandPath.slice(keg.length).split("/")[0];
        if (!realCommandPath.startsWith(keg) || version?.replace(/_\d+$/u, "") !== installed)
          return noChannel;
        return {
          ...makeProviderMaintenanceCapabilities({
            ...fx,
            updateExecutable: executable,
            updateArgs: ["upgrade", "fx-agent"],
            updateLockKey: "homebrew",
            updateCommand: "brew upgrade fx-agent",
            env: { HOMEBREW_NO_AUTO_UPDATE: "1" },
            platform,
            latestVersion: null,
          }),
          releaseChannel: "homebrew:fx-agent",
          requireVerifiedLatestVersion: true as const,
        };
      }

      // A native standalone copy must belong to this user. Unknown PATH entries,
      // shared system paths, hardlinked payloads and read-only installs stay manual.
      const uid = yield* HostProcessUserId;
      const parent = path.dirname(realCommandPath);
      const directory = yield* fs.stat(parent);
      const home = env.HOME;
      if (
        uid === undefined ||
        Option.getOrUndefined(info.uid) !== uid ||
        Option.getOrUndefined(directory.uid) !== uid ||
        Option.getOrUndefined(info.nlink) !== 1 ||
        !(info.mode & 0o200) ||
        !(directory.mode & 0o200) ||
        (info.mode | directory.mode) & 0o002 ||
        paths.some(
          (command) =>
            /\/(?:Cellar|Caskroom|homebrew|linuxbrew|shims)\//iu.test(command) ||
            /^\/(?:bin|sbin|usr|System|Library)\//u.test(command),
        ) ||
        (!path.isAbsolute(context.binaryPath) &&
          (!home ||
            !path.isAbsolute(home) ||
            !realCommandPath.startsWith(path.join(home, "/")) ||
            ![".local/bin", ".fx/bin", "bin"].some(
              (bin) => resolvedCommandPath === path.join(home, bin, "fx"),
            )))
      )
        return noChannel;
      yield* fs.access(realCommandPath, { writable: true });
      yield* fs.access(parent, { writable: true });
      return {
        ...makeProviderMaintenanceCapabilities({
          ...fx,
          updateExecutable: resolvedCommandPath,
          updateArgs: ["upgrade"],
          updateLockKey: `fx:${realCommandPath}`,
          platform,
          latestVersion: null,
        }),
        releaseChannel: "fx-stable",
        requireVerifiedLatestVersion: true as const,
      };
    },
    Effect.orElseSucceed(() => noChannel),
  ),
};

/** Cache ownership separately from the stable channel, and recheck both under the update lock. */
export const makeFxMaintenance = Effect.fn("makeFxMaintenance")(function* (options: {
  readonly binaryPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly checksEnabled: Effect.Effect<boolean>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const client = yield* HttpClient.HttpClient;
  const manifest = yield* Effect.serviceOption(ModelManifest);
  const platform = yield* HostProcessPlatform;
  const arch = yield* HostProcessArchitecture;
  const uid = yield* HostProcessUserId;
  // Releases after 0.0.13 need macOS 15. The upstream updater doesn't check.
  const supported =
    (arch === "x64" || arch === "arm64") &&
    (platform === "linux" ||
      (platform === "darwin" && Number((yield* FxKernelRelease).split(".")[0]) >= 24));
  const owner = yield* makeCachedProviderMaintenanceResolution(
    resolveProviderMaintenanceCapabilitiesEffect(resolveOwner, options).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcessPlatform, platform),
      Effect.provideService(HostProcessUserId, uid),
    ),
  );
  const read = yield* makeReleaseLookup(
    fetchLatestFxVersion().pipe(Effect.provideService(HttpClient.HttpClient, client)),
  );
  let brew: { commandPath: string; read: typeof read } | undefined;
  return Effect.fn("FxMaintenance.resolve")(function* (request?: {
    readonly fresh?: boolean;
    readonly checkLatest?: boolean;
  }) {
    if (!supported || !(yield* options.checksEnabled)) return noChannel;
    const capabilities = yield* owner(request);
    // The session gate needs only the local installation ID. Never initiate a
    // network request or drop that ID just because release verification failed.
    if ((!request?.checkLatest && !request?.fresh) || !capabilities.releaseChannel)
      return capabilities;
    let lookup = read;
    if (capabilities.releaseChannel === "homebrew:fx-agent") {
      if (!capabilities.commandPath) return noChannel;
      if (brew?.commandPath !== capabilities.commandPath) {
        brew = {
          commandPath: capabilities.commandPath,
          read: yield* makeReleaseLookup(
            readBrewRelease(capabilities).pipe(
              Effect.provideService(Path.Path, path),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            ),
          ),
        };
      }
      lookup = brew.read;
    }
    const latestVersion = yield* lookup(request?.fresh);
    if (!(yield* options.checksEnabled)) return noChannel;
    if (!latestVersion) return capabilities;
    const policy = Option.isSome(manifest)
      ? (yield* manifest.value.current).compatibility
      : undefined;
    const recommendation =
      resolveProviderCompatibility(policy, FX_DRIVER_KIND, latestVersion) ??
      resolveProviderCompatibility(
        BUNDLED_MODEL_MANIFEST.compatibility,
        FX_DRIVER_KIND,
        latestVersion,
      );
    return recommendation?.status === "supported"
      ? { ...capabilities, latestVersion }
      : capabilities;
  });
});
