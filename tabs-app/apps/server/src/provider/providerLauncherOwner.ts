// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import type { ProviderDriverKind } from "@tabs/contracts";
import { resolveCommandPath } from "@tabs/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/unstable/process";
import { installerEnvironment, providerUpdateEnvironment } from "./providerInstallationIdentity.ts";
import { installerProbe, stableRelease } from "./providerInstallerProbe.ts";
import type {
  ProviderMaintenanceCapabilities,
  ProviderMaintenanceResolutionContext as Resolution,
} from "./providerMaintenance.modern.ts";
import { makeReleaseLookup } from "./providerReleaseLookup.ts";

const slash = (value: string) => value.replaceAll("\\", "/").replace(/\/+$/u, "");
const readSmall = Effect.fn("providerLauncherOwner.readSmall")(
  function* (file: string) {
    const fs = yield* FileSystem.FileSystem;
    const stat = yield* fs.stat(file);
    if (stat.type !== "File" || Number(stat.size) > 64 * 1024) return "";
    return yield* fs.readFileString(file);
  },
  Effect.orElseSucceed(() => ""),
);

const decodeVp = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      shimMode: Schema.optional(Schema.String),
    }),
  ),
);

/** Follow only the two known PATH dispatchers. Detect cycles and never execute a wrapper to inspect it. */
export const followProviderLauncher = Effect.fn("followProviderLauncher")(function* (
  input: Resolution,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let context = input;
  const win = context.platform === "win32";
  const key = (s: string) => (win ? slash(s).toLowerCase() : slash(s));
  const seen = new Set<string>();
  for (let depth = 0; depth < 6; depth++) {
    const launcher = context.resolvedCommandPath;
    const dir = path.dirname(launcher);
    const root = path.dirname(dir);
    const normal = slash(dir);
    if (seen.has(key(dir))) return null;
    seen.add(key(dir));
    let follow = normal.endsWith("/omarchy/agent-accounts/bin");
    const customXdg =
      context.env.XDG_DATA_HOME &&
      key(root) === key(path.join(context.env.XDG_DATA_HOME, "vite-plus"));
    const local =
      context.env.LOCALAPPDATA &&
      key(root) === key(path.join(context.env.LOCALAPPDATA, "vite-plus"));
    if (
      /\/(?:\.vite-plus|\.local\/share\/vite-plus|appdata\/local\/vite-plus)\/bin$/iu.test(
        normal,
      ) ||
      ((customXdg || local) && path.basename(dir) === "bin") ||
      (context.env.VP_HOME && key(dir) === key(path.join(context.env.VP_HOME, "bin")))
    ) {
      const home = slash(root).match(/^(.*)\/\.local\/share\/vite-plus$/u)?.[1];
      const configHome = context.env.XDG_CONFIG_HOME || (home && path.join(home, ".config"));
      const configs = [
        ...(configHome && (customXdg || home) && !context.env.VP_HOME
          ? [path.join(configHome, "vite-plus", "config.json")]
          : []),
        path.join(root, "config.json"),
      ];
      for (const config of configs) {
        if (!(yield* fs.exists(config).pipe(Effect.orElseSucceed(() => false)))) continue;
        const parsed = Option.getOrUndefined(decodeVp(yield* readSmall(config)));
        if (!parsed) return null;
        follow = parsed.shimMode === "system_first";
        break;
      }
    }
    if (!follow) return context;
    const delimiter = win ? ";" : ":";
    const env = Object.fromEntries(
      Object.entries(context.env).map(([name, value]) => [
        name,
        name.toUpperCase() === "PATH" && value
          ? value
              .split(delimiter)
              .filter((p) => !seen.has(key(p.trim().replace(/^"|"$/gu, ""))))
              .join(delimiter)
          : value,
      ]),
    );
    const command = path.basename(launcher).replace(/\.(?:cmd|bat|ps1|exe)$/iu, "");
    const next = yield* resolveCommandPath(command, { env }).pipe(Effect.orElseSucceed(() => null));
    if (!next || !path.isAbsolute(next)) return null;
    const real = yield* fs.realPath(next).pipe(Effect.orElseSucceed(() => null));
    if (!real) return null;
    context = { ...input, resolvedCommandPath: next, realCommandPath: real, env };
  }
  return null;
});

