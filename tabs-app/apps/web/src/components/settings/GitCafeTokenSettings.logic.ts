import type { GitCafeSettings, NativeApi } from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";

import { encodeSourceControlTokenForEnvironment } from "./sourceControlEnvironmentSettings";

type SettingsApi = Pick<NativeApi["server"], "getConfig" | "updateSettings">;

export async function saveGitCafeToken(input: {
  readonly api: SettingsApi;
  readonly environmentId: string;
  readonly isCurrentConnection: () => boolean;
  readonly field: keyof GitCafeSettings;
  readonly draft: string;
}) {
  const owner = await input.api.getConfig();
  if (owner.environment.environmentId !== input.environmentId || !input.isCurrentConnection()) {
    return { ok: false, reason: "connection-changed" } as const;
  }
  const draft = input.draft.trim();
  const token = encodeSourceControlTokenForEnvironment(draft, owner.settings.secretProviders);
  if (
    token === draft &&
    builtInSecretProviderDefinitions.definitions.some((definition) => definition.isReference(draft))
  ) {
    return { ok: false, reason: "missing-secret-provider" } as const;
  }
  const saved = await input.api.updateSettings({ gitcafe: { [input.field]: token } });
  return { ok: true, settings: saved.gitcafe } as const;
}
