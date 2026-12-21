// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import type { ProviderDriverKind } from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { resolveCommandPath } from "@tabs/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import { installerEnvironment } from "./providerInstallationIdentity.ts";
import { installerProbe as probe, stableRelease } from "./providerInstallerProbe.ts";
import type {
  ProviderMaintenanceCapabilities,
  ProviderMaintenanceResolutionContext,
  ProviderMaintenanceResolverServices,
} from "./providerMaintenance.modern.ts";
import { makeReleaseLookup } from "./providerReleaseLookup.ts";

export interface HomebrewOwnership {
  readonly kind: "formula" | "cask";
  readonly name: string;
  readonly prefix: string;
}

// A token is passed to brew as one argument and can also appear in a copyable
// shell command. Exclude options, path components, and shell metacharacters.
const kegPattern = /^(\/.+)\/(Cellar|Caskroom)\/([a-z0-9][a-z0-9+_.@-]*)\/([^/]+)\/.+$/iu;

export function homebrewOwnershipFromCommandPath(
  realCommandPath: string,
): HomebrewOwnership | null {
  const normalized = realCommandPath.replaceAll("\\", "/");
  if (/\p{Cc}|\/\.{1,2}(?:\/|$)|\/\//u.test(normalized)) return null;
  const match = kegPattern.exec(normalized);
  return match
    ? {
        kind: match[2]!.toLowerCase() === "cellar" ? "formula" : "cask",
        name: match[3]!,
        prefix: match[1]!,
      }
    : null;
}

const common = {
  tap: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  pinned: Schema.optional(Schema.Boolean),
};
const Formula = Schema.Struct({
  ...common,
  name: Schema.optional(Schema.String),
  versions: Schema.Struct({ stable: Schema.String }),
  installed: Schema.optional(Schema.Array(Schema.Struct({ version: Schema.String }))),
});
const Cask = Schema.Struct({
  ...common,
  token: Schema.optional(Schema.String),
  version: Schema.String,
  installed: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeInfo = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      formulae: Schema.optional(Schema.Array(Formula)),
      casks: Schema.optional(Schema.Array(Cask)),
    }),
  ),
);
const decodeFormula = Schema.decodeUnknownOption(Schema.fromJsonString(Formula));
const decodeCask = Schema.decodeUnknownOption(Schema.fromJsonString(Cask));

function releaseVersion(value: string, kind: HomebrewOwnership["kind"]) {
  return stableRelease(kind === "cask" ? value.split(",", 1)[0] : value);
}

function readInfo(json: string, owner: HomebrewOwnership) {
  const decoded = Option.getOrUndefined(decodeInfo(json));
  if (!decoded) return null;
  if (owner.kind === "formula") {
    const formula = decoded.formulae?.[0];
    if (
      decoded.formulae?.length !== 1 ||
      !formula ||
      formula.disabled ||
      formula.pinned ||
      (formula.name !== undefined && formula.name !== owner.name)
    )
      return null;
    return {
      name: formula.name,
      tap: formula.tap,
      version: releaseVersion(formula.versions.stable, owner.kind),
      installed: formula.installed?.map((entry) => entry.version),
    };
  }
  const cask = decoded.casks?.[0];
  if (
    decoded.casks?.length !== 1 ||
    !cask ||
    cask.disabled ||
    cask.pinned ||
    (cask.token !== undefined && cask.token !== owner.name)
  )
    return null;
  return {
    name: cask.token,
    tap: cask.tap,
    version: releaseVersion(cask.version, owner.kind),
    installed: cask.installed ? [cask.installed] : [],
  };
}

/** Preserve the public parser for callers with a minimal brew info payload. */
export function parseHomebrewLatestVersion(
  infoJson: string,
  ownership: HomebrewOwnership,
): string | null {
  return readInfo(infoJson, ownership)?.version ?? null;
}

// Both brew.env and the process can select a private origin or opt out. We
// never run 'brew update'. Only the two default taps have a public API here.
const privateSetting =
  /^HOMEBREW_(?:NO_AUTO_UPDATE|NO_INSTALL_FROM_API|API_DOMAIN|ARTIFACT_DOMAIN|BOTTLE_DOMAIN|BREW_GIT_REMOTE|CORE_GIT_REMOTE|AUTO_UPDATE_SECS|API_AUTO_UPDATE_SECS)$/u;
const officialTap = (owner: HomebrewOwnership) =>
  owner.kind === "formula" ? "homebrew/core" : "homebrew/cask";

const readOfficialRelease = Effect.fn("providerHomebrew.readOfficialRelease")(
  function* (owner: HomebrewOwnership) {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.get(
      `https://formulae.brew.sh/api/${owner.kind}/${encodeURIComponent(owner.name)}.json`,
    ).pipe(HttpClientRequest.setHeader("accept", "application/json"));
    const response = yield* client
      .execute(request)
      .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
    const body = yield* collectUint8StreamText({ stream: response.stream, maxBytes: 256 * 1024 });
    if (body.truncated || body.invalidUtf8) return null;
    if (owner.kind === "formula") {
      const entry = Option.getOrUndefined(decodeFormula(body.text));
      return entry &&
        entry.name === owner.name &&
        entry.tap === officialTap(owner) &&
        !entry.disabled &&
        !entry.pinned
        ? releaseVersion(entry.versions.stable, owner.kind)
        : null;
    }
    const entry = Option.getOrUndefined(decodeCask(body.text));
    return entry &&
      entry.token === owner.name &&
      entry.tap === officialTap(owner) &&
      !entry.disabled &&
      !entry.pinned
      ? releaseVersion(entry.version, owner.kind)
      : null;
  },
  Effect.timeout("4 seconds"),
  Effect.orElseSucceed(() => null),
);