const MiseInstall = Schema.Struct({
  install_path: Schema.String,
  requested_version: Schema.optional(Schema.NullOr(Schema.String)),
  active: Schema.optional(Schema.Boolean),
});
const decodeInstallations = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Array(MiseInstall))),
);
const decodeSingleTool = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(MiseInstall)),
);
const miseSetting =
  /^MISE_(?:(?:SYSTEM_)?(?:DATA|INSTALLS|SHIMS|CONFIG)_DIR|INSTALL_STORE_DIR|GLOBAL_CONFIG_FILE|CONFIG_FILE)$/u;
const under = (path: string, dir: string) => slash(path).startsWith(slash(dir) + "/");

function misePath(file: string, env: NodeJS.ProcessEnv) {
  const p = slash(file);
  if (/\/\.?mise\/(?:shims|command-wrappers|(?:installs|i)\/(?!node\/))/iu.test(p)) return true;
  for (const [name, value] of Object.entries(env)) {
    if (!value || !miseSetting.test(name)) continue;
    const root = slash(value);
    if (name.endsWith("DATA_DIR")) {
      if (under(p, root + "/shims") || under(p, root + "/command-wrappers")) return true;
      if (
        ["installs", "i"].some(
          (d) => under(p, root + "/" + d) && !under(p, root + "/" + d + "/node"),
        )
      )
        return true;
    } else if (name.endsWith("_DIR") && under(p, root) && !under(p, root + "/node")) return true;
  }
  return false;
}

type Owner = { readonly provider: ProviderDriverKind; readonly packageName: string | null };
export type MiseProviderTool = { readonly tool: string; readonly upgrade?: boolean };

/** Only an active, unpinned tool addressed through its moving launcher is safe to upgrade. */
export const resolveMiseOwner = Effect.fn("resolveMiseOwner")(function* (
  owner: Owner,
  mise: MiseProviderTool | undefined,
  context: Resolution,
): Effect.fn.Return<
  ProviderMaintenanceCapabilities | null,
  never,
  Path.Path | FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { realCommandPath: real, resolvedCommandPath: launcher, env } = context;
  const manual = { ...owner, update: null };
  const shim = /(?:^|\/)mise(?:\.exe)?$/iu.test(slash(real));
  const known = shim || misePath(launcher, env) || misePath(real, env);
  if (!known) {
    const script = yield* readSmall(real);
    return script.startsWith("#!") && /\bmise\s+(?:x|exec|use|run|which)\b/u.test(script)
      ? manual
      : null;
  }
  if (!mise || mise.upgrade === false || context.platform === "win32") return manual;
  const tool = mise.tool;
  if (!/^[\w][\w.+-]*$/u.test(tool) || path.basename(launcher) !== tool) return manual;
  // An explicitly pinned path must never be removed out from under a running instance.
  if (!shim && !slash(launcher).includes("/latest/")) return manual;
  const selected = yield* resolveCommandPath("mise", { env }).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (!selected || !path.isAbsolute(selected)) return manual;
  const manager = yield* fs.realPath(selected).pipe(Effect.orElseSucceed(() => null));
  if (!manager || (shim && manager !== real)) return manual;
  const settings = Object.fromEntries(
    Object.entries(env).filter(([k, v]) => v && miseSetting.test(k) && path.isAbsolute(v)),
  );
  const updateEnv = providerUpdateEnvironment(
    {},
    { ...installerEnvironment(env), ...settings },
    "mise",
  );
  const offline = { ...updateEnv, MISE_OFFLINE: "1", MISE_AUTO_INSTALL: "0" };
  const which = yield* installerProbe(selected, ["which", tool], offline);
  if (!which || !path.isAbsolute(which)) return manual;
  const binary = yield* fs.realPath(which).pipe(Effect.orElseSucceed(() => null));
  if (!binary || (!shim && real !== binary)) return manual;
  const list = yield* installerProbe(selected, ["ls", "--json", "--installed", tool], offline);
  const single = Option.getOrUndefined(decodeSingleTool(list));
  const mapping = Option.getOrUndefined(decodeInstallations(list));
  const installed =
    single ?? (mapping && Object.keys(mapping).length === 1 ? mapping[tool] : undefined);
  const active = installed?.filter((i) => i.active === true && i.requested_version === "latest");
  const install = active?.[0];
  if (active?.length !== 1 || !install || !path.isAbsolute(install.install_path)) return manual;
  const root = yield* fs.realPath(install.install_path).pipe(Effect.orElseSucceed(() => null));
  if (!root || !under(binary, root)) return manual;
  const latestLink = path.join(path.dirname(install.install_path), "latest");
  if (
    !shim &&
    !under(launcher, latestLink) &&
    !under(launcher, path.join(path.dirname(root), "latest"))
  )
    return manual;
  const all = Option.getOrUndefined(
    decodeInstallations(yield* installerProbe(selected, ["ls", "--json", "--installed"], offline)),
  );
  if (!all) return manual;
  const aliases = Object.entries(all).filter(([, installs]) =>
    installs.some((i) => i.install_path === install.install_path),
  );
  // Only permit known backend identifiers, never arbitrary text from a tool listing.
  const alias = aliases[0]?.[0];
  if (
    aliases.length !== 1 ||
    !(alias === tool || (owner.packageName && alias === "npm:" + owner.packageName))
  )
    return manual;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lookupLatestVersion = yield* makeReleaseLookup(
    installerProbe(selected, ["latest", tool], updateEnv).pipe(
      Effect.map(stableRelease),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );
  return {
    ...owner,
    commandPath: path.join(path.dirname(root), "latest", path.relative(root, binary)),
    latestVersion: null,
    lookupLatestVersion,
    requireVerifiedLatestVersion: true,
    releaseChannel: "mise:" + alias,
    update: {
      executable: selected,
      command: "mise upgrade " + alias,
      args: ["upgrade", alias],
      lockKey: "mise",
      env: updateEnv,
    },
  };
});

