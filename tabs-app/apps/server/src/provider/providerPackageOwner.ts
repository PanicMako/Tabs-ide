// Package-manager ownership adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import type { ProviderMaintenanceResolutionContext } from "./providerMaintenance.modern.ts";

interface PackageUpdate {
  readonly updateExecutable: string;
  readonly updateArgs: ReadonlyArray<string>;
  readonly updateLockKey: string;
  readonly env: NodeJS.ProcessEnv;
}

type Owner = "bun" | "pnpm" | "vp" | "volta" | "yarn";
type Root = { tool: Owner; directory: string };

const bin = (path: string) => /^bin\/[^/]+$/u.test(path);
const defaultHome =
  /^(.*)\/(?:\.bun|\.volta|\.vite-plus|\.config\/yarn|\.local\/share\/(?:vite-plus|pnpm)|library\/pnpm|appdata\/local\/(?:vite-plus|pnpm|volta|yarn\/data))\//iu;
const ownerHint =
  /\/(?:\.bun|\.volta|\.vite-plus|vite-plus\/bin|pnpm\/global|yarn\/(?:data\/)?global|volta\/bin)\/|\/volta-shim(?:\.exe)?$/iu;
const unsafe = /[\r\n]|\/\.{1,2}(?:\/|$)/u;

// Volta's shim dispatches by filename. The image proves the expected package
// exists in this account, and only the exact stock forwarding scripts qualify.
const ownsVoltaShim = Effect.fn("providerPackageOwner.ownsVoltaShim")(
  function* (image: string, file: string, nativeShim: boolean) {
    const fs = yield* FileSystem.FileSystem;
    if ((yield* fs.stat(image)).type !== "Directory") return false;
    if (nativeShim) return true;
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Number(info.size) > 1024) return false;
    const source = yield* collectUint8StreamText({
      stream: fs.stream(file, { bytesToRead: 1025 }),
      maxBytes: 1024,
    });
    if (source.invalidUtf8 || source.truncated) return false;
    const script = source.text.replaceAll("\r\n", "\n").replace(/\n$/u, "");
    return (
      script === "@echo off\nvolta run %~n0 %*" ||
      script === '#!/bin/bash\nvolta run "$(basename $0)" "$@"'
    );
  },
  Effect.orElseSucceed(() => false),
);

/** Called after resolving forwarding shims. A known but unproven global must
 * stay manual: a native fallback could silently update a different installation. */
