// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, type ProviderInstallState } from "@tabs/contracts";
import { CommandResolutionCache, resolveCommandPath } from "@tabs/shared/shell";
import { HostProcessHomeDirectory, HostProcessPlatform } from "@tabs/shared/hostProcess";
import {
  type VendorCliInstallDriver,
  vendorCliInstallCommand,
  vendorCliInstallDirectories,
} from "@tabs/shared/vendorCliInstall";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as VendorCliInstallation from "./VendorCliInstallation.ts";

const testLayer = NodeServices.layer;

const waitForFile = Effect.fn("VendorCliInstallation.test.waitForFile")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(
    Effect.filterOrFail(
      (value) => value.trim().length > 0,
      () => new Error("File empty"),
    ),
    Effect.retry({ times: 100, schedule: Schedule.spaced("10 millis") }),
  );
});

const isTerminal = (state: ProviderInstallState) =>
  state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled";

const claudeCli = `#!/bin/sh\nprintf '%s\\n' '2.1.400 (Claude Code)'\n`;

/** Each fixture uses its own HOME, PATH and harmless replacement for the vendor command. */
const makeHarness = Effect.fn("VendorCliInstallation.test.makeHarness")(function* (script: string) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-vendor-install-" });
  const scriptPath = `${home}/install.sh`;
  yield* fs.writeFileString(scriptPath, script.replaceAll("$TABS_TEST_HOME", home));
  const service = yield* VendorCliInstallation.make({
    scriptCommand: () => ({ command: "/bin/sh", args: [scriptPath] }),
  }).pipe(Effect.provideService(HostProcessHomeDirectory, home));
  // Only the tools the fixtures use, so a real CLI on this machine never answers the verify.
  const tools = `${home}/tools`;
  yield* fs.makeDirectory(tools);
  for (const tool of ["cat", "chmod", "mkdir", "sleep", "touch"]) {
    const target = (yield* fs.exists(`/bin/${tool}`)) ? `/bin/${tool}` : `/usr/bin/${tool}`;
    yield* fs.symlink(target, `${tools}/${tool}`);
  }
  const env = {
    HOME: home,
    PATH: [
      tools,
      ...vendorCliInstallDirectories({ platform: process.platform, home, env: { HOME: home } }),
    ].join(":"),
  };
  const finished = (driver: VendorCliInstallDriver, operationId: string | null) =>
    service.changes(driver).pipe(
      Stream.filter((state) => state.operationId === operationId && isTerminal(state)),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return { fs, home, service, env, finished };
});

it.effect("only runs a server-owned Windows command and stops an installer that times out", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-vendor-timeout-" });
    const entered = yield* Deferred.make<void>();
    let released = false;
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (command._tag !== "StandardCommand")
          return yield* Effect.die("Expected standard command");
        assert.equal(command.command, "powershell.exe");
        assert.include(command.args, "-NonInteractive");
        assert.notInclude(command.args, "-ExecutionPolicy");
        assert.equal(command.args.at(-1), vendorCliInstallCommand("codex", "windows"));
        assert.equal(command.options.extendEnv, false);
        assert.equal(command.options.stdin, "ignore");
        assert.equal(command.options.stdout, "ignore");
        assert.equal(command.options.stderr, "ignore");
        assert.deepEqual(command.options.env, { PATH: home, USERPROFILE: home });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            released = true;
          }),
        );
        yield* Deferred.succeed(entered, undefined);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    const service = yield* VendorCliInstallation.make().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcessHomeDirectory, home),
      Effect.provideService(HostProcessPlatform, "win32"),
    );
    const started = yield* service.start({
      driver: "codex",
      env: { PATH: home, USERPROFILE: home, OPENAI_API_KEY: "fixture", NODE_OPTIONS: "fixture" },
    });
    yield* Deferred.await(entered);
    yield* TestClock.adjust("15 minutes");
    const done = yield* service
      .changes("codex")
      .pipe(Stream.filter(isTerminal), Stream.runHead, Effect.map(Option.getOrThrow));
    assert.equal(done.phase, "failed");
    assert.equal(done.operationId, started.operationId);
    assert.match(done.message!, /took too long/);
    assert.isTrue(released);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

