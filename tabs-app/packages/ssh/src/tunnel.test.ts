import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@tabs/shared/Net";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { SshPasswordPrompt } from "./auth.ts";
import { remoteStateKey } from "./command.ts";
import {
  buildRemoteLaunchScript,
  buildRemotePairingScript,
  buildRemoteStopScript,
  buildRemoteTabsRunnerScript,
  describeReadinessCause,
  issueRemotePairingToken,
  launchOrReuseRemoteServer,
  REMOTE_PICK_PORT_SCRIPT,
  SshEnvironmentManager,
  waitForHttpReady,
} from "./tunnel.ts";

const TEST_NODE_ENGINE_RANGE = "^22.16 || ^23.11 || >=24.10";

const makeSuccessfulProcess = (stdout: string) => {
  const stdoutStream = Stream.make(new TextEncoder().encode(stdout));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: stdoutStream,
    stderr: Stream.empty,
    all: stdoutStream,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const makeDelayedSuccessfulProcess = (stdout: string, delayMs: number) => {
  const process = makeSuccessfulProcess(stdout);
  return {
    ...process,
    exitCode: Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.as(ChildProcessSpawner.ExitCode(0)),
    ),
  };
};

const makeRunningProcess = (onKill: () => void) => {
  let finish: ((exitCode: ChildProcessSpawner.ExitCode) => void) | null = null;
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    exitCode: Effect.callback<ChildProcessSpawner.ExitCode>((resume) => {
      finish = (exitCode) => resume(Effect.succeed(exitCode));
      return Effect.sync(() => {
        finish = null;
      });
    }),
    isRunning: Effect.succeed(true),
    kill: () =>
      Effect.sync(() => {
        onKill();
        finish?.(ChildProcessSpawner.ExitCode(143));
      }),
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const testHttpClient = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 200 }))),
);

const hangingHttpClient = HttpClient.make(() => Effect.never);

const testNetService = NetService.NetService.of({
  canListenOnHost: () => Effect.succeed(true),
  isPortAvailableOnLoopback: () => Effect.succeed(true),
  hasListenerOnHost: () => Effect.succeed(false),
  reserveLoopbackPort: () => Effect.succeed(41_773),
  findAvailablePort: (preferred) => Effect.succeed(preferred),
});

function commandArgs(command: ChildProcess.Command): ReadonlyArray<string> {
  return command._tag === "StandardCommand" ? command.args : [];
}

