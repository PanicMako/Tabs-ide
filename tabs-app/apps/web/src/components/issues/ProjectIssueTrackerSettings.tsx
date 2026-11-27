import type { EnvironmentId, NativeApi, ProjectId } from "@tabs/contracts";
import { useEffect, useId, useRef, useState } from "react";

import { useT } from "~/i18n/I18nProvider";
import { Button } from "../ui/button";
import { TrackerSelect } from "./IssueControls";
import {
  trackerAccountField,
  trackerAccountKey,
  trackerAccountLabel,
  trackerAccounts,
  trackerBindings,
  useIssueTrackerConnections,
  useIssueTrackerWrite,
} from "./issueTrackerSettings";

export function ProjectIssueTrackerSettings({
  environmentId,
  projectId,
  api,
  onChanged,
  onClose,
  onManageLegacy,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  api: NativeApi;
  onChanged: () => void;
  onClose: () => void;
  onManageLegacy?: (() => void) | undefined;
}) {
  const t = useT();
  const query = useIssueTrackerConnections(environmentId, () => api);
  const writer = useIssueTrackerWrite(environmentId, () => api, projectId);
  const [draft, setDraft] = useState<{ account: string; team: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const data = query.data;
  const accounts = data ? trackerAccounts(data) : [];
  const binding = data ? trackerBindings(data)[projectId] : undefined;
  const boundAccount = accounts.find(
    (account) => account.tracker === binding?.tracker && account.accountId === binding.accountId,
  );
  const verified = accounts.filter(
    (account) => account.connected && account.account && account.scopes.length > 0,
  );
  const accountKey = draft?.account ?? (boundAccount ? trackerAccountKey(boundAccount) : "");
  const teamKey = draft?.team ?? binding?.scope ?? "";
  const account = verified.find((item) => trackerAccountKey(item) === accountKey);
  const team = account?.scopes.find((item) => item.key === teamKey);
  const unchanged =
    account !== undefined &&
    account.tracker === binding?.tracker &&
    account.accountId === binding.accountId &&
    team?.key === binding.scope;
  const disabled = writer.busy || writer.denied || query.isFetching || query.isError;
  const legacy = !binding && !query.isPending && !query.isError && onManageLegacy;

  return (
    <section aria-labelledby={titleId} className="overflow-y-auto p-5">
      <form
        className="grid max-w-xl gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!account || !team || unchanged || disabled) return;
          void writer.write(
            (trackers) =>
              trackers.bindProject({
                projectId,
                binding: {
                  tracker: account.tracker,
                  ...trackerAccountField(account.accountId),
                  scope: team.key,
                },
              }),
            {
              failure: t("Could not bind the project to the selected team."),
              success: t("Project binding saved."),
            },
            () => {
              setDraft(null);
              onChanged();
            },
          );
        }}
      >
        <h3 ref={heading} id={titleId} tabIndex={-1} className="font-semibold">
          {t("Issue tracker binding")}
        </h3>
        {query.isPending && (
          <p role="status" className="text-sm">
            {t("Loading issue tracker accounts…")}
          </p>
        )}
        {query.isError && (
          <div className="flex items-center gap-2">
            <p role="alert" className="text-sm text-destructive">
              {t("Could not load issue tracker accounts.")}
            </p>
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              {t("Retry")}
            </Button>
          </div>
        )}
        {data && (
          <>
            <p className="text-sm text-muted-foreground">
              {binding
                ? t("Current binding: {account} · {team}", {
                    account: boundAccount
                      ? trackerAccountLabel(boundAccount)
                      : t("Unavailable account"),
                    team:
                      boundAccount?.scopes.find((item) => item.key === binding.scope)?.name ??
                      binding.scope,
                  })
                : legacy
                  ? t("This project uses its own Linear connection.")
                  : t("This project has no managed issue tracker binding.")}
            </p>
            {legacy && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="justify-self-start"
                onClick={legacy}
              >
                {t("Manage project-specific Linear connection")}
              </Button>
            )}
            {verified.length > 0 ? (
              <div className="grid gap-2">
                <TrackerSelect
                  label={t("Issue tracker account")}
                  value={account ? accountKey : ""}
                  options={[
                    { value: "", label: t("Select an account") },
                    ...verified.map((item) => ({
                      value: trackerAccountKey(item),
                      label: trackerAccountLabel(item),
                    })),
                  ]}
                  disabled={disabled}
                  onChange={(next) => setDraft({ account: next, team: "" })}
                />
                {account && (
                  <TrackerSelect
                    label={t("Issue tracker team")}
                    value={team ? teamKey : ""}
                    options={[
                      { value: "", label: t("Select a verified team") },
                      ...account.scopes.map((item) => ({
                        value: item.key,
                        label: `${item.name} (${item.key})`,
                      })),
                    ]}
                    disabled={disabled}
                    onChange={(next) => setDraft({ account: accountKey, team: next })}
                  />
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t(
                  "Connect an account with verified teams in Settings → Connections → Issue trackers.",
                )}
              </p>
            )}
          </>
        )}
        {writer.failure && (
          <p role="alert" className="text-sm text-destructive">
            {writer.failure}
          </p>
        )}
        {(writer.busy || writer.status) && (
          <p role="status" className="text-sm">
            {writer.busy ? t("Saving…") : writer.status}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {binding && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                void writer.write(
                  (trackers) =>
                    trackers.bindProject({
                      projectId,
                      binding: null,
                      ...trackerAccountField(binding.accountId),
                    }),
                  {
                    failure: t("Could not remove the project binding."),
                    success: t("Project binding removed."),
                  },
                  () => {
                    setDraft(null);
                    onChanged();
                  },
                )
              }
            >
              {t("Unbind project")}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {t("Done")}
          </Button>
          <Button type="submit" size="sm" disabled={!team || unchanged || disabled}>
            {t("Save binding")}
          </Button>
        </div>
      </form>
    </section>
  );
}
