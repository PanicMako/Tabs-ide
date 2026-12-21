// CI defaults adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TABS_ANALYTICS_PROJECT } from "./ProjectConfig.ts";

const runners = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "TRAVIS",
  "BUILDKITE",
  "JENKINS_URL",
  "TEAMCITY_VERSION",
  "TF_BUILD",
  "BITBUCKET_BUILD_NUMBER",
  "CODEBUILD_BUILD_ID",
  "DRONE",
  "APPVEYOR",
  "VITEST",
] as const;

// Both product analytics and the separately authorized feedback tool must
// respect the same machine-wide opt-outs. A legacy switch may only disable.
export const telemetryDestination = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  if (settings.managedPolicy?.limits?.telemetry === false) return null;
  const env = yield* HostProcessEnvironment;
  const options = yield* Config.all({
    enabled: Config.boolean("TABS_TELEMETRY_ENABLED").pipe(Config.option),
    legacy: Config.boolean("T3CODE_TELEMETRY_ENABLED").pipe(Config.withDefault(true)),
    doNotTrack: Config.boolean("DO_NOT_TRACK").pipe(Config.withDefault(false)),
    // Config.fromEnv treats empty strings as missing. An explicit empty key
    // must never silently select the key bundled with the application.
    key: Config.string("TABS_POSTHOG_KEY").pipe(
      Config.withDefault(env.TABS_POSTHOG_KEY ?? TABS_ANALYTICS_PROJECT.key),
    ),
    host: Config.string("TABS_POSTHOG_HOST").pipe(
      Config.withDefault(env.TABS_POSTHOG_HOST ?? TABS_ANALYTICS_PROJECT.host),
    ),
  });
  if (!options.legacy || options.doNotTrack || !options.key.trim()) return null;
  if (Option.isSome(options.enabled)) {
    if (!options.enabled.value) return null;
  } else {
    if ((yield* ServerConfig).devUrl !== undefined) return null;
    for (const name of runners) {
      const value = (yield* Config.string(name).pipe(Config.withDefault(""))).trim().toLowerCase();
      if (value && value !== "false" && value !== "0") return null;
    }
  }
  const url = URL.parse(options.host.trim());
  if (!url || url.username || url.password || url.search || url.hash) return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  return { host: url.href.replace(/\/+$/u, ""), key: options.key.trim() };
}).pipe(Effect.orElseSucceed(() => null));