describe("ssh tunnel scripts", () => {
  it("builds the remote Tabs runner with a verified local CLI", () => {
    const script = buildRemoteTabsRunnerScript({ nodeEngineRange: TEST_NODE_ENGINE_RANGE });

    assert.include(script, "TABS_CONFIGURED_ENTRY_HEX=''");
    assert.include(script, 'path.join(directory, "tabs")');
    assert.include(script, 'exec node "$TABS_ENTRY" "$@"');
    assert.notInclude(script, "exec t3");
    assert.notInclude(script, "npm");
    assert.include(script, 'prepend_path_if_dir "$HOME/.local/bin"');
    assert.include(script, `T3_NODE_ENGINE_RANGE='${TEST_NODE_ENGINE_RANGE}'`);
    assert.include(script, "remote_node_satisfies_engine()");
    assert.include(script, "function satisfiesSemverRange");
    assert.include(script, "satisfiesSemverRange(rawVersion, range)");
    assert.include(script, 'prepend_path_if_dir "$VOLTA_HOME/bin"');
    assert.include(script, 'prepend_path_if_dir "$HOME/.asdf/shims"');
    assert.include(script, 'prepend_path_if_dir "$HOME/.local/share/mise/shims"');
    assert.include(script, 'eval "$(fnm env --shell bash)"');
    assert.include(script, "fnm use --silent-if-unchanged");
    assert.include(script, "fnm use default");
    assert.include(script, 'prepend_path_if_dir "$HOME/.nodenv/shims"');
    assert.include(script, 'NVM_DIR="$HOME/.nvm"');
    assert.include(script, "nvm use --silent default");
    assert.include(script, 'for T3_NODE_BIN in "$NVM_DIR"/versions/node/*/bin');
    assert.notInclude(script, "ensure $NVM_DIR/nvm.sh is available");
  });

  it("does not hard-code a remote node engine range", () => {
    const script = buildRemoteTabsRunnerScript();

    assert.include(script, "T3_NODE_ENGINE_RANGE=''");
    assert.notInclude(script, TEST_NODE_ENGINE_RANGE);
  });

  it("uses the remote Tabs runner for launch and pairing scripts", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;

    assert.include(
      buildRemoteLaunchScript({ nodeEngineRange: TEST_NODE_ENGINE_RANGE }),
      '[ -n "$REMOTE_PID" ] && [ -n "$REMOTE_PORT" ] && kill -0 "$REMOTE_PID" 2>/dev/null',
    );
    assert.include(buildRemoteLaunchScript(), "RUNNER_CHANGED=1");
    assert.include(buildRemoteLaunchScript(), "ensure_remote_node_path()");
    assert.include(buildRemoteLaunchScript(), "if ! ensure_remote_node_path; then");
    assert.include(
      buildRemoteLaunchScript({ nodeEngineRange: TEST_NODE_ENGINE_RANGE }),
      `T3_NODE_ENGINE_RANGE='${TEST_NODE_ENGINE_RANGE}'`,
    );
    assert.include(
      buildRemoteLaunchScript({ nodeEngineRange: TEST_NODE_ENGINE_RANGE }),
      "does not satisfy required range ",
    );
    assert.include(buildRemoteLaunchScript(), 'kill "$REMOTE_PID" 2>/dev/null || true');
    assert.include(buildRemoteLaunchScript(), "wait_ready");
    assert.include(buildRemoteLaunchScript(), '"$RUNNER_FILE" serve --no-browser --host 127.0.0.1');
    assert.include(buildRemoteLaunchScript(), '--base-dir "$DEFAULT_SERVER_HOME"');
    assert.notInclude(buildRemoteLaunchScript(), "server-home");
    assert.include(buildRemoteLaunchScript(), "Remote Tabs server did not become ready");
    assert.include(buildRemoteLaunchScript(), 'wait_ready "60000"');
    assert.include(buildRemoteLaunchScript(), 'if [ -s "$LOG_FILE" ]; then');
    assert.include(buildRemoteLaunchScript(), "It wrote nothing to %s");
    assert.include(buildRemoteLaunchScript(), '"$RUNNER_FILE" --tabs-ssh-check');
    assert.include(
      buildRemotePairingScript(target),
      '"$RUNNER_FILE" auth pairing create --base-dir "$PAIRING_BASE_DIR" --json',
    );
    assert.include(buildRemotePairingScript(target), 'PAIRING_BASE_DIR="$DEFAULT_SERVER_HOME"');
    assert.notInclude(buildRemotePairingScript(target), "server-home");
    assert.include(
      buildRemoteStopScript(target),
      'if [ "$REMOTE_MANAGED" != "external" ] && [ -n "$REMOTE_PID" ]',
    );
    assert.include(buildRemoteStopScript(target), 'kill "$REMOTE_PID" 2>/dev/null || true');
    assert.include(buildRemoteStopScript(target), 'rm -f "$PID_FILE" "$PORT_FILE" "$MANAGED_FILE"');
    assert.include(
      buildRemoteLaunchScript(),
      'DEFAULT_RUNTIME_FILE="$DEFAULT_SERVER_HOME/userdata/server-runtime.json"',
    );
    assert.include(buildRemoteLaunchScript(), "resolve_default_runtime_port()");
    assert.include(
      buildRemoteLaunchScript(),
      'DEFAULT_RUNTIME_INFO="$(resolve_default_runtime_port',
    );
    assert.include(
      buildRemoteLaunchScript(),
      "if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port) || port < 1 || port > 65535)",
    );
    assert.include(buildRemoteLaunchScript(), 'PID_TO_STOP="$REMOTE_PID"');
    assert.include(buildRemoteLaunchScript(), '[ "$REMOTE_PID" != "$DEFAULT_RUNTIME_PID" ]');
    assert.include(buildRemoteLaunchScript(), 'REMOTE_PORT="$DEFAULT_REMOTE_PORT"');
    assert.include(buildRemoteLaunchScript(), 'rm -f "$PID_FILE"');
    assert.include(buildRemoteLaunchScript(), "printf 'external\\n' >\"$MANAGED_FILE\"");
    assert.include(buildRemoteLaunchScript(), 'if [ -z "$REMOTE_PORT" ]; then');
    assert.isBelow(
      buildRemoteLaunchScript().indexOf('if [ "$REMOTE_MANAGED" = "managed" ]'),
      buildRemoteLaunchScript().indexOf("printf 'external\\n' >\"$MANAGED_FILE\""),
    );
    assert.isBelow(
      buildRemoteLaunchScript().indexOf('DEFAULT_RUNTIME_INFO="$(resolve_default_runtime_port'),
      buildRemoteLaunchScript().indexOf('elif [ -n "$REMOTE_PID" ]'),
    );
  });

  it.effect("accepts launch JSON after remote shell startup noise", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawnedCommands: Array<ReadonlyArray<string>> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        spawnedCommands.push(commandArgs(command));
        return makeSuccessfulProcess('loaded nvm default\n{"remotePort":3774}\n');
      }),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.merge(NodeServices.layer, spawnerLayer);

    return Effect.gen(function* () {
      const result = yield* launchOrReuseRemoteServer(target);
      assert.equal(result.remotePort, 3774);
      assert.deepEqual(spawnedCommands[0]?.slice(-5, -1), ["sh", "-l", "-s", "--"]);
    }).pipe(Effect.provide(processLayer));
  });

  it.effect("allows cold remote launches to exceed the default SSH command timeout", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(makeDelayedSuccessfulProcess('{"remotePort":3774}\n', 75_000)),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.mergeAll(NodeServices.layer, spawnerLayer, TestClock.layer());

    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(launchOrReuseRemoteServer(target));
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.seconds(75));

      const result = yield* Fiber.join(fiber);
      assert.equal(result.remotePort, 3774);
    }).pipe(Effect.provide(processLayer));
  });

  it("allows the remote port picker to run without a state file path", () => {
    assert.include(REMOTE_PICK_PORT_SCRIPT, 'const filePath = process.argv[2] ?? "";');
  });

  it.effect("bounds each HTTP readiness probe so retries cannot hang on one request", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.result(
          waitForHttpReady({
            baseUrl: "http://127.0.0.1:41773/",
            timeoutMs: 1_000,
            intervalMs: 100,
            probeTimeoutMs: 250,
          }),
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.millis(1_000));

      const result = yield* Fiber.join(fiber);

      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) {
        assert.include(result.failure.message, "Timed out waiting 1000ms");
      }
    }).pipe(
      Effect.provide(
        Layer.merge(TestClock.layer(), Layer.succeed(HttpClient.HttpClient, hangingHttpClient)),
      ),
    ),
  );

  it("preserves primitive readiness reason values in diagnostic output", () => {
    assert.deepEqual(
      describeReadinessCause({
        _tag: "HttpClientError",
        message: "Backend readiness probe failed.",
        reason: "authentication failed",
        cause: "upstream closed",
      }),
      {
        _tag: "HttpClientError",
        message: "Backend readiness probe failed.",
        reason: "authentication failed",
        cause: "upstream closed",
      },
    );
  });

  it.effect("accepts pretty-printed pairing JSON from the remote CLI", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        makeSuccessfulProcess(`{
  "id": "88941235-6ed5-4184-a2ff-5339e2075958",
  "credential": "LCL4R2TPHDKQ",
  "scopes": ["orchestration:read"],
  "expiresAt": "2026-04-29T01:01:20.994Z"
}

`),
      ),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.merge(NodeServices.layer, spawnerLayer);
    return Effect.gen(function* () {
      const result = yield* issueRemotePairingToken(target);
      assert.equal(result.credential, "LCL4R2TPHDKQ");
    }).pipe(Effect.provide(processLayer));
  });

  it.effect("accepts pretty-printed pairing JSON after remote shell startup noise", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        makeSuccessfulProcess(`loaded nvm default
{
  "id": "88941235-6ed5-4184-a2ff-5339e2075958",
  "credential": "LCL4R2TPHDKQ",
  "scopes": ["orchestration:read"],
  "expiresAt": "2026-04-29T01:01:20.994Z"
}

`),
      ),
    );
    const spawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const processLayer = Layer.merge(NodeServices.layer, spawnerLayer);
    return Effect.gen(function* () {
      const result = yield* issueRemotePairingToken(target);
      assert.equal(result.credential, "LCL4R2TPHDKQ");
    }).pipe(Effect.provide(processLayer));
  });

  it.effect("closes the tunnel scope and starts fresh after disconnect", () => {
    const spawnedCommands: Array<ReadonlyArray<string>> = [];
    let tunnelKillCount = 0;
    let stopCommandCount = 0;
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        const args = commandArgs(command);
        spawnedCommands.push(args);
        if (args.includes("-N")) {
          return makeRunningProcess(() => {
            tunnelKillCount += 1;
          });
        }
        if (args.includes("sh") && args.includes("--")) {
          return makeSuccessfulProcess('{"remotePort":3773}\n');
        }
        if (args.includes("sh")) {
          stopCommandCount += 1;
          return makeSuccessfulProcess('{"stopped":true}\n');
        }
        return makeSuccessfulProcess("\n");
      }),
    );
    const layer = Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Layer.succeed(HttpClient.HttpClient, testHttpClient),
      Layer.succeed(NetService.NetService, testNetService),
      SshPasswordPrompt.disabledLayer,
      SshEnvironmentManager.layer(),
    );
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;

    return Effect.gen(function* () {
      const manager = yield* SshEnvironmentManager;

      const first = yield* manager.ensureEnvironment(target);
      assert.equal(first.httpBaseUrl, "http://127.0.0.1:41773/");
      const firstTunnelArgs = spawnedCommands.find((args) => args.includes("-N"));
      assert.isDefined(firstTunnelArgs);
      assert.include(firstTunnelArgs, "ControlMaster=no");
      assert.include(firstTunnelArgs, "ControlPath=none");
      assert.include(firstTunnelArgs, "ControlPersist=no");

      yield* manager.disconnectEnvironment(target);
      assert.equal(tunnelKillCount, 1);
      assert.equal(stopCommandCount, 1);

      yield* manager.ensureEnvironment(target);

      assert.equal(spawnedCommands.filter((args) => args.includes("-N")).length, 2);
      assert.equal(tunnelKillCount, 1);
    }).pipe(Effect.provide(layer), Effect.scoped);
  });
});