const findRelease = Effect.fn("providerHomebrew.findRelease")(function* (
  owner: HomebrewOwnership,
  installed: string,
  brew: string,
  env: Record<string, string>,
  localOnly: boolean,
) {
  // 'brew config' is read-only. Do not force the opt-out on this command,
  // since we need its actual value, including any setting from brew.env.
  const config = localOnly ? null : yield* probe(brew, ["config"], env);
  const configPrefix = config?.match(/^HOMEBREW_PREFIX:[ \t]*(.+)$/mu)?.[1]?.trim();
  const local =
    !config ||
    configPrefix !== owner.prefix ||
    config.split(/\r?\n/u).some((line) => privateSetting.test(line.split(":", 1)[0]!.trim()));
  const info = yield* probe(brew, ["info", "--json=v2", owner.name], {
    ...env,
    HOMEBREW_NO_AUTO_UPDATE: "1",
    ...(local ? { HOMEBREW_NO_INSTALL_FROM_API: "1" } : {}),
  });
  const pkg = info && readInfo(info, owner);
  if (!pkg || !pkg.version || pkg.name !== owner.name || !pkg.installed?.includes(installed))
    return null;
  if (local || pkg.tap !== officialTap(owner)) return pkg.version;
  // The API can see the release before the local cache is refreshed. A
  // failed or withdrawn public release must not revive an older offer.
  return yield* readOfficialRelease(owner);
});

function isProviderPackage(
  owner: HomebrewOwnership,
  provider: ProviderDriverKind,
  packageName: string | null,
) {
  const token = owner.name.split("@", 1)[0];
  switch (provider) {
    case "claudeAgent":
      return token === "claude-code" || token === "claude";
    case "kilo":
      return token === "kilo";
    case "grok":
      return owner.kind === "cask" && owner.name === "grok-build";
    case "codex":
      return token === "codex";
    case "opencode":
      return token === "opencode" || token === "opencode-ai";
    case "fx":
      return owner.kind === "formula" && owner.name === "fx-agent";
    default:
      return token !== "mise" && (token === provider || token === packageName?.split("/").at(-1));
  }
}

/** Prefer a prefix-verified wrapper on PATH, then the keg's own brew for GUI hosts. */
export const resolveHomebrew = Effect.fn("resolveHomebrew")(function* (
  context: ProviderMaintenanceResolutionContext,
  provider: ProviderDriverKind,
  packageName: string | null,
): Effect.fn.Return<
  ProviderMaintenanceCapabilities | null,
  never,
  ProviderMaintenanceResolverServices
> {
  const manual = { provider, packageName, update: null, latestVersion: null };
  const owner = homebrewOwnershipFromCommandPath(context.realCommandPath);
  if (!owner) {
    return /\/(?:Cellar|Caskroom)\//iu.test(context.realCommandPath) ? manual : null;
  }
  if (context.platform === "win32" || !isProviderPackage(owner, provider, packageName))
    return manual;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const host = yield* HostProcessEnvironment;
  const env = installerEnvironment(context.env);
  // A caller-provided prefix cannot establish its own ownership.
  delete env.HOMEBREW_PREFIX;
  const localOnly = [host, context.env].some((source) =>
    Object.entries(source).some(([name, value]) => !!value && privateSetting.test(name)),
  );
  const configured = yield* resolveCommandPath("brew", { env }).pipe(
    Effect.orElseSucceed(() => null),
  );
  const own = path.join(owner.prefix, "bin", "brew");
  const installed = kegPattern.exec(context.realCommandPath)?.[4];
  if (!installed || !path.isAbsolute(owner.prefix)) return manual;
  for (const brew of new Set([configured, own])) {
    if (!brew || !path.isAbsolute(brew)) continue;
    const file = yield* fs.stat(brew).pipe(Effect.orElseSucceed(() => null));
    if (!file || file.type !== "File" || !(file.mode & 0o111)) continue;
    const reported = yield* probe(brew, ["--prefix"], { ...env, HOMEBREW_NO_AUTO_UPDATE: "1" });
    if (!reported || !path.isAbsolute(reported) || /\p{Cc}/u.test(reported)) continue;
    const prefix = yield* fs.realPath(reported).pipe(Effect.orElseSucceed(() => null));
    if (prefix !== owner.prefix) continue;
    const verified = { ...env, HOMEBREW_PREFIX: prefix };
    const args =
      owner.kind === "cask" ? ["upgrade", "--cask", owner.name] : ["upgrade", owner.name];
    const lookupLatestVersion = yield* makeReleaseLookup(
      findRelease(owner, installed, brew, verified, localOnly).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    );
    return {
      provider,
      packageName,
      commandPath: context.realCommandPath,
      latestVersion: null,
      requireVerifiedLatestVersion: true,
      lookupLatestVersion,
      releaseChannel: `homebrew:${owner.kind}:${owner.name}`,
      update: {
        command: ["brew", ...args].join(" "),
        executable: brew,
        args,
        lockKey: "homebrew",
        env: {
          HOMEBREW_PREFIX: prefix,
          ...(env.HOME ? { HOME: env.HOME } : {}),
          ...(env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME } : {}),
          ...(env.PATH !== undefined ? { PATH: env.PATH } : {}),
          ...(localOnly ? { HOMEBREW_NO_AUTO_UPDATE: "1" } : {}),
        },
      },
    };
  }
  // A keg-shaped path with no trustworthy brew must not fall through to the
  // native updater or to a different package manager's registry.
  return manual;
});