export const resolvePackageOwner = Effect.fn("resolvePackageOwner")(function* (
  context: ProviderMaintenanceResolutionContext,
  packageName: string,
): Effect.fn.Return<PackageUpdate | "manual" | null, never, FileSystem.FileSystem> {
  const windows = context.platform === "win32";
  const slash = (value: string) => (windows ? value.replaceAll("\\", "/") : value);
  const key = (value: string) => (windows ? value.toLowerCase() : value);
  const native = (value: string) => (windows ? value.replaceAll("/", "\\") : value);
  const absolute = (value: string) =>
    /^(?:[a-z]:)?\//iu.test(value) && !unsafe.test(value) && !value.includes("\0");
  const resolved = slash(context.resolvedCommandPath);
  const real = slash(context.realCommandPath);
  if (
    !absolute(resolved) ||
    !absolute(real) ||
    !/^(?:@[\w.-]+\/)?[\w][\w.-]*$/u.test(packageName)
  ) {
    return "manual";
  }
  const env = windows
    ? Object.fromEntries(
        Object.entries(context.env).map(([name, value]) => [name.toUpperCase(), value]),
      )
    : context.env;
  const read = (name: string) => {
    const value = env[name];
    return value && slash(value).replace(/\/+$/u, "");
  };
  const matches: Root[] = [];
  const add = (tool: Owner, directory: string | undefined) => {
    if (!directory || !absolute(directory)) return;
    const prefix = key(directory) + "/";
    if (key(resolved).startsWith(prefix) || key(real).startsWith(prefix)) {
      if (!matches.some((root) => root.tool === tool && key(root.directory) === key(directory))) {
        matches.push({ tool, directory });
      }
    }
  };

  add("bun", read("BUN_INSTALL"));
  add("pnpm", read("PNPM_HOME"));
  add("vp", read("VP_HOME"));
  add("volta", read("VOLTA_HOME"));
  // A sparse service environment may omit HOME. In that case accept only
  // conventional installation layouts, never a bare project named "pnpm".
  const base =
    (windows && read("USERPROFILE")) ||
    read("HOME") ||
    defaultHome.exec(resolved)?.[1] ||
    defaultHome.exec(real)?.[1];
  if (base) {
    add("bun", base + "/.bun");
    add("vp", base + "/.vite-plus");
    add("volta", base + "/.volta");
    if (!windows) {
      add("pnpm", base + "/Library/pnpm");
      add("pnpm", base + "/.local/share/pnpm");
      add("vp", base + "/.local/share/vite-plus");
      add("yarn", base + "/.config/yarn");
    }
  }
  if (windows) {
    const local = read("LOCALAPPDATA") || (base && base + "/AppData/Local");
    if (local) {
      add("pnpm", local + "/pnpm");
      add("vp", local + "/vite-plus");
      add("volta", local + "/Volta");
      add("yarn", local + "/Yarn/Data");
    }
    if (!local) add("volta", /^(.*\/volta)\/bin\//iu.exec(resolved)?.[1]);
  } else {
    const data = read("XDG_DATA_HOME");
    const config = read("XDG_CONFIG_HOME");
    if (data) {
      add("pnpm", data + "/pnpm");
      add("vp", data + "/vite-plus");
    }
    if (config) add("yarn", config + "/yarn");
  }
  const owner = matches[0];
  if (!owner)
    return [resolved, real].some((file) => defaultHome.test(file) || ownerHint.test(file))
      ? "manual"
      : null;
  if (matches.length !== 1 || /\/node_modules\//iu.test(owner.directory + "/")) return "manual";
  const { tool, directory } = owner;
  const relative = (file: string, root: string) =>
    key(file).startsWith(key(root) + "/") ? key(file.slice(root.length + 1)) : null;
  const link = relative(resolved, directory);
  if (
    !link &&
    (ownerHint.test(resolved) || defaultHome.test(resolved) || /\/node_modules\//iu.test(resolved))
  )
    return "manual";
  let target = relative(real, directory);
  if (!target) {
    // The home or one of its parents may itself be a symlink.
    const fs = yield* FileSystem.FileSystem;
    const canonical = yield* fs.realPath(native(directory)).pipe(Effect.orElseSucceed(() => null));
    if (canonical && !/\/node_modules\//iu.test(slash(canonical) + "/"))
      target = relative(real, slash(canonical));
  }
  if (!target) return "manual";

  const pkg = key(packageName);
  const packageEntry = (entry: string, prefix: string) => {
    const start = prefix + pkg + "/";
    return (
      entry.startsWith(start) && !entry.slice(start.length).split("/").includes("node_modules")
    );
  };

  const root = native(directory);
  const spec = packageName + "@latest";
  const action = (args: string[], lock: string, env: NodeJS.ProcessEnv): PackageUpdate => ({
    updateExecutable: tool,
    updateArgs: args,
    updateLockKey: lock,
    env,
  });
  switch (tool) {
    case "bun": {
      const owns = (file: string) =>
        bin(file) || packageEntry(file, "install/global/node_modules/");
      if ((link && !owns(link)) || !owns(target)) return "manual";
      // With XDG_CACHE_HOME, Bun can otherwise select a different global install.
      return action(["i", "-g", spec], "bun-global", { BUN_INSTALL: root });
    }
    case "pnpm": {
      const owns = (file: string) => {
        if (!file.includes("/") || bin(file)) return true;
        // v11 introduces a per-install hash between the global version and node_modules.
        const entry = /^global\/(?:\d+|v\d+\/[\w.-]+)\/node_modules\/(.+)$/u.exec(file)?.[1];
        if (!entry) return false;
        const store = /^\.pnpm\/([^/]+)\/node_modules\/(.+)$/u.exec(entry);
        return store
          ? store[1]!.startsWith(pkg.replace("/", "+") + "@") && packageEntry(store[2]!, "")
          : packageEntry(entry, "");
      };
      if ((link && !owns(link)) || !owns(target)) return "manual";
      return action(["add", "-g", spec], "pnpm-global", { PNPM_HOME: root });
    }
    case "vp": {
      if (
        (link && !bin(link)) ||
        !(
          bin(target) ||
          /^(?:current|versions\/[^/]+)\/bin\/vp(?:\.exe)?$/u.test(target) ||
          packageEntry(target, "packages/" + pkg + "/lib/node_modules/")
        )
      )
        return "manual";
      return action(["i", "-g", packageName], "vite-plus-global", { VP_HOME: root });
    }
    case "yarn": {
      if (!packageEntry(target, "global/node_modules/")) return "manual";
      const yarnEnv = windows
        ? { LOCALAPPDATA: native(directory.slice(0, -"/Yarn/Data".length)) }
        : { XDG_CONFIG_HOME: directory.slice(0, -"/yarn".length) };
      return action(["global", "add", spec], "yarn-global", yarnEnv);
    }
    case "volta": {
      if (!link || !bin(link)) return "manual";
      const shim = /^bin\/volta-shim(?:\.exe)?$/u.test(target);
      if (!shim && link !== target) return "manual";
      const image = native(directory + "/tools/image/packages/" + packageName);
      if (!(yield* ownsVoltaShim(image, context.realCommandPath, shim))) return "manual";
      return action(["install", spec], "volta", { VOLTA_HOME: root });
    }
  }
});
