import { describe, expect, it } from "vitest";

import { HostProcessPlatform, HostProcessHomeDirectory } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "./ProviderInstanceEnvironment";

describe("mergeProviderInstanceEnvironment", () => {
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
