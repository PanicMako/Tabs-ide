import type { ServerSettingsPatch } from "@tabs/contracts";
import { validateBitbucketAccountEmail } from "@tabs/shared/sourceControl";

export {
  encodeSourceControlTokenForEnvironment as encodeBitbucketTokenForEnvironment,
  resolveSelectedSourceControlEnvironment as resolveSelectedBitbucketEnvironment,
  resolveSourceControlEnvironments as resolveBitbucketEnvironments,
} from "./sourceControlEnvironmentSettings";

export type BitbucketEmailSavePlan =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      readonly normalized: string;
      readonly changed: boolean;
      readonly patch: ServerSettingsPatch;
    };

/**
 * Plans a standalone update for the non-secret `bitbucket.email` option without
 * modifying stored secret tokens.
 */
export function planBitbucketEmailSave(draft: string, savedEmail: string): BitbucketEmailSavePlan {
  const validation = validateBitbucketAccountEmail(draft);
  if (!validation.valid) {
    return {
      ok: false,
      error: validation.error ?? "Enter a valid Atlassian account email address.",
    };
  }
  return {
    ok: true,
    normalized: validation.normalized,
    changed: validation.normalized !== savedEmail,
    patch: { bitbucket: { email: validation.normalized } },
  };
}
