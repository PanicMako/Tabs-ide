import { randomUUID } from "node:crypto";
import type { ManagedPolicyDocument } from "@tabs/contracts";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Argument, Command, Flag } from "effect/unstable/cli";
import { UserError } from "effect/unstable/cli/CliError";

import { deriveServerPaths } from "../config.ts";
import { expandHomePath, resolveBaseDir } from "../os-jank.ts";
import { checkFile, fromDocument, load } from "../policy/ManagedPolicy.ts";
import { listManageableSettings } from "../policy/managedSettings.ts";
import { macosProfile, windowsAdml, windowsAdmx } from "../policy/policyTemplates.ts";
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
    ...(document.limits?.providers?.allowedDrivers === undefined
      ? []
      : [
          `limits.providers.allowedDrivers = ${JSON.stringify(document.limits.providers.allowedDrivers)}`,
        ]),
    ...Object.entries(document.limits?.providers?.instances ?? {}).map(([driver, pin]) => {
      const { locked, ...fields } = pin;
      return `limits.providers.instances.${driver} (${locked ? "locked" : "default"}): ${Object.keys(fields).join(", ")}`;
    }),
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

const samplePolicy = {
  schemaVersion: 1,
  organization: "Example Corp",
  settings: { enableAgentBrowserAccess: { value: false, locked: true } },
  limits: { maxRuntimeMode: "auto-accept-edits" },
} satisfies ManagedPolicyDocument;

const templates = Command.make("templates", {
  directory: Argument.string("directory").pipe(
    Argument.withDescription("Directory to write the templates to."),
  ),
  policy: Flag.string("policy").pipe(
    Flag.withDescription("Policy JSON for the macOS profile. Defaults to a sample."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Write Windows Group Policy templates and a macOS configuration profile without overwriting files.",
  ),
  Command.withHandler(
    Effect.fnUntraced(function* ({ directory, policy }) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { installed } = Option.isSome(policy)
        ? yield* checkFile(yield* expandHomePath(policy.value))
        : yield* fromDocument("sample policy", samplePolicy);
      const profile = macosProfile(installed.document, {
        profile: randomUUID(),
        payload: randomUUID(),
      });
      if ("reason" in profile) {
        return yield* new UserError({ cause: profile.reason });
      }

      const output = yield* expandHomePath(directory);
      const files = [
        [path.join(output, "windows", "tabs.admx"), windowsAdmx()],
        [path.join(output, "windows", "en-US", "tabs.adml"), windowsAdml()],
        [path.join(output, "macos", "tabs.mobileconfig"), profile.profile],
      ] as const;
      const created: string[] = [];
      const encoder = new TextEncoder();
      yield* Effect.gen(function* () {
        for (const [file] of files) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        }
        for (const [file, contents] of files) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              // Register ownership before interruption can run the rollback.
              const handle = yield* Effect.gen(function* () {
                const handle = yield* fs.open(file, { flag: "wx" }).pipe(
                  Effect.catchReason(
                    "PlatformError",
                    "AlreadyExists",
                    (_, cause) =>
                      new UserError({
                        cause,
                        userMessage: `Template already exists at ${file}.`,
                      }),
                  ),
                );
                created.push(file);
                return handle;
              }).pipe(Effect.uninterruptible);
              yield* handle.writeAll(encoder.encode(contents));
            }),
          );
        }
      }).pipe(
        Effect.onError(() =>
          Effect.forEach(
            created,
            (file) => fs.remove(file, { force: true }).pipe(Effect.ignore({ log: true })),
            { discard: true },
          ),
        ),
      );
      for (const [file] of files) yield* Console.log(file);
    }),
  ),
);

export const policyCommand = Command.make("policy").pipe(
  Command.withDescription("Inspect machine-managed Tabs settings."),
  Command.withSubcommands([show, check, settings, templates]),
);
