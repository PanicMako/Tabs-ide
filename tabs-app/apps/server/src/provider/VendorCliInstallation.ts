// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { ProviderDriverKind, type ProviderInstallState } from "@tabs/contracts";
import { HostProcessHomeDirectory, HostProcessPlatform } from "@tabs/shared/hostProcess";
import {
  CommandResolutionCache,
  resolveCommandPath,
  resolveSpawnCommand,
} from "@tabs/shared/shell";
import {
  type VendorCliInstallDriver,
  vendorCliBinary,
  vendorCliInstallCommand,
} from "@tabs/shared/vendorCliInstall";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import { installerEnvironment } from "./providerInstallationIdentity.ts";

export class VendorCliInstallationError extends Schema.TaggedError<VendorCliInstallationError>()(
  "VendorCliInstallationError",
  {
    driver: Schema.String,
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}

/** The CLI a finished install left on PATH. */
export interface VendorCliExecutable {
  readonly executablePath: string;
  readonly version: string | null;
}

/** Another installer that takes over when the vendor script fails, as Antigravity's managed runtime does. */
export interface VendorCliFallback {
  readonly start: Effect.Effect<ProviderInstallState, { readonly detail: string }>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly cancel: (operationId: string) => Effect.Effect<unknown, { readonly detail: string }>;
}

export interface VendorCliInstallInput {
  readonly driver: VendorCliInstallDriver;
  /** The provider instance's environment, with the vendor install folders on PATH. */
  readonly env: NodeJS.ProcessEnv;
  /** Finds a usable CLI, or fails. It runs before the script too, so a usable CLI is never reinstalled. */
  readonly verify?: Effect.Effect<VendorCliExecutable, VendorCliInstallationError>;
  readonly fallback?: VendorCliFallback;
}

export class VendorCliInstallation extends Context.Service<
  VendorCliInstallation,
  {
    readonly start: (
      input: VendorCliInstallInput,
    ) => Effect.Effect<ProviderInstallState, VendorCliInstallationError>;
    readonly cancel: (
      driver: VendorCliInstallDriver,
      operationId: string,
    ) => Effect.Effect<ProviderInstallState, VendorCliInstallationError>;
    readonly state: (driver: VendorCliInstallDriver) => Effect.Effect<ProviderInstallState>;
    readonly changes: (driver: VendorCliInstallDriver) => Stream.Stream<ProviderInstallState>;
  }
>()("tabs/provider/VendorCliInstallation") {}

const DISPLAY_NAMES: Record<VendorCliInstallDriver, string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};
const SCRIPT_TIMEOUT = "15 minutes";
const VERSION_TIMEOUT = "30 seconds";
const VERSION_PATTERN = /(?:^|[\s(])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,64})?)(?=[\s)]|$)/u;

const isTerminal = (state: ProviderInstallState) =>
  state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled";
// The fallback fields a client acts on; a change to any of them makes a finished operation stale.
const FALLBACK_SHOWN_FIELDS = [
  "operationId",
  "phase",
  "version",
  "installedVersion",
  "canRemove",
] as const;
const sameEnvironment = (left: NodeJS.ProcessEnv, right: NodeJS.ProcessEnv) => {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
};

export interface VendorCliInstallationOptions {
  /** The program that runs a vendor command. Tests replace it; the server runs the vendor's script. */
  readonly scriptCommand?: (
    driver: VendorCliInstallDriver,
    platform: NodeJS.Platform,
  ) => { readonly command: string; readonly args: ReadonlyArray<string> };
}

function defaultScriptCommand(driver: VendorCliInstallDriver, platform: NodeJS.Platform) {
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        vendorCliInstallCommand(driver, "windows"),
      ],
    };
  }
  return {
    command: "/bin/sh",
    args: ["-c", vendorCliInstallCommand(driver, platform === "darwin" ? "darwin" : "linux")],
  };
}

