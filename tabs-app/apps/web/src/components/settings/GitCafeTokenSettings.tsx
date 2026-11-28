import { useAtomValue } from "@effect/atom-react";
import { GITCAFE_TOKEN_FIELDS, type GitCafeSettings } from "@tabs/contracts";
import { useState } from "react";

import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { ensureNativeApi } from "~/nativeApi";
import { patchServerSettings, useServerConfig } from "../../state/settings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SimpleSelect } from "../ui/simple-select";
import { saveGitCafeToken } from "./GitCafeTokenSettings.logic";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import {
  resolveSelectedSourceControlEnvironment,
  resolveSourceControlEnvironments,
  type SourceControlEnvironmentOption,
} from "./sourceControlEnvironmentSettings";

export function GitCafeTokenSettings({ readOnly = false }: { readonly readOnly?: boolean } = {}) {
  const primary = useServerConfig();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const environments = resolveSourceControlEnvironments(primary, remotes);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = resolveSelectedSourceControlEnvironment(environments, selectedId);
  const activeId = selected?.environmentId ?? selectedId;
  const connected =
    selected && (selected.isPrimary || connectedEnvironmentApi(selected.environmentId))
      ? selected
      : null;
  const options = environments.map(({ environmentId, label }) => ({
    value: environmentId,
    label,
  }));
  if (!selected && selectedId) {
    options.push({ value: selectedId, label: "Disconnected environment" });
  }

  return (
    <SettingsSection
      title="GitCafe"
      description={
        connected ? undefined : "Connect the environment to manage its GitCafe credentials."
      }
    >
      {environments.length > 1 || selectedId !== null ? (
        <SettingsRow
          title="Environment"
          description="Choose which connected server stores these GitCafe tokens."
          control={
            <SimpleSelect
              aria-label="GitCafe environment"
              value={activeId ?? ""}
              options={options}
              onValueChange={setSelectedId}
            />
          }
        />
      ) : null}
      {connected
        ? Object.entries(GITCAFE_TOKEN_FIELDS).map(([host, field]) => (
            <GitCafeTokenRow
              key={`${connected.environmentId}:${host}`}
              environment={connected}
              field={field}
              host={host}
              readOnly={readOnly}
            />
          ))
        : null}
    </SettingsSection>
  );
}

function GitCafeTokenRow({
  environment,
  field,
  host,
  readOnly,
}: {
  readonly environment: SourceControlEnvironmentOption;
  readonly field: keyof GitCafeSettings;
  readonly host: string;
  readonly readOnly: boolean;
}) {
  const { environmentId, isPrimary, config } = environment;
  const hasToken = (config.settings.gitcafe?.[field] ?? "").length > 0;
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (value: string) => {
    if (saving || readOnly) return;
    setError(null);
    setSaving(true);
    try {
      const api = isPrimary ? ensureNativeApi() : connectedEnvironmentApi(environmentId);
      if (!api) {
        setError("This environment disconnected before the token could be saved.");
        return;
      }
      const isCurrentConnection = () =>
        isPrimary ? ensureNativeApi() === api : connectedEnvironmentApi(environmentId) === api;
      const result = await saveGitCafeToken({
        api: api.server,
        environmentId,
        isCurrentConnection,
        field,
        draft: value,
      });
      if (!result.ok) {
        setError(
          result.reason === "missing-secret-provider"
            ? "Configure a secret provider on this environment to use this reference."
            : "This environment changed before the token could be saved.",
        );
        return;
      }
      if (isCurrentConnection()) {
        if (isPrimary) {
          patchServerSettings({ gitcafe: result.settings }, (current) =>
            current === config.settings ? { ...current, gitcafe: result.settings } : current,
          );
        } else {
          applyRemoteSettingsFields(environmentId, config.settings, { gitcafe: result.settings });
        }
      }
      setDraft("");
    } catch (cause) {
      setError(
        cause instanceof Error && /settings:write|permission|forbidden/i.test(cause.message)
          ? "This connection needs permission to write settings."
          : "Could not save the token on this environment.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      title={`Access token for ${host}`}
      description={
        hasToken
          ? "Saved on the server. It is never shown again."
          : "Optional. Used before CAFE_TOKEN and the cafe login for this host."
      }
      status={
        error ? (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        ) : null
      }
      control={
        readOnly ? null : hasToken ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Remove token for ${host}`}
            disabled={saving}
            onClick={() => void save("")}
          >
            Remove token
          </Button>
        ) : (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim()) void save(draft);
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              aria-label={`GitCafe access token for ${host}`}
              placeholder="Paste token or op:// reference"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              disabled={saving}
              className="w-52"
            />
            <Button size="sm" type="submit" disabled={saving || draft.trim().length === 0}>
              Save
            </Button>
          </form>
        )
      }
    />
  );
}
