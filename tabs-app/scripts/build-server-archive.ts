import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  lstat,
  lutimes,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { createGzip } from "node:zlib";

import serverPackage from "../apps/server/package.json" with { type: "json" };
import rootPackage from "../package.json" with { type: "json" };
import { CLI_RELEASE_CHECKSUMS_FILE } from "@tabs/shared/cliRelease";
import { resolveNativeDependencyTarget } from "./lib/native-dependency-target.ts";
import { archiveTarget, archiveTree, requireFile, run, sha256 } from "./lib/server-archive.ts";
import { resolveServerRuntimeDependencies } from "./lib/server-runtime-dependencies.ts";

const repo = resolve(import.meta.dirname, "..");
const archiveTime = new Date("2000-01-01T00:00:00Z");

function runtimeManifest(version: string, key: string) {
  const platform =
    process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const requiredPackages = resolveNativeDependencyTarget(platform, arch).requiredPackages;
  const dependencies = resolveServerRuntimeDependencies(
    serverPackage.dependencies,
    rootPackage.workspaces.catalog,
  );
  return {
    name: `tabs-server-runtime-${key}`,
    private: true,
    version,
    packageManager: rootPackage.packageManager,
    dependencies,
    overrides: rootPackage.overrides,
    requiredPackages,
  };
}

async function linuxLibraries(
  binary: string,
  content: string,
  libatomic?: string,
  notice?: string,
) {
  const { stdout } = await run("ldd", [binary], { env: { PATH: process.env.PATH, LC_ALL: "C" } });
  if (!/^\s*libatomic\.so\.1\s/m.test(stdout)) {
    if (libatomic || notice) throw new Error("This Node build does not link libatomic.");
    return;
  }
  if (!libatomic || !notice) {
    throw new Error("This Node build links libatomic. Supply --libatomic and --libatomic-notice.");
  }
  const lib = join(content, "lib");
  await mkdir(lib);
  await copyFile(libatomic, join(lib, "libatomic.so.1"));
  await copyFile(notice, join(lib, "libatomic.so.1.LICENSE"));
  await run("patchelf", ["--add-rpath", "$ORIGIN/lib", binary]);
  const linked = await run("ldd", [binary], { env: { PATH: process.env.PATH, LC_ALL: "C" } });
  if (!linked.stdout.includes(`libatomic.so.1 => ${join(lib, "libatomic.so.1")}`)) {
    throw new Error(`The executable did not resolve the staged libatomic.\n${linked.stdout}`);
  }
}

async function makeExecutable(
  scratch: string,
  content: string,
  executable: string,
  postject: string,
) {
  // Keep chunks and workers on disk so Node retains normal ESM and native package resolution.
  const bootstrap = join(scratch, "bootstrap.cjs");
  const blob = join(scratch, "sea.blob");
  const config = join(scratch, "sea.json");
  const binary = join(content, executable);
  await writeFile(
    bootstrap,
    `const { dirname, join } = require("node:path");
const { pathToFileURL } = require("node:url");
const entry = pathToFileURL(join(dirname(process.execPath), "dist", "serverEntrypoint.mjs")).href;
import(entry).then(({ runServerEntrypoint }) => runServerEntrypoint(process.argv.slice(2)))
  .catch((error) => { console.error(error); process.exitCode = 1; });
`,
  );
  await writeFile(
    config,
    JSON.stringify({
      main: "bootstrap.cjs",
      output: "sea.blob",
      disableExperimentalSEAWarning: true,
      useCodeCache: false,
      execArgvExtension: "none",
    }),
  );
  await run(process.execPath, ["--experimental-sea-config", config], {
    cwd: scratch,
    timeout: 60_000,
  });
  await copyFile(process.execPath, binary);
  await chmod(binary, 0o755);
  const mac = process.platform === "darwin";
  if (mac) await run("codesign", ["--remove-signature", binary]);
  await run(
    process.execPath,
    [
      postject,
      binary,
      "NODE_SEA_BLOB",
      blob,
      "--sentinel-fuse",
      "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
      ...(mac ? ["--macho-segment-name", "NODE_SEA"] : []),
    ],
    { timeout: 120_000 },
  );
  if (mac) {
    await run("codesign", [
      "--force",
      "--sign",
      "-",
      "--timestamp=none",
      "--identifier",
      "tabs",
      binary,
    ]);
  }
  return binary;
}

