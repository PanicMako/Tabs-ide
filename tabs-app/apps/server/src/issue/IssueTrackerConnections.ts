import { randomUUID } from "node:crypto";
import {
  IssueOperationError,
  IssueTrackerAccountId,
  IssueTrackerConnectionError,
  MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES,
  type IssueTrackerBindProjectInput,
  type IssueTrackerConnectInput,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
  type IssueTrackerKind,
  type IssueTrackerProjectBinding,
  type ProjectId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import {
  linearBindingTeams,
  type LinearAccountKey,
  type LinearTeamBinding,
} from "../persistence/IssueTrackerBindings.ts";
import { linearHost, probeLinearAccount } from "./LinearIssues.ts";

const descriptor = {
  tracker: "linear",
  displayName: "Linear",
  host: linearHost,
  scopeNoun: "team",
  credential: {
    label: "Personal API key",
    helpUrl: "https://linear.app/settings/api",
  },
} as const;

const secretName = (accountId: LinearAccountKey) => `linear-issues-account-${accountId}`;
const accountField = (accountId: LinearAccountKey) =>
  accountId === "default" ? {} : { accountId };

const fail = (detail: string, reason: IssueTrackerConnectionError["reason"] = "failed") =>
  new IssueTrackerConnectionError({ tracker: "linear", detail, reason });

const standaloneOnly = (tracker: IssueTrackerKind) =>
  new IssueTrackerConnectionError({
    tracker,
    detail: "This tracker does not use a managed account.",
    reason: "unknown-tracker",
  });

const status = (accountId: LinearAccountKey, connected = false): IssueTrackerConnection => ({
  ...descriptor,
  ...accountField(accountId),
  connected,
  account: null,
  detail: null,
  scopes: [],
});

type LinearProbe = Effect.Success<ReturnType<typeof probeLinearAccount>>;

const connected = (accountId: LinearAccountKey, probe: LinearProbe): IssueTrackerConnection => ({
  ...status(accountId, true),
  account: probe.account,
  workspace: probe.workspace,
  scopes: probe.teams.map(({ key, name }) => ({ key, name })),
});

export const make = (
  projectRoot: (projectId: ProjectId) => Effect.Effect<string, IssueOperationError>,
) =>
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const bindings = yield* IssueTrackerBindings.make;
    const lock = yield* Semaphore.make(1);
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const accountIds = bindings.listAccounts.pipe(
      Effect.mapError(() => fail("The saved issue tracker accounts could not be read.")),
    );
    const readToken = (id: LinearAccountKey) =>
      secrets.get(secretName(id)).pipe(
        Effect.map(Option.map((bytes) => decoder.decode(bytes))),
        Effect.mapError(() => fail("The saved Linear credential could not be read.")),
      );

    const probe = (token: string) =>
      probeLinearAccount(token).pipe(
        Effect.mapError((error) =>
          error.detail === "Linear rejected the API key or denied access."
            ? fail(error.detail, "rejected")
            : fail("The Linear account and its teams could not be verified."),
        ),
      );

    const list: Effect.Effect<IssueTrackerConnectionList, IssueTrackerConnectionError> = lock
      .withPermit(
        Effect.gen(function* () {
          const ids = (yield* accountIds).filter((id) => id !== "default");
          const rows = yield* bindings.list.pipe(
            Effect.mapError(() => fail("The project bindings could not be read.")),
          );
          const tokens = yield* Effect.forEach(
            ["default", ...ids] satisfies LinearAccountKey[],
            (id) => readToken(id).pipe(Effect.map((token) => ({ id, token }))),
          );
          return { rows, tokens };
        }),
      )
      .pipe(
        Effect.flatMap(({ rows, tokens }) =>
          Effect.gen(function* () {
            const accounts = yield* Effect.forEach(
              tokens,
              ({ id, token }) =>
                Option.isNone(token)
                  ? Effect.succeed(status(id))
                  : probe(token.value).pipe(
                      Effect.map((result) => connected(id, result)),
                      Effect.catch((error) =>
                        Effect.succeed({ ...status(id, true), detail: error.detail }),
                      ),
                    ),
              { concurrency: 4 },
            );
            const toEntry = ({
              projectId,
              accountId,
              scope,
              additionalTeams,
            }: (typeof rows)[number]) =>
              [
                projectId,
                {
                  tracker: "linear",
                  ...accountField(accountId),
                  scope,
                  ...(additionalTeams.length === 0
                    ? {}
                    : { additionalScopes: additionalTeams.map((team) => team.scope) }),
                },
              ] satisfies [ProjectId, IssueTrackerProjectBinding];
            return {
              trackers: accounts.slice(0, 1),
              accounts: accounts.slice(1),
              bindings: Object.fromEntries(
                rows.filter((row) => row.accountId === "default").map(toEntry),
              ),
              accountBindings: Object.fromEntries(
                rows.filter((row) => row.accountId !== "default").map(toEntry),
              ),
            };
          }),
        ),
      );

    const connect = Effect.fn("IssueTrackerConnections.connect")(function* ({
      tracker,
      accountId,
      addAccount,
      token: inputToken,
    }: IssueTrackerConnectInput) {
      if (tracker !== "linear") return yield* standaloneOnly(tracker);
      if (addAccount && (accountId !== undefined || inputToken === null))
        return yield* fail(
          "Provide a credential and leave the account ID empty to add an account.",
        );

      const id = addAccount ? IssueTrackerAccountId.make(randomUUID()) : (accountId ?? "default");
      if (inputToken === null) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            // Retain the account and its bindings if removing the credential fails.
            yield* secrets
              .remove(secretName(id))
              .pipe(Effect.mapError(() => fail("The Linear credential could not be removed.")));
            yield* bindings
              .removeAccount(id)
              .pipe(
                Effect.mapError(() =>
                  fail("The account and its project bindings could not be removed."),
                ),
              );
            return status(id);
          }).pipe(Effect.uninterruptible),
        );
      }

      const value = Redacted.value(inputToken);
      const token = typeof value === "string" ? value.trim() : "";
      if (!token || token.length > 4_096 || /[\r\n]/.test(token))
        return yield* fail("Enter a valid Linear API key.", "rejected");
      const result = yield* probe(token);

      return yield* lock.withPermit(
        Effect.gen(function* () {
          const ids = yield* accountIds;
          if (!addAccount && id !== "default" && !ids.includes(id))
            return yield* fail("This Linear account is no longer saved.");

          for (const otherId of ids) {
            if (otherId === id) continue;
            const other = yield* readToken(otherId);
            if (Option.isSome(other) && other.value === token)
              return yield* fail("This credential is already connected as another account.");
          }

          const currentBindings = yield* bindings
            .listForAccount(id)
            .pipe(Effect.mapError(() => fail("The project bindings could not be read.")));
          const availableTeams = new Map(result.teams.map((team) => [team.id, team.key]));
          if (
            currentBindings.some((binding) =>
              linearBindingTeams(binding).some(
                ({ teamId, scope }) => availableTeams.get(teamId) !== scope,
              ),
            )
          )
            return yield* fail("The new key must have access to every team bound to this account.");

          yield* Effect.gen(function* () {
            // Register before writing the secret so interrupted setups remain visible and removable.
            yield* bindings
              .addAccount(id, DateTime.formatIso(yield* DateTime.now))
              .pipe(Effect.mapError(() => fail("The Linear account could not be saved.")));
            yield* secrets
              .set(secretName(id), encoder.encode(token))
              .pipe(Effect.mapError(() => fail("The Linear credential could not be stored.")));
          }).pipe(Effect.uninterruptible);
          return connected(id, result);
        }),
      );
    });

    const bindProject = Effect.fn("IssueTrackerConnections.bindProject")(function* ({
      projectId,
      binding,
      accountId,
    }: IssueTrackerBindProjectInput) {
      if (binding !== null && binding.tracker !== "linear")
        return yield* standaloneOnly(binding.tracker);
      if (binding === null) {
        // Scope the delete to the expected account so stale settings cannot clear a different binding.
        yield* lock.withPermit(
          bindings
            .unbind(projectId, accountId ?? "default")
            .pipe(Effect.mapError(() => fail("The project binding could not be removed."))),
        );
        return;
      }
      yield* projectRoot(projectId).pipe(Effect.mapError((error) => fail(error.detail)));
      const id = binding.accountId ?? "default";
      const token = yield* lock.withPermit(readToken(id));
      if (Option.isNone(token))
        return yield* fail("Connect a Linear account before binding a project.");
      const result = yield* probe(token.value);
      const requestedScopes = [binding.scope, ...(binding.additionalScopes ?? [])];
      const verifiedTeams: LinearTeamBinding[] = [];
      const seenTeamIds = new Set<string>();
      for (const requestedScope of requestedScopes) {
        const team = result.teams.find(
          ({ key }) => key.toUpperCase() === requestedScope.toUpperCase(),
        );
        if (!team) return yield* fail("This Linear account cannot access the selected team.");
        if (seenTeamIds.has(team.id)) continue;
        seenTeamIds.add(team.id);
        verifiedTeams.push({ scope: team.key, teamId: team.id });
      }
      const [primary, ...additionalTeams] = verifiedTeams;
      if (!primary || additionalTeams.length > MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES)
        return yield* fail("This Linear account cannot access the selected team.");
      yield* lock.withPermit(
        Effect.gen(function* () {
          const current = yield* readToken(id);
          if (Option.isNone(current) || current.value !== token.value)
            return yield* fail("The Linear account changed. Select the team again.");
          yield* bindings
            .set({
              projectId,
              accountId: id,
              scope: primary.scope,
              teamId: primary.teamId,
              additionalTeams,
            })
            .pipe(Effect.mapError(() => fail("The project binding could not be saved.")));
        }),
      );
    });

    const projectBinding = (projectId: ProjectId) =>
      bindings.forProject(projectId).pipe(
        Effect.mapError(
          () =>
            new IssueOperationError({
              detail: "The project's Linear binding could not be read.",
            }),
        ),
      );

    const projectCredentials = (projectId: ProjectId) =>
      Effect.gen(function* () {
        const binding = yield* projectBinding(projectId);
        if (!binding) return Option.none();
        const token = yield* readToken(binding.accountId).pipe(
          Effect.mapError((error) => new IssueOperationError({ detail: error.detail })),
        );
        if (Option.isNone(token))
          return yield* new IssueOperationError({
            detail: "The project's managed Linear account is disconnected.",
          });
        return Option.some({
          token: token.value,
          team: binding.scope,
          teamId: binding.teamId,
          teams: linearBindingTeams(binding).map(({ scope, teamId }) => ({
            team: scope,
            teamId,
          })),
        });
      }).pipe(lock.withPermit);

    return { list, connect, bindProject, projectBinding, projectCredentials };
  });
