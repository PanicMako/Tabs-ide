import type { GitCafeSettings, NativeApi } from "@tabs/contracts";
import {
  prepareSourceControlTokenForEnvironment,
  readPinnedSourceControlConfig,
} from "./sourceControlEnvironmentSettings";

type SettingsApi = Pick<NativeApi["server"], "getConfig" | "updateSettings">;

export async function saveGitCafeToken(input: {
  readonly api: SettingsApi;
  readonly environmentId: string;
  readonly isCurrentConnection: () => boolean;
  readonly field: keyof GitCafeSettings;
  readonly draft: string;
}) {
  const owner = await readPinnedSourceControlConfig(
    input.api,
    input.environmentId,
    input.isCurrentConnection,
  );
  if (owner === null) return { ok: false, reason: "connection-changed" } as const;
  const token = prepareSourceControlTokenForEnvironment(
    input.draft,
    owner.settings.secretProviders,
  );
  if (token === null) return { ok: false, reason: "missing-secret-provider" } as const;
  const saved = await input.api.updateSettings({ gitcafe: { [input.field]: token } });
  return { ok: true, settings: saved.gitcafe } as const;
}