// Each remaining case runs a POSIX shell script.
describe.skipIf(process.platform === "win32")("VendorCliInstallation", () => {
  it.live("runs the vendor script and finds the CLI it put in ~/.local/bin", () =>
    Effect.gen(function* () {
      const { home, service, env } = yield* makeHarness(
        `mkdir -p "$HOME/.local/bin"\ncat > "$HOME/.local/bin/claude" <<'EOF'\n${claudeCli}EOF\nchmod +x "$HOME/.local/bin/claude"\n`,
      );
      const phases: Array<ProviderInstallState["phase"]> = [];
      const subscribed = yield* Deferred.make<void>();
      const watching = yield* service.changes("claudeAgent").pipe(
        Stream.tap((state) =>
          Effect.sync(() => phases.push(state.phase)).pipe(
            Effect.andThen(Deferred.succeed(subscribed, undefined)),
          ),
        ),
        Stream.filter((state) => isTerminal(state)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      yield* Effect.flip(resolveCommandPath("claude", { env }));
      const started = yield* service.start({ driver: "claudeAgent", env });
      const done = yield* Fiber.join(watching);
      assert.equal(yield* resolveCommandPath("claude", { env }), done.executablePath);
      assert.strictEqual(done.operationId, started.operationId);
      assert.deepInclude(done, {
        driver: ProviderDriverKind.make("claudeAgent"),
        phase: "succeeded",
        source: "local",
        executablePath: `${home}/.local/bin/claude`,
        installedVersion: "2.1.400",
      });
      assert.includeMembers(phases, ["downloading", "verifying", "succeeded"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(testLayer),
      Effect.provideService(CommandResolutionCache, new Map()),
    ),
  );

  it.live("never reruns the script while a usable CLI is on PATH", () =>
    Effect.gen(function* () {
      const { fs, home, service, env, finished } = yield* makeHarness(
        `touch "$TABS_TEST_HOME/script-ran"\n`,
      );
      yield* fs.makeDirectory(`${home}/.local/bin`, { recursive: true });
      yield* fs.writeFileString(`${home}/.local/bin/claude`, claudeCli, { mode: 0o755 });
      const started = yield* service.start({ driver: "claudeAgent", env });
      assert.strictEqual((yield* finished("claudeAgent", started.operationId)).phase, "succeeded");
      assert.isFalse(yield* fs.exists(`${home}/script-ran`));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("filters account credentials and shell hooks from both installer and version probe", () =>
    Effect.gen(function* () {
      const check = `[ -z "$ANTHROPIC_API_KEY$OPENAI_API_KEY$NODE_OPTIONS$BASH_ENV$ENV$TABS_TOKEN" ] || exit 4`;
      const { service, env, finished } = yield* makeHarness(
        `${check}
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/codex" <<'EOF'
#!/bin/sh
${check}
[ "$1" = "--version" ] || exit 5
echo "codex-cli 0.156.2"
EOF
chmod +x "$HOME/.local/bin/codex"`,
      );
      const started = yield* service.start({
        driver: "codex",
        env: {
          ...env,
          ANTHROPIC_API_KEY: "fixture",
          OPENAI_API_KEY: "fixture",
          NODE_OPTIONS: "fixture",
          BASH_ENV: "fixture",
          ENV: "fixture",
          TABS_TOKEN: "fixture",
        },
      });
      assert.deepInclude(yield* finished("codex", started.operationId), {
        phase: "succeeded",
        installedVersion: "0.156.2",
        canRemove: false,
      });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("checks the CLI both before and after a successful but ineffective script", () =>
    Effect.gen(function* () {
      const { fs, home, service, env, finished } = yield* makeHarness(
        'echo installed >> "$HOME/log"\n',
      );
      yield* fs.writeFileString(
        `${home}/tools/claude`,
        `#!/bin/sh
echo "$1" >> "$HOME/log"
echo "Unrecognized output with private-fixture"
`,
        { mode: 0o755 },
      );
      const started = yield* service.start({ driver: "claudeAgent", env });
      const done = yield* finished("claudeAgent", started.operationId);
      assert.equal(done.phase, "failed");
      assert.notInclude(JSON.stringify(done), "private-fixture");
      assert.equal(yield* fs.readFileString(`${home}/log`), "--version\ninstalled\n--version\n");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("fails with the exit code and none of the script's output", () =>
    Effect.gen(function* () {
      const { service, env, finished } = yield* makeHarness(
        `echo "Downloading https://downloads.example/cli?token=hunter2"\necho "Proxy http://alice:hunter3@proxy.example:8080 refused"\necho "Unsupported platform" >&2\nexit 3\n`,
      );
      const started = yield* service.start({ driver: "codex", env });
      const done = yield* finished("codex", started.operationId);
      assert.strictEqual(done.phase, "failed");
      // Every subscriber sees this message, so it names the CLI and the exit code only.
      assert.strictEqual(done.message, "The Codex installer failed (exit code 3).");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("cancel stops the script and the processes it started", () =>
    Effect.gen(function* () {
      const { home, service, env, finished } = yield* makeHarness(
        `sleep 20 &\necho $! > "$TABS_TEST_HOME/ready"\nwait\n`,
      );
      const started = yield* service.start({ driver: "antigravity", env });
      const pid = Number((yield* waitForFile(`${home}/ready`)).trim());
      const cancelled = yield* service.cancel("antigravity", started.operationId!);
      assert.strictEqual(cancelled.phase, "cancelled");
      assert.strictEqual((yield* finished("antigravity", started.operationId)).phase, "cancelled");
      assert.throws(() => process.kill(pid, 0));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("hands a failed script to the fallback under the same operation", () =>
    Effect.gen(function* () {
      const { service, env, finished } = yield* makeHarness("exit 1\n");
      const fallbackState = yield* SubscriptionRef.make<ProviderInstallState>({
        driver: ProviderDriverKind.make("antigravity"),
        operationId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: null,
        version: null,
        installedVersion: null,
        canRemove: false,
        message: null,
      });
      const fallback: VendorCliInstallation.VendorCliFallback = {
        start: SubscriptionRef.updateAndGet(fallbackState, (state) => ({
          ...state,
          operationId: "managed-1",
          phase: "downloading" as const,
        })).pipe(
          Effect.tap(() =>
            SubscriptionRef.update(fallbackState, (state) => ({
              ...state,
              phase: "succeeded" as const,
              source: "managed" as const,
              installedVersion: "1.5.8",
              executablePath: "/managed/agy",
              canRemove: true,
            })).pipe(Effect.forkChild),
          ),
        ),
        state: SubscriptionRef.get(fallbackState),
        changes: SubscriptionRef.changes(fallbackState),
        cancel: () => Effect.void,
      };
      const started = yield* service.start({
        driver: "antigravity",
        env,
        verify: Effect.fail(
          new VendorCliInstallation.VendorCliInstallationError({
            driver: "antigravity",
            operation: "verify",
            detail: "No compatible CLI.",
          }),
        ),
        fallback,
      });
      const done = yield* finished("antigravity", started.operationId);
      assert.deepInclude(done, {
        phase: "succeeded",
        source: "managed",
        installedVersion: "1.5.8",
        executablePath: "/managed/agy",
        canRemove: true,
      });
      const supersededBy = Effect.fnUntraced(function* (
        operationId: string | null,
        change: (state: ProviderInstallState) => ProviderInstallState,
      ) {
        yield* finished("antigravity", operationId);
        const idle = yield* service.changes("antigravity").pipe(
          Stream.filter((state) => state.phase === "idle"),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* SubscriptionRef.update(fallbackState, change);
        yield* Fiber.join(idle);
      });
      // A later managed remove supersedes the result, so Settings stops offering Remove.
      yield* supersededBy(started.operationId, (state) => ({
        ...state,
        operationId: null,
        phase: "idle" as const,
        canRemove: false,
      }));
      // The same holds for a script install next to an older managed runtime, whose remove and
      // update checks leave its operation id unchanged.
      yield* SubscriptionRef.update(fallbackState, (state) => ({
        ...state,
        canRemove: true,
        installedVersion: "1.5.7",
      }));
      const verify = Effect.succeed({ executablePath: "/usr/local/bin/agy", version: "1.6.0" });
      const local = yield* service.start({
        driver: "antigravity",
        env: { ...env, RUN: "local" },
        verify,
        fallback,
      });
      yield* supersededBy(local.operationId, (state) => ({
        ...state,
        canRemove: false,
        installedVersion: null,
      }));
      const checked = yield* service.start({
        driver: "antigravity",
        env: { ...env, RUN: "checked" },
        verify,
        fallback,
      });
      yield* supersededBy(checked.operationId, (state) => ({ ...state, version: "1.6.1" }));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("routes cancellation through the public operation to the exact managed fallback", () =>
    Effect.gen(function* () {
      const { service, env } = yield* makeHarness("exit 0\n");
      const fallbackState = yield* SubscriptionRef.make<ProviderInstallState>({
        ...(yield* service.state("antigravity")),
        operationId: "private-1",
        phase: "downloading",
        downloadedBytes: 12,
        totalBytes: 100,
        source: "managed",
      });
      const cancelled: string[] = [];
      const fallback: VendorCliInstallation.VendorCliFallback = {
        start: SubscriptionRef.get(fallbackState),
        state: SubscriptionRef.get(fallbackState),
        changes: SubscriptionRef.changes(fallbackState),
        cancel: (id) => Effect.sync(() => cancelled.push(id)),
      };
      const started = yield* service.start({ driver: "antigravity", env, fallback });
      const mirrored = yield* service.changes("antigravity").pipe(
        Stream.filter((state) => state.downloadedBytes === 12),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(mirrored.operationId, started.operationId);
      yield* Effect.flip(service.start({ driver: "antigravity", env }));
      yield* Effect.flip(service.cancel("antigravity", "private-1"));
      assert.deepEqual(cancelled, []);
      const done = yield* service.cancel("antigravity", started.operationId!);
      assert.deepEqual(cancelled, ["private-1"]);
      assert.equal(done.phase, "cancelled");
      assert.equal(done.operationId, started.operationId);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("does not treat a replacement managed operation as its own success", () =>
    Effect.gen(function* () {
      const { service, env, finished } = yield* makeHarness("exit 1\n");
      const started = {
        ...(yield* service.state("antigravity")),
        operationId: "managed-first",
        phase: "downloading" as const,
      };
      const replacement = {
        ...started,
        operationId: "managed-next",
        phase: "succeeded" as const,
        installedVersion: "1.5.8",
      };
      const request = yield* service.start({
        driver: "antigravity",
        env,
        fallback: {
          start: Effect.succeed(started),
          state: Effect.succeed(replacement),
          changes: Stream.succeed(replacement),
          cancel: () => Effect.die("The replacement operation must not be cancelled"),
        },
      });
      const done = yield* finished("antigravity", request.operationId);
      assert.equal(done.phase, "failed");
      assert.isNull(done.installedVersion);
      assert.equal(done.operationId, request.operationId);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("joins a running install and refuses one with another environment", () =>
    Effect.gen(function* () {
      const { fs, home, service, env, finished } = yield* makeHarness(
        `[ -e "$TABS_TEST_HOME/ran" ] && exit 0\ntouch "$TABS_TEST_HOME/ran"\necho ready > "$TABS_TEST_HOME/ready"\nwhile [ ! -e "$TABS_TEST_HOME/gate" ]; do sleep 0.05; done\nmkdir -p "$HOME/.local/bin"\ncat > "$HOME/.local/bin/claude" <<'EOF'\n${claudeCli}EOF\nchmod +x "$HOME/.local/bin/claude"\n`,
      );
      const first = yield* service.start({ driver: "claudeAgent", env });
      yield* waitForFile(`${home}/ready`);
      const joined = yield* service.start({ driver: "claudeAgent", env: { ...env } });
      assert.strictEqual(joined.operationId, first.operationId);
      // Without the vendor folder on PATH, the CLI the script installs stays out of reach.
      const other = { HOME: home, PATH: `${home}/empty` };
      const refused = yield* Effect.flip(service.start({ driver: "claudeAgent", env: other }));
      assert.strictEqual(
        refused.message,
        "Another Claude Code install is running on this computer. Try again when it finishes.",
      );
      yield* Effect.flip(service.cancel("codex", first.operationId!));
      yield* Effect.flip(service.cancel("claudeAgent", "stale-id"));
      const firstDone = yield* finished("claudeAgent", first.operationId).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* fs.writeFileString(`${home}/gate`, "go\n");
      assert.strictEqual((yield* Fiber.join(firstDone)).phase, "succeeded");
      // Afterwards it verifies on its own PATH; the first install's success never covers it.
      const later = yield* service.start({ driver: "claudeAgent", env: other });
      assert.notEqual(first.operationId, later.operationId);
      yield* Effect.flip(service.cancel("claudeAgent", first.operationId!));
      assert.strictEqual((yield* finished("claudeAgent", later.operationId)).phase, "failed");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
