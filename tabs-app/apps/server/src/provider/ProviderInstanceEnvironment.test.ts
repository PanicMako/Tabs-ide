// AppImage cases adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { describe, expect, it } from "vitest";

import { HostProcessPlatform, HostProcessHomeDirectory } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "./ProviderInstanceEnvironment";

describe("mergeProviderInstanceEnvironment", () => {
  it("keeps AppImage paths out of a child that extends the server's environment", () => {
    const appDir = "/tmp/.mount_tabs";
    const parent = {
      APPIMAGE: "/home/user/Tabs.AppImage",
      APPDIR: appDir,
      ARGV0: "/home/user/Tabs.AppImage",
      OWD: "/home/user",
      PATH: `${appDir}/usr/bin:/usr/bin:${appDir}-other/bin:${appDir}/../user`,
      LD_LIBRARY_PATH: `${appDir}/lib;/usr/lib:${appDir}/other`,
      LD_PRELOAD: `${appDir}/lib/shim.so /opt/lib/user.so`,
      LD_AUDIT: `${appDir}/lib/audit.so`,
      XDG_DATA_DIRS: `/tmp//./.mount_tabs/share:/usr/share`,
      GSETTINGS_SCHEMA_DIR: `${appDir}/share/schemas`,
      CUSTOM: "keep-me",
    };
    const overlay = mergeProviderInstanceEnvironment(undefined, parent);
    // Model the spawner's overlay followed by Node dropping undefined values.
    const child = Object.fromEntries(
      Object.entries({ ...parent, ...overlay }).filter(([, value]) => value !== undefined),
    );
    expect(child).toEqual({
      PATH: `/usr/bin:${appDir}-other/bin:${appDir}/../user`,
      LD_LIBRARY_PATH: "/usr/lib",
      LD_PRELOAD: "/opt/lib/user.so",
      XDG_DATA_DIRS: "/usr/share",
      CUSTOM: "keep-me",
    });
    expect(parent.APPDIR).toBe(appDir);
    expect(parent.PATH.startsWith(appDir)).toBe(true);
  });

  it("preserves explicit provider settings and unrelated host loader paths", () => {
    const parent = {
      APPDIR: "/tmp/mount",
      LD_LIBRARY_PATH: "/tmp/mount/lib",
      LD_PRELOAD: "/vendor/preload.so",
      PATH: "/tmp/mount/bin:/bin",
    };
    const overlay = mergeProviderInstanceEnvironment(
      [
        { name: "LD_LIBRARY_PATH", value: "/user/lib", sensitive: false },
        { name: "PATH", value: "", sensitive: false },
      ],
      parent,
    );
    expect(overlay.LD_LIBRARY_PATH).toBe("/user/lib");
    expect(overlay.LD_PRELOAD).toBe("/vendor/preload.so");
    expect(overlay.PATH).toBe("");
    expect(overlay).toHaveProperty("APPDIR", undefined);
  });

  it("retains current-directory search entries and leaves non-AppImage hosts alone", () => {
    const parent = { OWD: "ordinary", PATH: "/bin", LD_LIBRARY_PATH: "/lib" };
    expect(mergeProviderInstanceEnvironment([], parent)).toBe(parent);
    const overlay = mergeProviderInstanceEnvironment(undefined, {
      APPDIR: "/bundle",
      PATH: ":/bundle/bin",
      LD_LIBRARY_PATH: "/bundle/lib",
    });
    expect(overlay.PATH).toBe(":");
    expect(overlay).toHaveProperty("LD_LIBRARY_PATH", undefined);
    expect(mergeProviderInstanceEnvironment(undefined, { APPDIR: "/", PATH: "/bin" }).PATH).toBe(
      "/bin",
    );
  });

  it("overrides inherited environment values and preserves empty strings", () => {
    expect(
      mergeProviderInstanceEnvironment(
        [
          { name: "OPENROUTER_API_KEY", value: "sk-or-test", sensitive: true },
          { name: "ANTHROPIC_API_KEY", value: "", sensitive: false },
        ],
        { ANTHROPIC_API_KEY: "inherited", PATH: "/bin" },
      ),
    ).toMatchObject({
      OPENROUTER_API_KEY: "sk-or-test",
      ANTHROPIC_API_KEY: "",
      PATH: "/bin",
    });
  });
});

describe("withVendorCliInstallPath", () => {
  const append = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform = "linux") =>
    Effect.runSync(
      withVendorCliInstallPath(env).pipe(
        Effect.provideService(HostProcessPlatform, platform),
        Effect.provideService(HostProcessHomeDirectory, "/home/test"),
      ),
    );

  it("preserves precedence and does not modify the parent PATH", () => {
    const env = { PATH: "/mine:/usr/bin" };
    const result = append(env);
    expect(result.PATH).toBe("/mine:/usr/bin:/home/test/.local/bin");
    expect(env.PATH).toBe("/mine:/usr/bin");
    expect(append(result)).toBe(result);
  });

  it("respects disabled paths and prevents separators in HOME from adding entries", () => {
    for (const env of [{}, { PATH: "" }, { PATH: "/bin", HOME: "/one:/two" }]) {
      expect(append(env)).toBe(env);
    }
  });

  it("avoids duplicate Windows paths regardless of case, slashes and trailing separators", () => {
    const env = { Path: "C:\\First;c:/user/.local/bin/", USERPROFILE: "C:\\User" };
    const result = append(env, "win32");
    expect(result.Path).toBe(
      env.Path +
        ";C:\\User\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin;C:\\User\\AppData\\Local\\agy\\bin",
    );
    expect(append(result, "win32")).toBe(result);
  });
});
