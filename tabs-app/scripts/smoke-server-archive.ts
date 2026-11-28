import { spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";

import {
  PINNED_RUNTIME_VERSIONS_DIR,
  SERVICE_LAUNCHER_PROTOCOL,
  SERVICE_STATE_FILE,
} from "../apps/server/src/cloud/serviceProtocol.ts";
import { CLI_RELEASE_CHECKSUMS_FILE, parseChecksums } from "@tabs/shared/cliRelease";
import { archiveTarget, requireFile, run, sha256 } from "./lib/server-archive.ts";

async function loopbackPort() {
  const listener = createServer();
  await new Promise<void>((ok, fail) => {
    listener.once("error", fail);
    listener.listen(0, "127.0.0.1", ok);
  });
  const address = listener.address();
  await new Promise<void>((ok, fail) => listener.close((error) => (error ? fail(error) : ok())));
  if (!address || typeof address === "string") throw new Error("Cannot allocate a loopback port.");
  return address.port;
}

async function smokeServer(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  port: number,
  index: string,
  version: string,
) {
  const posix = process.platform !== "win32";
  const server = spawn(executable, args, {
    cwd,
    env,
    detached: posix,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [server.stdout, server.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk: string) => {
      output = (output + chunk).slice(-16_384);
    });
  }
  let exited = false;
  let failure: Error | undefined;
  const done = new Promise<void>((ok) => {
    server.once("error", (error) => {
      failure = error;
      exited = true;
      ok();
    });
    server.once("close", () => {
      exited = true;
      ok();
    });
  });
  try {
    const origin = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline && !exited) {
      try {
        const response = await fetch(`${origin}/.well-known/t3/environment`, {
          signal: AbortSignal.timeout(2_000),
        });
        const descriptor = response.ok
          ? ((await response.json()) as { serverVersion?: string })
          : null;
        if (descriptor?.serverVersion === version) {
          const client = await fetch(origin, { signal: AbortSignal.timeout(2_000) });
          if (client.ok && (await client.text()) === index) return;
        }
      } catch {
        // The socket may be unavailable while the server initializes.
      }
      await setTimeout(250);
    }
    throw new Error(
      `The archive did not serve version ${version} and its bundled client.\n${output}`,
      {
        cause: failure,
      },
    );
  } finally {
    if (!exited) {
      server.kill("SIGTERM");
      const escalation = globalThis.setTimeout(() => {
        if (!posix || server.pid === undefined) {
          server.kill("SIGKILL");
          return;
        }
        // The launcher and its server share this process group.
        try {
          process.kill(-server.pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.error(error);
        }
      }, 8_000);
      try {
        await done;
      } finally {
        clearTimeout(escalation);
      }
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      archive: { type: "string" },
      "expect-version": { type: "string" },
      checksums: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: smoke-server-archive.ts --archive FILE --expect-version VERSION [--checksums FILE]",
    );
    return;
  }
  if (!values.archive || !values["expect-version"]) {
    throw new Error("Both --archive and --expect-version are required.");
  }
  const archive = resolve(values.archive);
  const version = values["expect-version"];
  const target = archiveTarget(version);
  if (basename(archive) !== target.file) throw new Error(`Expected native archive ${target.file}.`);
  const checksums = values.checksums ?? join(dirname(archive), CLI_RELEASE_CHECKSUMS_FILE);
  const expected = parseChecksums(await readFile(checksums, "utf8")).get(target.file);
  if (!expected || (await sha256(archive)) !== expected) {
    throw new Error(`Archive checksum mismatch for ${target.file}.`);
  }

  const scratch = await mkdtemp(join(tmpdir(), "tabs-server-smoke-"));
  try {
    const extracted = join(scratch, "extracted");
    const home = join(scratch, "home");
    const state = join(home, "tabs");
    await Promise.all([mkdir(extracted), mkdir(home)]);
    await run(target.tar, ["-xf", archive, "-C", extracted], { timeout: 120_000 });
    const entries = await readdir(extracted);
    if (entries.length !== 1 || entries[0] !== target.stem) {
      throw new Error(`Archive must contain only the ${target.stem} directory.`);
    }
    const content = join(extracted, target.stem);
    if (!(await lstat(content)).isDirectory())
      throw new Error("The archive root must be a directory.");
    const indexFile = join(content, "dist/client/index.html");
    await Promise.all([
      requireFile(join(content, target.executable)),
      requireFile(join(content, "dist/serverEntrypoint.mjs")),
      requireFile(indexFile),
      requireFile(join(content, "dist/resource-monitor", target.key, target.monitor)),
    ]);

    const windows = process.platform === "win32";
    // On POSIX exercise the installed service layout, including the launcher's IPC child.
    // Windows does not install a boot service. Smoke its direct serve entrypoint.
    const versions = join(state, "runtime", PINNED_RUNTIME_VERSIONS_DIR);
    const runtime = windows ? content : join(versions, version);
    if (!windows) {
      await mkdir(versions, { recursive: true });
      await rename(content, runtime);
      await writeFile(join(runtime, ".install-complete"), `${version}\n`);
      await writeFile(
        join(state, "runtime", SERVICE_STATE_FILE),
        JSON.stringify({
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: version,
        }),
      );
    }
    const executable = join(runtime, target.executable);
    const env = {
      PATH: "",
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      APPDATA: home,
      TMPDIR: scratch,
      TEMP: scratch,
      TMP: scratch,
      ...(windows ? { SystemRoot: process.env.SystemRoot, windir: process.env.windir } : {}),
      TABS_TELEMETRY_ENABLED: "false",
      T3CODE_TELEMETRY_ENABLED: "false",
    };
    const reported = await run(executable, ["--version"], { cwd: scratch, env, timeout: 15_000 });
    if (reported.stdout.trim() !== `tabs v${version}`) {
      throw new Error(`Unexpected --version output: ${reported.stdout}${reported.stderr}`);
    }
    try {
      await run(executable, ["__service-launcher"], { cwd: scratch, env, timeout: 15_000 });
      throw new Error("The service launcher accepted a missing TABS_HOME.");
    } catch (error) {
      const result = error as { code?: unknown; stderr?: string };
      if (result.code !== 1 || !result.stderr?.includes("TABS_HOME is required")) throw error;
    }
    const port = await loopbackPort();
    await smokeServer(
      executable,
      windows
        ? ["serve", "--host", "127.0.0.1", "--port", String(port), "--no-browser"]
        : ["__service-launcher"],
      scratch,
      {
        ...env,
        TABS_HOME: state,
        T3CODE_HOST: "127.0.0.1",
        T3CODE_PORT: String(port),
        T3CODE_NO_BROWSER: "1",
      },
      port,
      await readFile(join(runtime, "dist/client/index.html"), "utf8"),
      version,
    );
    console.log(`${target.file}: checksum, version, service launcher, and bundled client passed.`);
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 10 });
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