export const make = Effect.fn("VendorCliInstallation.make")(function* (
  options: VendorCliInstallationOptions = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* Crypto.Crypto;
  const platform = yield* HostProcessPlatform;
  const home = yield* HostProcessHomeDirectory;
  const serviceScope = yield* Effect.scope;
  const scriptCommand = options.scriptCommand ?? defaultScriptCommand;
  const gate = yield* Semaphore.make(1);

  const idle = (driver: VendorCliInstallDriver): ProviderInstallState => ({
    driver: ProviderDriverKind.make(driver),
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
  });
  const states = {
    claudeAgent: yield* SubscriptionRef.make(idle("claudeAgent")),
    codex: yield* SubscriptionRef.make(idle("codex")),
    antigravity: yield* SubscriptionRef.make(idle("antigravity")),
  } satisfies Record<VendorCliInstallDriver, SubscriptionRef.SubscriptionRef<ProviderInstallState>>;
  // The one install running per driver. While it runs, its operation is the driver's state.
  const running = new Map<
    VendorCliInstallDriver,
    { operationId: string; env: NodeJS.ProcessEnv; hasFallback: boolean; fiber: Fiber.Fiber<void> }
  >();
  // Watches the fallback after an operation that had one, so a later change to it supersedes the result.
  const followers = new Map<VendorCliInstallDriver, Fiber.Fiber<void>>();

  const failure = (driver: VendorCliInstallDriver, operation: string, detail: string) =>
    new VendorCliInstallationError({ driver, operation, detail });

  /** Default check: the CLI resolves by name on the instance's PATH and prints a version. */
  const probeBinary = Effect.fn("VendorCliInstallation.probeBinary")(function* (
    driver: VendorCliInstallDriver,
    env: NodeJS.ProcessEnv,
  ) {
    const name = DISPLAY_NAMES[driver];
    const missing = () =>
      failure(driver, "verify", `The ${name} installer finished, but Tabs cannot find the CLI.`);
    const executablePath = yield* resolveCommandPath(vendorCliBinary(driver), { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcessPlatform, platform),
      Effect.mapError(missing),
    );
    const spawn = yield* resolveSpawnCommand(executablePath, ["--version"], { env }).pipe(
      Effect.provideService(HostProcessPlatform, platform),
    );
    const output = yield* Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(spawn.command, spawn.args, {
          env,
          extendEnv: false,
          shell: spawn.shell,
          stdin: "ignore",
          cwd: home,
          forceKillAfter: "2 seconds",
        }),
      );
      const [text, exitCode] = yield* Effect.all(
        [collectUint8StreamText({ stream: child.all, maxBytes: 4_096 }), child.exitCode],
        { concurrency: "unbounded" },
      );
      return Number(exitCode) === 0 ? text.text : null;
    }).pipe(
      Effect.scoped,
      Effect.orElseSucceed(() => null),
    );
    const version = output && VERSION_PATTERN.exec(output)?.[1];
    if (!version) {
      return yield* failure(driver, "verify", `The ${name} CLI did not report a usable version.`);
    }
    return { executablePath, version } satisfies VendorCliExecutable;
  });

  /**
   * Only the exit code crosses the process boundary. Output can include proxy credentials
   * and download URLs, and installation status reaches every subscriber.
   */
  const runScript = Effect.fn("VendorCliInstallation.runScript")(function* (
    driver: VendorCliInstallDriver,
    env: NodeJS.ProcessEnv,
  ) {
    const script = scriptCommand(driver, platform);
    return yield* Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(script.command, script.args, {
          env,
          extendEnv: false,
          // No TTY and no input: a script that asks a question reads end-of-file and stops.
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          cwd: home,
          // Closing the scope (cancel, timeout, shutdown) stops the script's whole process group.
          forceKillAfter: "5 seconds",
        }),
      );
      return Number(yield* child.exitCode);
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: SCRIPT_TIMEOUT,
        orElse: () =>
          Effect.fail(
            failure(
              driver,
              "install",
              `The ${DISPLAY_NAMES[driver]} installer took too long and was stopped.`,
            ),
          ),
      }),
      Effect.mapError((cause) =>
        cause._tag === "VendorCliInstallationError"
          ? cause
          : failure(driver, "install", `Could not run the ${DISPLAY_NAMES[driver]} installer.`),
      ),
    );
  });

  const start = Effect.fn("VendorCliInstallation.start")(function* ({
    driver,
    env: accountEnv,
    verify: customProbe,
    fallback,
  }: VendorCliInstallInput) {
    const state = states[driver];
    const name = DISPLAY_NAMES[driver];
    // Do not keep account credentials in the operation or pass hooks to the vendor's shell.
    const env = installerEnvironment(accountEnv);
    // Ignore cached misses on an explicit request, including after a manual installation.
    const verify = Effect.suspend(() =>
      (customProbe ?? probeBinary(driver, env)).pipe(
        Effect.provideService(CommandResolutionCache, new Map()),
      ),
    ).pipe(
      Effect.timeoutOrElse({
        duration: VERSION_TIMEOUT,
        orElse: () =>
          Effect.fail(failure(driver, "verify", `The ${name} version check timed out.`)),
      }),
    );
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const active = running.get(driver);
        const current = yield* SubscriptionRef.get(state);
        // A published result frees the driver; the old fiber only has bookkeeping left.
        if (active !== undefined && !isTerminal(current)) {
          // Each environment verifies on its own PATH, so another one cannot share this result.
          if (!sameEnvironment(active.env, env) || active.hasFallback !== Boolean(fallback)) {
            return yield* failure(
              driver,
              "install",
              `Another ${name} install is running on this computer. Try again when it finishes.`,
            );
          }
          return current;
        }
        const operationId = yield* random.randomUUIDv4.pipe(
          Effect.mapError(() => failure(driver, "install", "Could not start the installation.")),
        );
        const update = (patch: Partial<ProviderInstallState>) =>
          SubscriptionRef.update(state, (value) =>
            value.operationId === operationId ? { ...value, ...patch } : value,
          );
        // The fallback state this operation's result covers; any later change to it makes the
        // result stale. Read before each terminal state is published, so no change is missed.
        let fallbackSeen: ProviderInstallState | undefined;
        const settle = Effect.fnUntraced(function* (patch: Partial<ProviderInstallState>) {
          if (fallback) fallbackSeen = yield* fallback.state;
          yield* update(patch);
        });
        const succeed = (executable: VendorCliExecutable) =>
          settle({
            phase: "succeeded",
            source: "local",
            executablePath: executable.executablePath,
            installedVersion: executable.version,
            version: executable.version,
            message: null,
          });
        const next: ProviderInstallState = {
          ...idle(driver),
          operationId,
          phase: "verifying",
          message: `Checking for ${name}.`,
        };
        const stale = followers.get(driver);
        followers.delete(driver);
        if (stale !== undefined) yield* Fiber.interrupt(stale);
        yield* SubscriptionRef.set(state, next);

        // Mirrors the fallback's own operation into this one, so clients follow one operation id.
        const runFallback = Effect.fnUntraced(function* (fallback: VendorCliFallback) {
          const mirror = (value: ProviderInstallState) => {
            fallbackSeen = value;
            return update({
              phase: value.phase,
              downloadedBytes: value.downloadedBytes,
              totalBytes: value.totalBytes,
              version: value.version,
              installedVersion: value.installedVersion,
              executablePath: value.executablePath ?? null,
              source: value.source ?? null,
              canRemove: value.canRemove,
              message: value.message,
            });
          };
          // Once the fallback has an operation, a cancel of this one always cancels it too.
          yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              // Uninterruptible: the fallback forks its work before it returns the id cancel needs.
              const started = yield* fallback.start.pipe(
                Effect.mapError((error) => failure(driver, "install", error.detail)),
              );
              const fallbackId = started.operationId;
              yield* mirror(started);
              if (isTerminal(started)) return;
              const replaced = () =>
                failure(driver, "install", "The managed installation was interrupted. Try again.");
              if (fallbackId === null) return yield* replaced();
              yield* restore(
                fallback.changes.pipe(
                  Stream.takeUntil(
                    (value) => value.operationId !== fallbackId || isTerminal(value),
                  ),
                  Stream.filter((value) => value.operationId === fallbackId),
                  Stream.runForEach(mirror),
                ),
              ).pipe(Effect.onInterrupt(() => fallback.cancel(fallbackId).pipe(Effect.ignore)));
              if (!fallbackSeen || !isTerminal(fallbackSeen)) return yield* replaced();
            }),
          );
        });

        // Once the fallback state changes (a new operation, a remove, an update check), this
        // result is stale; going idle shows the fallback's own state again.
        const followFallback = Effect.fnUntraced(function* (
          fallback: VendorCliFallback,
          seen: ProviderInstallState,
        ) {
          const changed = yield* fallback.changes.pipe(
            Stream.filter((value) => FALLBACK_SHOWN_FIELDS.some((key) => value[key] !== seen[key])),
            Stream.runHead,
          );
          if (Option.isNone(changed)) return;
          yield* SubscriptionRef.update(state, (value) =>
            value.operationId === operationId ? idle(driver) : value,
          );
        });

        const run = Effect.gen(function* () {
          const existing = yield* verify.pipe(Effect.option);
          if (Option.isSome(existing)) return yield* succeed(existing.value);
          yield* update({ phase: "downloading", message: `Running the ${name} installer.` });
          const script = yield* runScript(driver, env).pipe(Effect.result);
          const scriptFailure =
            script._tag === "Failure"
              ? script.failure
              : script.success !== 0
                ? failure(
                    driver,
                    "install",
                    `The ${name} installer failed (exit code ${script.success}).`,
                  )
                : undefined;
          if (scriptFailure === undefined) {
            // Lookups remember a missing command for a while; the CLI exists now.
            (yield* CommandResolutionCache).clear();
            yield* update({ phase: "verifying", message: `Checking the new ${name} CLI.` });
            const installed = yield* verify.pipe(Effect.result);
            if (installed._tag === "Success") return yield* succeed(installed.success);
            if (!fallback) return yield* installed.failure;
          } else if (!fallback) {
            return yield* scriptFailure;
          }
          yield* runFallback(fallback);
        });

        // Uninterruptible outside `run`, so the bookkeeping always finishes.
        const fiber = yield* Effect.forkIn(
          Effect.interruptible(run).pipe(
            Effect.onError((cause) =>
              settle(
                Cause.hasInterruptsOnly(cause)
                  ? { phase: "cancelled", message: "Installation cancelled." }
                  : {
                      phase: "failed",
                      message: Option.match(Cause.findErrorOption(cause), {
                        onNone: () => `Could not install ${name}.`,
                        onSome: (error) => error.detail,
                      }),
                    },
              ),
            ),
            Effect.ignoreCause,
            Effect.ensuring(
              Effect.gen(function* () {
                const current = yield* SubscriptionRef.get(state);
                if (fallback && current.operationId === operationId) {
                  const seen = fallbackSeen ?? (yield* fallback.state);
                  const follower = yield* Effect.forkIn(
                    followFallback(fallback, seen),
                    serviceScope,
                  );
                  followers.set(driver, follower);
                }
              }),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (running.get(driver)?.operationId === operationId) running.delete(driver);
              }),
            ),
          ),
          serviceScope,
          { uninterruptible: true },
        );
        running.set(driver, { operationId, env, hasFallback: Boolean(fallback), fiber });
        return next;
      }).pipe(Effect.uninterruptible),
    );
  });

  const cancel = Effect.fn("VendorCliInstallation.cancel")(function* (
    driver: VendorCliInstallDriver,
    operationId: string,
  ) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const state = states[driver];
        const current = yield* SubscriptionRef.get(state);
        if (current.operationId !== operationId) {
          return yield* failure(
            driver,
            "cancel",
            "This installation is no longer current. Refresh its status before cancelling.",
          );
        }
        const active = running.get(driver);
        if (active?.operationId === operationId && !isTerminal(current)) {
          yield* Fiber.interrupt(active.fiber);
        }
        return yield* SubscriptionRef.get(state);
      }),
    );
  });

  return VendorCliInstallation.of({
    start,
    cancel,
    state: Effect.fn("VendorCliInstallation.state")(function* (driver) {
      return yield* SubscriptionRef.get(states[driver]);
    }),
    changes: (driver) => SubscriptionRef.changes(states[driver]),
  });
});

export const layer = Layer.effect(VendorCliInstallation, make());
