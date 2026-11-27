import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Argument, Command } from "effect/unstable/cli";

import { deriveServerPaths } from "../config.ts";
import { expandHomePath, resolveBaseDir } from "../os-jank.ts";
import { checkFile, load } from "../policy/ManagedPolicy.ts";
import { listManageableSettings } from "../policy/managedSettings.ts";
import * as ProcessRunner from "../processRunner.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { authLocationFlags } from "./config.ts";

function describe(policy: Effect.Success<typeof load>) {
  if (policy.installed === undefined) return "No machine policy is installed.";
  const { source, document, fingerprint } = policy.installed;
  return [
    `Managed by ${JSON.stringify(document.organization)} at ${JSON.stringify(source)}.`,
    `Fingerprint ${fingerprint}`,
    ...(document.supportUrl === undefined
      ? []
      : [`Support ${JSON.stringify(document.supportUrl)}`]),
    ...Object.entries(document.settings ?? {}).map(
      ([path, setting]) =>
        `${path} = ${JSON.stringify(setting.value)} (${setting.locked ? "locked" : "default"})`,
    ),
    ...(document.limits?.maxRuntimeMode === undefined
      ? []
      : [`limits.maxRuntimeMode = ${JSON.stringify(document.limits.maxRuntimeMode)}`]),
  ].join("\n");
}

const describeRunning = Effect.fnUntraced(function* (
  statePath: string,
  fingerprint: string | null,
) {
  const state = yield* readPersistedServerRuntimeState(statePath);
  if (Option.isNone(state) || state.value.pid <= 0 || !isProcessAlive(state.value.pid)) {
    return "No Tabs server is running from this data directory.";
  }
  const server = `The running Tabs server (PID ${state.value.pid})`;
  const loaded = state.value.managedPolicyFingerprint;
  if (loaded === undefined) {
    return `${server} does not report a policy fingerprint. Restart it to apply the installed policy.`;
  }
  if (loaded !== fingerprint) {
    return `${server} loaded a different policy state. Restart it to apply the installed policy.`;
  }
  return loaded === null ? `${server} is unmanaged.` : `${server} loaded this policy.`;
});

const show = Command.make("show", authLocationFlags).pipe(
  Command.withDescription(
    "Show the installed machine policy and whether the running server loaded it.",
  ),
  Command.withHandler(
    Effect.fnUntraced(function* ({ baseDir, devUrl }) {
      const installed = yield* load.pipe(Effect.provide(ProcessRunner.layer));
      yield* Console.log(describe(installed));
      const envHome = yield* Config.string("T3CODE_HOME").pipe(
        Config.option,
        Config.map(Option.filter((value) => value.trim().length > 0)),
      );
      const configuredBase = Option.orElse(baseDir, () => envHome);
      const root = yield* resolveBaseDir(Option.getOrUndefined(configuredBase));
      const configuredDevUrl = yield* Config.url("VITE_DEV_SERVER_URL").pipe(Config.option);
      const paths = yield* deriveServerPaths(
        root,
        Option.getOrUndefined(Option.orElse(devUrl, () => configuredDevUrl)),
        { baseDirIsExplicit: Option.isSome(configuredBase) },
      );
      yield* Console.log(
        yield* describeRunning(
          paths.serverRuntimeStatePath,
          installed.installed?.fingerprint ?? null,
        ),
      );
    }),
  ),
);

const check = Command.make("check", {
  file: Argument.string("file").pipe(Argument.withDescription("Policy JSON file to validate.")),
}).pipe(
  Command.withDescription("Validate a policy file before deployment."),
  Command.withHandler(
    Effect.fnUntraced(function* ({ file }) {
      const source = yield* expandHomePath(file);
      yield* Console.log(describe(yield* checkFile(source)));
    }),
  ),
);

const settings = Command.make("settings").pipe(
  Command.withDescription("List the settings this build can manage and their built-in defaults."),
  Command.withHandler(() =>
    Console.log(
      listManageableSettings()
        .map(([path, value]) => `${path} = ${JSON.stringify(value) ?? "(no default)"}`)
        .join("\n"),
    ),
  ),
);

export const policyCommand = Command.make("policy").pipe(
  Command.withDescription("Inspect machine-managed Tabs settings."),
  Command.withSubcommands([show, check, settings]),
);