/** Applications managed by the operating system never acquire a generic native updater. */
export const systemPackageOwner = Effect.fn("systemPackageOwner")(function* (
  owner: Owner,
  context: Resolution,
): Effect.fn.Return<
  ProviderMaintenanceCapabilities | null,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const files = [context.resolvedCommandPath, context.realCommandPath];
  const manual = { ...owner, update: null, latestVersion: null };
  if (context.platform === "win32") {
    const root = context.env.ChocolateyInstall;
    if (files.some((f) => /\/winget\/(?:links|packages)\//iu.test(slash(f)))) return manual;
    if (
      files.some(
        (f) =>
          /\/chocolatey\/(?:bin|lib)\//iu.test(slash(f)) ||
          (root && under(f.toLowerCase(), root.toLowerCase())),
      )
    ) {
      if (owner.provider !== "claudeAgent") return manual;
      const env = installerEnvironment(context.env);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const choco = yield* resolveCommandPath("choco", { env }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!choco) return manual;
      const lookupLatestVersion = yield* makeReleaseLookup(
        installerProbe(choco, ["search", "claude-code", "--exact", "--limit-output"], env).pipe(
          Effect.map((output) => stableRelease(output?.match(/^claude-code\|([^\r\n]+)$/imu)?.[1])),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      );
      return { ...manual, manualCommand: "choco upgrade claude-code", lookupLatestVersion };
    }
    return null;
  }
  if (
    files.some(
      (f) =>
        /^\/(?:nix\/store|gnu\/store|opt\/local)\//u.test(f) ||
        /\/(?:\.asdf\/shims|\.nix-profile)\//u.test(f),
    )
  )
    return manual;
  if (context.platform !== "darwin") return null;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // MacPorts also supports custom prefixes. Its on-disk registry proves a prefix
  // without invoking an arbitrary bin/port found above a project-local wrapper.
  const seen = new Set<string>();
  for (const file of files) {
    for (
      let dir = path.dirname(file);
      dir !== path.dirname(dir) && !seen.has(dir);
      dir = path.dirname(dir)
    ) {
      seen.add(dir);
      if (
        yield* fs
          .exists(path.join(dir, "var", "macports", "registry", "registry.db"))
          .pipe(Effect.orElseSucceed(() => false))
      )
        return manual;
    }
  }
  return null;
});
