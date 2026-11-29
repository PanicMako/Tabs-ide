import { useAtomValue } from "@effect/atom-react";
import { QueryClientContext } from "@tanstack/react-query";
import type { ServerSettingsPatch } from "@tabs/contracts";
import { useContext, useEffect, useState } from "react";

import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { useUpdateSettings } from "../../hooks/useSettings";
import { useT } from "../../i18n/I18nProvider";
import { useServerConfig } from "../../state/settings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SimpleSelect } from "../ui/simple-select";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import "./source-control-settings.css";
import {
  encodeBitbucketTokenForEnvironment,
  planBitbucketEmailSave,
  resolveBitbucketEnvironments,
  resolveSelectedBitbucketEnvironment,
} from "./BitbucketTokenSettings.logic";

export interface BitbucketTokenSettingsProps {
  readonly readOnly?: boolean;
  readonly onPrimaryChanged?: (() => void) | undefined;
}

/**
 * Bitbucket host settings and credentials for the selected server environment,
 * used before the `T3CODE_BITBUCKET_*` variables. The server keeps tokens in its
 * secret store and only tells clients that one is set. A token can be an `op://`
 * reference, which the owning server reads from its secret provider on each request.
 */
export function BitbucketTokenSettings({
  readOnly = false,
  onPrimaryChanged,
}: BitbucketTokenSettingsProps = {}) {
  const t = useT();
  const primary = useServerConfig();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const { updateSettings: updatePrimarySettings } = useUpdateSettings();
  const queryClient = useContext(QueryClientContext);

  const environments = resolveBitbucketEnvironments(primary, remotes);
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<string | null>(null);
  const selectedEnvironment = resolveSelectedBitbucketEnvironment(
    environments,
    selectedEnvironmentId,
  );
  const activeEnvironmentId = selectedEnvironment?.environmentId ?? selectedEnvironmentId;
  const isSelectedConnected = Boolean(
    selectedEnvironment &&
    (selectedEnvironment.isPrimary || connectedEnvironmentApi(selectedEnvironment.environmentId)),
  );
  const bitbucket = selectedEnvironment?.config.settings.bitbucket;
  const secretProviders = selectedEnvironment?.config.settings.secretProviders;

  const savedEmail = bitbucket?.email ?? "";
  const hasAccess = (bitbucket?.accessToken ?? "").length > 0;
  const hasApi = (bitbucket?.apiToken ?? "").length > 0;

  const [emailDraft, setEmailDraft] = useState(savedEmail);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [accessDraft, setAccessDraft] = useState("");
  const [apiDraft, setApiDraft] = useState("");

  useEffect(() => {
    setEmailDraft(savedEmail);
    setEmailError(null);
  }, [activeEnvironmentId, savedEmail]);
  useEffect(() => {
    setSaveError(null);
    setAccessDraft("");
    setApiDraft("");
  }, [activeEnvironmentId, isSelectedConnected]);

  const applyPatch = async (patch: ServerSettingsPatch): Promise<boolean> => {
    if (readOnly || saving || !selectedEnvironment || !isSelectedConnected) return false;
    setSaving(true);
    setSaveError(null);
    try {
      if (selectedEnvironment.isPrimary) {
        const ok = await updatePrimarySettings(patch);
        if (!ok) {
          setSaveError(t("Could not save Bitbucket settings on the server."));
          return false;
        }
        onPrimaryChanged?.();
        void queryClient?.invalidateQueries({
          queryKey: ["source-control-discovery", activeEnvironmentId],
        });
        return true;
      }

      const api = connectedEnvironmentApi(selectedEnvironment.environmentId);
      if (!api) {
        setSaveError(t("The environment disconnected before Bitbucket settings could be saved."));
        return false;
      }
      const owner = await api.server.getConfig();
      if (
        owner.environment.environmentId !== selectedEnvironment.environmentId ||
        connectedEnvironmentApi(selectedEnvironment.environmentId) !== api
      ) {
        setSaveError(t("The Bitbucket environment changed before the settings could be saved."));
        return false;
      }
      const saved = await api.server.updateSettings(patch);
      applyRemoteSettingsFields(
        selectedEnvironment.environmentId,
        selectedEnvironment.config.settings,
        {
          bitbucket: saved.bitbucket,
        },
      );
      void queryClient?.invalidateQueries({
        queryKey: ["source-control-discovery", selectedEnvironment.environmentId],
      });
      return true;
    } catch (error) {
      setSaveError(
        error instanceof Error && /settings:write|permission|forbidden/i.test(error.message)
          ? t("This connection needs permission to write settings.")
          : t("Could not save Bitbucket settings on this environment."),
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveEmail = async () => {
    const plan = planBitbucketEmailSave(emailDraft, savedEmail);
    if (!plan.ok) {
      setEmailError(t(plan.error));
      return;
    }
    setEmailError(null);
    if (!plan.changed) return;
    await applyPatch(plan.patch);
  };

  const clearEmail = async () => {
    setEmailError(null);
    if (savedEmail.length === 0) {
      setEmailDraft("");
      return;
    }
    const ok = await applyPatch({ bitbucket: { email: "" } });
    if (ok) setEmailDraft("");
  };

  const saveAccessToken = async () => {
    const token = encodeBitbucketTokenForEnvironment(accessDraft, secretProviders);
    if (!token) return;
    const ok = await applyPatch({ bitbucket: { accessToken: token } });
    if (ok) setAccessDraft("");
  };

  const saveApiToken = async () => {
    const token = encodeBitbucketTokenForEnvironment(apiDraft, secretProviders);
    if (!token) return;
    const ok = await applyPatch({ bitbucket: { apiToken: token } });
    if (ok) setApiDraft("");
  };

  const controlsDisabled = saving || !isSelectedConnected;
  const showEnvironmentRow = environments.length > 1 || selectedEnvironmentId !== null;
  const environmentOptions = environments.map((entry) => ({
    value: entry.environmentId,
    label: entry.label,
  }));
  if (!selectedEnvironment && selectedEnvironmentId) {
    environmentOptions.push({ value: selectedEnvironmentId, label: t("Disconnected environment") });
  }

  return (
    <SettingsSection
      title="Bitbucket"
      description={
        !isSelectedConnected
          ? activeEnvironmentId
            ? t(
                "This environment is disconnected. Reconnect it to view or update Bitbucket credentials.",
              )
            : t("Connect an environment to manage Bitbucket credentials.")
          : undefined
      }
    >
      {showEnvironmentRow ? (
        <SettingsRow
          title={t("Environment")}
          description={t("Choose which connected server stores these Bitbucket settings.")}
          control={
            <SimpleSelect
              aria-label={t("Bitbucket environment")}
              value={activeEnvironmentId ?? ""}
              onValueChange={(value) => setSelectedEnvironmentId(value)}
              disabled={saving}
              options={environmentOptions}
            />
          }
        />
      ) : null}

      <SettingsRow
        title={t("Access token")}
        description={
          hasAccess
            ? t("Saved on the server. It is never shown again. It wins over an API token.")
            : t("Optional. A repository or workspace access token, or an op:// reference.")
        }
        control={
          readOnly ? null : hasAccess ? (
            <Button
              size="sm"
              variant="outline"
              disabled={controlsDisabled}
              onClick={() => void applyPatch({ bitbucket: { accessToken: "" } })}
            >
              {t("Remove token")}
            </Button>
          ) : (
            <form
              aria-label={t("Bitbucket access token settings")}
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void saveAccessToken();
              }}
            >
              <Input
                type="password"
                autoComplete="off"
                aria-label={t("Bitbucket access token")}
                placeholder={t("Paste token or op:// reference")}
                value={accessDraft}
                disabled={controlsDisabled}
                onChange={(event) => {
                  setAccessDraft(event.target.value);
                  setSaveError(null);
                }}
                className="w-52"
              />
              <Button
                size="sm"
                type="submit"
                disabled={controlsDisabled || accessDraft.trim().length === 0}
              >
                {t("Save")}
              </Button>
            </form>
          )
        }
      />

      <SettingsRow
        title={t("Atlassian account email")}
        description={
          savedEmail
            ? t("Saved as {email}. Used with an API token when no access token is set.", {
                email: savedEmail,
              })
            : t("Optional. Required alongside a Bitbucket API token for Basic authentication.")
        }
        control={
          readOnly ? null : (
            <form
              aria-label={t("Atlassian account email settings")}
              className="flex flex-wrap items-center gap-2"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void saveEmail();
              }}
            >
              <Input
                type="email"
                autoComplete="off"
                aria-label={t("Atlassian account email")}
                aria-invalid={emailError !== null}
                placeholder="name@company.com"
                value={emailDraft}
                disabled={controlsDisabled}
                onChange={(event) => {
                  setEmailDraft(event.target.value);
                  if (emailError) setEmailError(null);
                  if (saveError) setSaveError(null);
                }}
                className="w-52"
              />
              {savedEmail.length > 0 ? (
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={controlsDisabled}
                  onClick={() => void clearEmail()}
                >
                  {t("Clear")}
                </Button>
              ) : null}
              <Button
                size="sm"
                type="submit"
                disabled={controlsDisabled || emailDraft.trim() === savedEmail}
              >
                {t("Save")}
              </Button>
            </form>
          )
        }
      >
        {emailError ? (
          <p role="alert" className="sc-meta mt-2 text-destructive">
            {emailError}
          </p>
        ) : null}
      </SettingsRow>

      <SettingsRow
        title={t("API token")}
        description={
          hasApi
            ? savedEmail
              ? t("Saved on the server for {email}. It is never shown again.", {
                  email: savedEmail,
                })
              : t("Saved on the server. Set an Atlassian account email above to use it.")
            : t("Optional. Paired with your Atlassian account email, or an op:// reference.")
        }
        control={
          readOnly ? null : hasApi ? (
            <Button
              size="sm"
              variant="outline"
              disabled={controlsDisabled}
              onClick={() => void applyPatch({ bitbucket: { apiToken: "" } })}
            >
              {t("Remove token")}
            </Button>
          ) : (
            <form
              aria-label={t("Bitbucket API token settings")}
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void saveApiToken();
              }}
            >
              <Input
                type="password"
                autoComplete="off"
                aria-label={t("Bitbucket API token")}
                placeholder={t("Token or op:// reference")}
                value={apiDraft}
                disabled={controlsDisabled}
                onChange={(event) => {
                  setApiDraft(event.target.value);
                  setSaveError(null);
                }}
                className="w-48"
              />
              <Button
                size="sm"
                type="submit"
                disabled={controlsDisabled || apiDraft.trim().length === 0}
              >
                {t("Save")}
              </Button>
            </form>
          )
        }
      />
      {saveError && (
        <p role="alert" className="sc-status" data-tone="error">
          {saveError}
        </p>
      )}
    </SettingsSection>
  );
}