const shellTarget = {
  alias: "my-host",
  hostname: "my-host.example",
  username: null,
  port: null,
};

function withShellFixture(
  run: (fixture: {
    readonly home: string;
    readonly bin: string;
    readonly unexpectedExecution: string;
    readonly shell: (
      script: string,
      args?: ReadonlyArray<string>,
      env?: Readonly<Record<string, string>>,
    ) => SpawnSyncReturns<string>;
  }) => void,
) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tabs-ssh-cli-test-"));
  const bin = NodePath.join(home, "bin");
  const unexpectedExecution = NodePath.join(home, "unexpected-execution");
  NodeFS.mkdirSync(bin);
  const path = [bin, NodePath.dirname(process.execPath), "/usr/bin", "/bin"].join(":");
  try {
    for (const name of ["t3", "npm", "npx"]) {
      NodeFS.writeFileSync(
        NodePath.join(bin, name),
        '#!/bin/sh\nprintf "%s\\n" "$0" > "$TABS_TEST_UNEXPECTED"\nexit 1\n',
        { mode: 0o700 },
      );
    }
    run({
      home,
      bin,
      unexpectedExecution,
      shell: (script, args = [], env = {}) =>
        spawnSync("/bin/sh", ["-s", "--", ...args], {
          input: script,
          encoding: "utf8",
          timeout: 5_000,
          env: {
            HOME: home,
            PATH: path,
            TABS_TEST_UNEXPECTED: unexpectedExecution,
            TABS_TEST_NODE: process.execPath,
            ...env,
          },
        }),
    });
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
}

