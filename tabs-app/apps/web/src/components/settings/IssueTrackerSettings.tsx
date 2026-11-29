import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, IssueTrackerConnectRequest, NativeApi } from "@tabs/contracts";
import { useId, useLayoutEffect, useRef, useState } from "react";

import {
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { useConfirm } from "~/hooks/useConfirm";
import { useT } from "~/i18n/I18nProvider";
import { readNativeApi } from "~/nativeApi";
import { useServerConfig } from "~/state/settings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { TrackerSelect } from "../issues/IssueControls";
import {
  trackerAccountField,
  trackerAccountKey,
  trackerAccountLabel,
  trackerAccounts,
  trackerBindings,
  useIssueTrackerConnections,
  useIssueTrackerWrite,
} from "../issues/issueTrackerSettings";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

export function IssueTrackerSettings() {
  const t = useT();
  const primary = useServerConfig();
  const remote = useAtomValue(remoteEnvironmentConfigsAtom);
  const [selected, setSelected] = useState<EnvironmentId | null>(null);
  const environments = [primary, ...remote.values()].flatMap((config) =>
    config?.environment.capabilities.issueTrackerAccounts === true ? [config.environment] : [],
  );
  const environment =
    environments.find((item) => item.environmentId === selected) ?? environments[0];
  if (!environment) return null;

  const { environmentId } = environment;
  return (
    <SettingsSection
      title={t("Issue trackers")}
      description={t(
        "Manage accounts for this environment. Select a team in each project's Issues dialog.",
      )}
    >
      <SettingsRow
        title={t("Environment")}
        description=""
        control={
          <TrackerSelect
            label={t("Issue tracker environment")}
            value={environmentId}
            options={environments.map((item) => ({ value: item.environmentId, label: item.label }))}
            onChange={setSelected}
          />
        }
      />
      <EnvironmentTrackerAccounts
        key={environmentId}
        environmentId={environmentId}
        getApi={() =>
          primary?.environment.environmentId === environmentId
            ? (readNativeApi() ?? null)
            : connectedEnvironmentApi(environmentId)
        }
      />
    </SettingsSection>
  );
}

type AccountEditor = { key: string; add: boolean };

function EnvironmentTrackerAccounts({
  environmentId,
  getApi,
}: {
  environmentId: EnvironmentId;
  getApi: () => NativeApi | null;
}) {
  const t = useT();
  const connections = useIssueTrackerConnections(environmentId, getApi);
  const writer = useIssueTrackerWrite(environmentId, getApi);
  const [editor, setEditor] = useState<AccountEditor | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const { confirm, confirmDialog } = useConfirm();
  const inputId = useId();
  const disabled = writer.busy || writer.denied || connections.isFetching || connections.isError;
  useLayoutEffect(() => {
    if (editor) {
      inputRef.current?.focus();
    } else {
      editTrigger.current?.focus();
      editTrigger.current = null;
    }
  }, [editor]);

  const closeEditor = () => setEditor(null);

  const save = (input: IssueTrackerConnectRequest) =>
    writer.write(
      (api) => api.connect(input),
      input.token === null
        ? {
            failure: t("Could not remove the issue tracker account."),
            success: t("Account removed."),
          }
        : { failure: t("Could not save the issue tracker account."), success: t("Account saved.") },
    );

  return (
    <>
      {connections.isPending && (
        <p role="status" className="px-4 py-4 text-xs text-muted-foreground sm:px-5">
          {t("Loading issue tracker accounts…")}
        </p>
      )}
      {connections.isError && (
        <div className="flex items-center gap-2 px-4 py-4 sm:px-5">
          <p role="alert" className="text-sm text-destructive">
            {t("Could not load issue tracker accounts.")}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void connections.refetch()}
            disabled={connections.isFetching}
          >
            {t("Retry")}
          </Button>
        </div>
      )}
      {connections.data &&
        trackerAccounts(connections.data).map((account) => {
          const name = trackerAccountLabel(account);
          const bound = Object.values(trackerBindings(connections.data)).filter(
            (binding) =>
              binding.tracker === account.tracker && binding.accountId === account.accountId,
          ).length;
          const bindingSummary =
            bound === 1 ? t("1 project bound") : t("{count} projects bound", { count: bound });
          const saved = account.connected || account.accountId !== undefined;
          const hasAccount =
            saved || connections.data.accounts.some((item) => item.tracker === account.tracker);
          const open = (button: HTMLButtonElement, add: boolean) => {
            editTrigger.current = button;
            setEditor({ key: trackerAccountKey(account), add });
          };
          return (
            <SettingsRow
              key={trackerAccountKey(account)}
              title={name}
              description={
                account.connected && account.account
                  ? bindingSummary
                  : account.connected
                    ? t("Credential could not be verified.")
                    : t("Disconnected")
              }
              status={
                bound > 0 && !(account.connected && account.account) ? bindingSummary : undefined
              }
              control={
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled}
                    onClick={(event) => open(event.currentTarget, false)}
                  >
                    {account.connected ? t("Replace key") : t("Connect")}
                  </Button>
                  {saved && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={t("Remove {account} account", { account: name })}
                      disabled={disabled}
                      onClick={async () => {
                        if (
                          await confirm(
                            t("Remove {account} and clear its project bindings?", {
                              account: name,
                            }),
                          )
                        ) {
                          closeEditor();
                          await save({
                            tracker: account.tracker,
                            ...trackerAccountField(account.accountId),
                            token: null,
                          });
                        }
                      }}
                    >
                      {t("Remove")}
                    </Button>
                  )}
                  {account.accountId === undefined && hasAccount && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={(event) => open(event.currentTarget, true)}
                    >
                      {t("Add account")}
                    </Button>
                  )}
                </div>
              }
            >
              {editor && editor.key === trackerAccountKey(account) && (
                <form
                  key={String(editor.add)}
                  className="mt-4 grid gap-2 border-t border-border/50 pt-4"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    const input = inputRef.current;
                    const token = input?.value.trim();
                    if (!input || !token || disabled) return;
                    input.value = "";
                    const success = await save({
                      tracker: account.tracker,
                      ...(editor.add
                        ? { addAccount: true }
                        : trackerAccountField(account.accountId)),
                      token,
                    });
                    if (success) closeEditor();
                  }}
                >
                  <label htmlFor={inputId} className="text-xs font-medium text-foreground">
                    {editor.add ? t("API key for the new account") : account.credential.label}
                  </label>
                  <Input
                    id={inputId}
                    ref={inputRef}
                    type="password"
                    autoComplete="off"
                    maxLength={4096}
                    required
                    disabled={disabled}
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={closeEditor}>
                      {t("Cancel")}
                    </Button>
                    <Button type="submit" size="sm" disabled={disabled}>
                      {t("Save account")}
                    </Button>
                  </div>
                </form>
              )}
            </SettingsRow>
          );
        })}
      {writer.failure && (
        <p role="alert" className="px-4 py-3 text-xs text-destructive sm:px-5">
          {writer.failure}
        </p>
      )}
      {(writer.busy || writer.status) && (
        <p role="status" className="px-4 py-3 text-xs text-muted-foreground sm:px-5">
          {writer.busy ? t("Saving…") : writer.status}
        </p>
      )}
      {confirmDialog}
    </>
  );
}
