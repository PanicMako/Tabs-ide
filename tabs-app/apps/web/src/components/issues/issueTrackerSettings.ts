import {
  AuthSettingsWriteScope,
  MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES,
  type EnvironmentId,
  type IssueTrackerAccountId,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
  type IssueTrackerProjectBinding,
  type NativeApi,
  type ProjectId,
} from "@tabs/contracts";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

const connectionKey = (environmentId: EnvironmentId) =>
  ["issue-tracker-connections", environmentId] as const;

export function useIssueTrackerConnections(
  environmentId: EnvironmentId,
  getApi: () => NativeApi | null,
) {
  return useQuery({
    queryKey: connectionKey(environmentId),
    queryFn: () => {
      const api = getApi();
      if (!api?.issueTrackers) throw new Error("Issue tracker accounts are unavailable.");
      return api.issueTrackers.list();
    },
    retry: false,
  });
}

export const trackerAccounts = (data: IssueTrackerConnectionList) => [
  ...data.trackers,
  ...data.accounts,
];

export const trackerBindings = (data: IssueTrackerConnectionList) => ({
  ...data.bindings,
  ...data.accountBindings,
});

export const trackerAccountField = (accountId: IssueTrackerAccountId | undefined) =>
  accountId === undefined ? {} : { accountId };

export const trackerAccountKey = (account: IssueTrackerConnection) =>
  account.accountId ?? account.tracker;

export const trackerAccountLabel = (account: IssueTrackerConnection) =>
  [account.displayName, account.workspace, account.account].filter(Boolean).join(" · ");

export function bindingScopes(
  binding: Pick<IssueTrackerProjectBinding, "scope" | "additionalScopes"> | undefined,
): readonly string[] {
  return binding ? [binding.scope, ...(binding.additionalScopes ?? [])] : [];
}

export function additionalTeamOptions(
  account: Pick<IssueTrackerConnection, "scopes">,
  primaryTeam: string,
  selectedAdditional: readonly string[],
): ReadonlyArray<{ readonly key: string; readonly name: string; readonly addable: boolean }> {
  const offered = new Set(account.scopes.map((scope) => scope.key));
  const full = selectedAdditional.length >= MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES;
  return [
    ...account.scopes.filter((scope) => scope.key !== primaryTeam),
    ...selectedAdditional
      .filter((key) => key !== primaryTeam && !offered.has(key))
      .map((key) => ({ key, name: key })),
  ].map((scope) => ({
    key: scope.key,
    name: scope.name,
    addable: !full || selectedAdditional.includes(scope.key),
  }));
}

export async function refreshIssueTrackerSettings(
  client: QueryClient,
  environmentId: EnvironmentId,
  projectId?: ProjectId,
) {
  const key = (name: string) =>
    projectId === undefined ? [name, environmentId] : [name, environmentId, projectId];
  await Promise.all([
    client.invalidateQueries({ queryKey: connectionKey(environmentId) }),
    // Two accounts can have the same team key. Drop cached issue data before refetching.
    client.resetQueries({ queryKey: key("issues") }),
    client.resetQueries({ queryKey: key("issue-candidates") }),
    client.resetQueries({
      queryKey: ["issue-templates", environmentId],
      predicate: ({ queryKey }) => {
        if (projectId === undefined) return true;
        const scope = queryKey[2];
        return (
          typeof scope === "object" &&
          scope !== null &&
          "projectId" in scope &&
          scope.projectId === projectId
        );
      },
    }),
  ]);
}

function isSettingsWriteDenied(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  return (
    ("requiredScope" in error && error.requiredScope === AuthSettingsWriteScope) ||
    ("message" in error &&
      error.message ===
        `The authenticated token is missing required scope: ${AuthSettingsWriteScope}.`)
  );
}

// Keep credential submission errors out of the DOM unless they are known server messages.
const trackerErrors = new Set([
  "Enter a valid Linear API key.",
  "Linear rejected the API key or denied access.",
  "The Linear account and its teams could not be verified.",
  "This credential is already connected as another account.",
  "This Linear account is no longer saved.",
  "The new key must have access to every team bound to this account.",
  "Connect a Linear account before binding a project.",
  "This Linear account cannot access the selected team.",
  "The Linear account changed. Select the team again.",
]);

export function issueTrackerFailureMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  return trackerErrors.has(message) ? message : fallback;
}

export function useIssueTrackerWrite(
  environmentId: EnvironmentId,
  getApi: () => NativeApi | null,
  projectId?: ProjectId,
) {
  const client = useQueryClient();
  const writing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function write(
    run: (api: NativeApi["issueTrackers"]) => Promise<unknown>,
    messages: { failure: string; success: string },
    onSaved?: () => void,
  ) {
    if (writing.current || denied) return false;
    const api = getApi();
    setStatus(null);
    if (!api?.issueTrackers) {
      setFailure("The environment disconnected. Reconnect and try again.");
      return false;
    }
    writing.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await run(api.issueTrackers);
      onSaved?.();
      await refreshIssueTrackerSettings(client, environmentId, projectId);
      setStatus(messages.success);
      return true;
    } catch (error) {
      if (isSettingsWriteDenied(error)) {
        setDenied(true);
        setFailure(
          window.desktopBridge
            ? "This connection needs settings write permission. In Settings → Connections → Let another device in on the owning desktop, make a code with settings access. On this device, use Add environment → Remote link and select Request settings access, then select Connect on the saved environment. You can also manage issue trackers directly on the host."
            : "This connection needs settings write permission. Open Settings → Connections → Issue trackers on the owning desktop to manage accounts, or open the project’s Issues dialog there to change its binding.",
        );
      } else {
        setFailure(issueTrackerFailureMessage(error, messages.failure));
      }
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return { busy, denied, failure, status, write };
}