function fakeCliPackage(
  directory: string,
  manifest: { readonly name: string; readonly repository: string; readonly command: string },
  code = "console.log(JSON.stringify(process.argv.slice(2)));",
) {
  const entry = NodePath.join(directory, "dist", "bin.mjs");
  NodeFS.mkdirSync(NodePath.dirname(entry), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(directory, "package.json"),
    JSON.stringify({
      name: manifest.name,
      repository: { url: manifest.repository },
      bin: { [manifest.command]: "./dist/bin.mjs" },
    }),
  );
  NodeFS.writeFileSync(entry, "#!/usr/bin/env node\n" + code + "\n", { mode: 0o700 });
  return entry;
}

const tabsPackage = {
  name: "tabs",
  repository: "https://github.com/pingdotgg/tabs",
  command: "tabs",
};

describe.skipIf(process.platform === "win32")("SSH CLI selection in a shell", () => {
  for (const provider of ["codex", "claude", null]) {
    it(`refuses a T3 connection when t3 is missing and ${provider ?? "no provider"} is installed`, () =>
      withShellFixture(({ bin, shell, unexpectedExecution }) => {
        NodeFS.unlinkSync(NodePath.join(bin, "t3"));
        if (provider) {
          NodeFS.writeFileSync(
            NodePath.join(bin, provider),
            '#!/bin/sh\nprintf ran > "$TABS_TEST_UNEXPECTED"\n',
            { mode: 0o700 },
          );
        }
        const result = shell(buildRemoteLaunchScript(undefined, "t3"), ["test-t3"], {
          PATH: `${bin}:/usr/bin:/bin`,
        });
        assert.equal(result.status, 1, result.stderr);
        assert.include(
          result.stderr,
          provider === "codex"
            ? "found Codex CLI, but no T3 Code server (`t3`). Install T3 Code on that machine."
            : provider === "claude"
              ? "found Claude CLI, but no T3 Code server (`t3`). Install T3 Code on that machine."
              : "T3 Code (`t3`) is missing from the SSH host.",
        );
        assert.isFalse(NodeFS.existsSync(unexpectedExecution));
      }));
  }

  it("starts an installed T3 Code server and pairs with the same T3 home without system Node", () =>
    withShellFixture(({ home, bin, shell, unexpectedExecution }) => {
      const target = { ...shellTarget, serverProduct: "t3" } as const;
      const t3Home = NodePath.join(home, "worker data");
      const serveArgs = NodePath.join(home, "serve-args");
      NodeFS.writeFileSync(
        NodePath.join(bin, "t3"),
        `#!/bin/sh
case "$1" in
  serve)
    printf "%s\\n" "$@" > "$TABS_TEST_SERVE_ARGS"
    ;;
  auth)
    printf "%s\\n" "$@"
    ;;
  __ssh-helper)
    case "$2" in
      runtime-port) exit 1 ;;
      pick-port) printf '39001\\n' ;;
      wait-ready)
        for i in $(seq 1 100); do
          [ ! -s "$TABS_TEST_SERVE_ARGS" ] || exit 0
          sleep 0.01
        done
        exit 1
        ;;
    esac
    ;;
esac
`,
        { mode: 0o700 },
      );
      NodeFS.writeFileSync(
        NodePath.join(bin, "node"),
        '#!/bin/sh\nprintf ran > "$TABS_TEST_UNEXPECTED"\nexit 1\n',
        { mode: 0o700 },
      );
      const env = { T3CODE_HOME: t3Home, TABS_TEST_SERVE_ARGS: serveArgs };
      assert.notEqual(remoteStateKey(shellTarget), remoteStateKey(target));
      const launch = shell(buildRemoteLaunchScript(undefined, "t3"), [remoteStateKey(target)], env);
      assert.equal(launch.status, 0, launch.stderr);
      const { remotePort, serverKind } = JSON.parse(launch.stdout);
      assert.equal(serverKind, "managed");
      assert.equal(remotePort, 39001);
      assert.deepEqual(NodeFS.readFileSync(serveArgs, "utf8").trim().split("\n"), [
        "serve",
        "--no-browser",
        "--host",
        "127.0.0.1",
        "--port",
        String(remotePort),
        "--base-dir",
        t3Home,
      ]);
      const pairing = shell(buildRemotePairingScript(target), [], env);
      assert.equal(pairing.status, 0, pairing.stderr);
      assert.deepEqual(pairing.stdout.trim().split("\n"), [
        "auth",
        "pairing",
        "create",
        "--base-dir",
        t3Home,
        "--json",
      ]);
      assert.isFalse(NodeFS.existsSync(unexpectedExecution));
    }));

  it("fails before port discovery when the host only has T3 and npm", () =>
    withShellFixture(({ home, shell, unexpectedExecution }) => {
      const legacyUserdata = NodePath.join(home, ".t3", "userdata");
      NodeFS.mkdirSync(legacyUserdata, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(legacyUserdata, "server-runtime.json"),
        JSON.stringify({ pid: process.pid, port: 3773, origin: "http://127.0.0.1:3773" }),
      );
      const result = shell(buildRemoteLaunchScript(), ["default"]);
      assert.equal(result.status, 1, result.stderr);
      assert.include(result.stderr, "Build Tabs from source");
      assert.isFalse(NodeFS.existsSync(unexpectedExecution));
      assert.isFalse(NodeFS.existsSync(NodePath.join(home, ".t3", "ssh-launch")));
      assert.isFalse(
        NodeFS.existsSync(NodePath.join(home, ".tabs", "ssh-launch", "default", "port")),
      );
    }));

  it("rejects both an unrelated tabs package and a T3 binary linked as tabs", () =>
    withShellFixture(({ home, bin, shell, unexpectedExecution }) => {
      const stamp = 'require("node:fs").writeFileSync(process.env.TABS_TEST_UNEXPECTED, "ran");';
      const code =
        'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' +
        stamp;
      const tabsCommand = NodePath.join(bin, "tabs");
      for (const manifest of [
        { ...tabsPackage, repository: "https://github.com/ltebean/tabs" },
        { name: "t3", repository: "https://github.com/pingdotgg/t3code", command: "t3" },
      ]) {
        const entry = fakeCliPackage(NodePath.join(home, manifest.name), manifest, code);
        NodeFS.symlinkSync(entry, tabsCommand);
        const result = shell(buildRemoteTabsRunnerScript(), ["serve"]);
        assert.equal(result.status, 1, result.stderr);
        assert.include(result.stderr, "Tabs could not find its server CLI");
        assert.isFalse(NodeFS.existsSync(unexpectedExecution));
        NodeFS.unlinkSync(tabsCommand);
      }
    }));

  it("runs a source-built CLI linked in the remote user's bin directory", () =>
    withShellFixture(({ home, bin, shell }) => {
      const entry = fakeCliPackage(NodePath.join(home, "server"), tabsPackage);
      const onPath = NodePath.join(bin, "tabs");
      NodeFS.symlinkSync(entry, onPath);
      const fromPath = shell(buildRemoteTabsRunnerScript(), ["serve", "--no-browser"]);
      assert.equal(fromPath.status, 0, fromPath.stderr);
      assert.deepEqual(JSON.parse(fromPath.stdout), ["serve", "--no-browser"]);

      NodeFS.unlinkSync(onPath);
      NodeFS.writeFileSync(onPath, "#!/bin/sh\nexit 99\n", { mode: 0o700 });
      const localBin = NodePath.join(home, ".local", "bin");
      NodeFS.mkdirSync(localBin, { recursive: true });
      NodeFS.symlinkSync(entry, NodePath.join(localBin, "tabs"));
      const fromLocalBin = shell(buildRemoteTabsRunnerScript(), ["serve", "--no-browser"]);
      assert.equal(fromLocalBin.status, 0, fromLocalBin.stderr);
      assert.deepEqual(JSON.parse(fromLocalBin.stdout), ["serve", "--no-browser"]);
    }));

  it("uses the configured CLI and Tabs home for pairing without changing the runner", () =>
    withShellFixture(({ home, shell }) => {
      const entry = fakeCliPackage(
        NodePath.join(home, "source 'path\nSH\nwith spaces"),
        tabsPackage,
      );
      const stateDir = NodePath.join(home, ".tabs", "ssh-launch", remoteStateKey(shellTarget));
      NodeFS.mkdirSync(stateDir, { recursive: true });
      const launchRunner = NodePath.join(stateDir, "run-tabs.sh");
      NodeFS.writeFileSync(launchRunner, "existing runner");
      const baseDir = NodePath.join(home, "another Tabs home");
      const result = shell(buildRemotePairingScript(shellTarget, { nodeScriptPath: entry }), [], {
        TABS_HOME: baseDir,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [
        "auth",
        "pairing",
        "create",
        "--base-dir",
        baseDir,
        "--json",
      ]);
      assert.deepEqual(NodeFS.readdirSync(stateDir), ["run-tabs.sh"]);
      assert.equal(NodeFS.readFileSync(launchRunner, "utf8"), "existing runner");
    }));

  it("reuses a running Tabs server without a CLI and leaves it running on disconnect", () =>
    withShellFixture(({ home, bin, shell, unexpectedExecution }) => {
      const userdata = NodePath.join(home, ".tabs", "userdata");
      NodeFS.mkdirSync(userdata, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(userdata, "server-runtime.json"),
        JSON.stringify({ pid: process.pid, port: 3774, origin: "http://localhost:3774" }),
      );
      // Mock only the HTTP readiness probe. Runtime discovery still reads the real fixture.
      NodeFS.writeFileSync(
        NodePath.join(bin, "node"),
        '#!/bin/sh\nif [ "$1" = "-" ] && [ "$#" -eq 4 ]; then cat >/dev/null; [ "$2" = "3774" ]; exit; fi\nexec "$TABS_TEST_NODE" "$@"\n',
        { mode: 0o700 },
      );
      const launch = shell(buildRemoteLaunchScript(), [remoteStateKey(shellTarget)]);
      assert.equal(launch.status, 0, launch.stderr);
      assert.deepEqual(JSON.parse(launch.stdout), { remotePort: 3774, serverKind: "external" });
      const stopped = shell(buildRemoteStopScript(shellTarget));
      assert.equal(stopped.status, 0, stopped.stderr);
      assert.isTrue(NodeFS.existsSync(NodePath.join(userdata, "server-runtime.json")));
      assert.isFalse(NodeFS.existsSync(unexpectedExecution));
    }));
});