async function pack(scratch: string, content: string, target: ReturnType<typeof archiveTarget>) {
  const list = [target.stem];
  for await (const relative of archiveTree(content)) {
    const file = join(content, relative);
    const info = await lstat(file);
    if (info.isSymbolicLink()) {
      await lutimes(file, archiveTime, archiveTime);
    } else {
      await chmod(file, info.isDirectory() || info.mode & 0o111 ? 0o755 : 0o644);
      await utimes(file, archiveTime, archiveTime);
    }
    list.push(`${target.stem}/${relative}`);
  }
  await chmod(content, 0o755);
  await utimes(content, archiveTime, archiveTime);
  const archivePath = join(scratch, target.file);
  const entryList = join(scratch, "entries");
  await writeFile(entryList, `${list.join("\0")}\0`);
  const windows = process.platform === "win32";
  const args = [
    "-cf",
    windows ? archivePath : "-",
    "--format",
    windows ? "zip" : "paxr",
    "--no-acls",
    "--no-xattrs",
    "--no-fflags",
    ...(process.platform === "darwin" ? ["--no-mac-metadata"] : []),
    "--uid",
    "0",
    "--gid",
    "0",
    "--uname",
    "root",
    "--gname",
    "root",
    "-n",
    "--null",
    "-T",
    entryList,
  ];
  const env = { ...process.env, TZ: "UTC" };
  if (windows) {
    await run(target.tar, args, { cwd: scratch, env });
  } else {
    const tar = spawn(target.tar, args, {
      cwd: scratch,
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exited = new Promise<void>((ok, fail) => {
      tar.once("error", fail);
      tar.once("close", (code) => (code === 0 ? ok() : fail(new Error(`tar exited with ${code}`))));
    });
    try {
      await Promise.all([
        exited,
        pipeline(tar.stdout, createGzip({ level: 6 }), createWriteStream(archivePath)),
      ]);
    } catch (error) {
      tar.kill();
      throw error;
    }
  }
  return archivePath;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      version: { type: "string", default: serverPackage.version },
      "dist-dir": { type: "string", default: join(repo, "apps/server/dist") },
      "output-dir": { type: "string" },
      "dependencies-from": { type: "string" },
      "node-sha256": { type: "string" },
      "node-license": { type: "string" },
      postject: { type: "string" },
      libatomic: { type: "string" },
      "libatomic-notice": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(`Usage:
  build-server-archive.ts manifest [--version VERSION]
  build-server-archive.ts build --dependencies-from DIR --output-dir DIR
    --node-sha256 SHA256 --node-license FILE --postject FILE
    [--version VERSION] [--dist-dir DIR] [--libatomic FILE --libatomic-notice FILE]`);
    return;
  }
  const version = values.version;
  const target = archiveTarget(version);
  const { requiredPackages, ...manifest } = runtimeManifest(version, target.key);
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  if (positionals.length === 1 && positionals[0] === "manifest") {
    process.stdout.write(manifestJson);
    return;
  }
  const deps = values["dependencies-from"];
  const nodeSha = values["node-sha256"];
  const nodeLicense = values["node-license"];
  const postject = values.postject;
  const output = values["output-dir"];
  if (
    positionals.length !== 1 ||
    positionals[0] !== "build" ||
    !deps ||
    !nodeSha ||
    !nodeLicense ||
    !postject ||
    !output
  ) {
    throw new Error("Missing archive build inputs. Run with --help.");
  }
  if (
    process.versions.node.split(".")[0] !== "24" ||
    (process.config.variables as Record<string, unknown>).node_shared ||
    !/^[0-9a-f]{64}$/.test(nodeSha) ||
    (await sha256(process.execPath)) !== nodeSha
  ) {
    throw new Error(
      "Run the build with the pinned, standalone Node 24 binary matching --node-sha256.",
    );
  }
  if (process.platform !== "linux" && (values.libatomic || values["libatomic-notice"])) {
    throw new Error("libatomic inputs are only accepted for Linux.");
  }

  const dist = resolve(values["dist-dir"]);
  const nodeModules = resolve(deps, "node_modules");
  const monitor = join("resource-monitor", target.key, target.monitor);
  await Promise.all([
    requireFile(join(dist, "serverEntrypoint.mjs")),
    requireFile(join(dist, "client/index.html")),
    requireFile(join(dist, monitor)),
    requireFile(resolve(deps, "bun.lock")),
    ...[...Object.keys(manifest.dependencies), ...requiredPackages].map((name) =>
      requireFile(join(nodeModules, name, "package.json")),
    ),
  ]);
  if ((await readFile(resolve(deps, "package.json"), "utf8")) !== manifestJson) {
    throw new Error("The dependency stage package.json must match the generated manifest.");
  }
  const outputDir = resolve(output);
  await mkdir(outputDir, { recursive: true });
  const scratch = await mkdtemp(join(outputDir, ".tabs-server-archive-"));
  try {
    const content = join(scratch, target.stem);
    await mkdir(content);
    await cp(dist, join(content, "dist"), { recursive: true, verbatimSymlinks: true });
    await cp(nodeModules, join(content, "node_modules"), {
      recursive: true,
      verbatimSymlinks: true,
    });
    await copyFile(join(repo, "LICENSE"), join(content, "LICENSE"));
    await copyFile(nodeLicense, join(content, "NODE-LICENSE"));
    const binary = await makeExecutable(scratch, content, target.executable, resolve(postject));
    if (process.platform === "linux") {
      await linuxLibraries(binary, content, values.libatomic, values["libatomic-notice"]);
    }
    const archive = await pack(scratch, content, target);
    const checksums = join(scratch, CLI_RELEASE_CHECKSUMS_FILE);
    await writeFile(checksums, `${await sha256(archive)}  ${target.file}\n`);
    await rename(archive, join(outputDir, target.file));
    await rename(checksums, join(outputDir, CLI_RELEASE_CHECKSUMS_FILE));
    console.log(join(outputDir, target.file));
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
