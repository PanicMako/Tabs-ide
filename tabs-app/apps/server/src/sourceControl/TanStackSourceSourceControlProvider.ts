import { SourceControlProviderError, type ChangeRequest } from "@tabs/contracts";
import { parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import {
  TANSTACK_SOURCE_HOST,
  parseTanStackSourceRemote,
  tanStackSourceRepositoryPath,
} from "@tabs/shared/sourceControl";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Api from "./TanStackSourceApi.ts";
import * as Json from "./tanStackSourceJson.ts";
import * as SourceControl from "./SourceControlProvider.ts";
import {
  providerAuth,
  type SourceControlApiDiscoverySpec,
} from "./SourceControlProviderDiscovery.ts";

const KIND = "tanstack-source";

const failure = (operation: string, cwd: string, detail: string) =>
  new SourceControlProviderError({ provider: KIND, operation, cwd, detail });

export const makeDiscovery = Effect.gen(function* () {
  const api = yield* Api.TanStackSourceApi;
  return {
    kind: KIND,
    type: "api",
    label: "TanStack Source",
    installHint: Api.TANSTACK_SOURCE_SIGN_IN,
    probeAuth: Api.read(api, "/user", Json.User).pipe(
      Effect.match({
        onSuccess: ({ username }) =>
          providerAuth({ status: "authenticated", account: username, host: TANSTACK_SOURCE_HOST }),
        onFailure: ({ reason, detail }) =>
          providerAuth({
            status: reason === "unauthenticated" ? "unauthenticated" : "unknown",
            host: TANSTACK_SOURCE_HOST,
            detail,
          }),
      }),
    ),
  } satisfies SourceControlApiDiscoverySpec;
});

function changeRequest(repository: string, pull: Json.PullDetail): ChangeRequest {
  const headRepository = pull.headRepo ?? repository;
  const headRefName = Json.headBranchName(pull.head);
  return {
    provider: KIND,
    number: pull.number,
    title: pull.title,
    url: Json.pullUrl(repository, pull.number),
    baseRefName: pull.base,
    headRefName,
    state: pull.state,
    isDraft: pull.draft,
    mergedAt: pull.mergedAt === null ? null : Json.iso(pull.mergedAt),
    updatedAt: Option.some(DateTime.makeUnsafe(pull.mergedAt ?? pull.createdAt)),
    isCrossRepository:
      headRepository.toLowerCase() !== repository.toLowerCase() || headRefName.startsWith("refs/"),
    headRepositoryNameWithOwner: headRepository,
    headRepositoryOwnerLogin: headRepository.split("/")[0] ?? null,
  };
}

export const make = Effect.gen(function* () {
  const api = yield* Api.TanStackSourceApi;
  const read = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    cwd: string,
    path: string,
    schema: S,
  ) =>
    Api.read(api, path, schema).pipe(
      Effect.mapError((error) => failure(operation, cwd, error.detail)),
    );

  const resolveRepository = (
    operation: string,
    input: {
      readonly cwd: string;
      readonly context?: SourceControl.SourceControlProviderContext;
      readonly repository?: string;
    },
  ) => {
    const repository =
      input.repository === undefined
        ? parseTanStackSourceRemote(input.context?.remoteUrl ?? "")
        : tanStackSourceRepositoryPath(input.repository);
    return repository === null
      ? Effect.fail(
          failure(
            operation,
            input.cwd,
            "TanStack Source requires an owner/name repository on source.tanstack.com.",
          ),
        )
      : Effect.succeed(repository);
  };

  const readPull = (operation: string, cwd: string, repository: string, number: number) =>
    read(operation, cwd, `/repos/${repository}/pulls/${number}`, Json.PullDetail).pipe(
      Effect.filterOrFail(
        (row) => row.number === number,
        () => failure(operation, cwd, "TanStack Source returned a different pull request."),
      ),
    );

  const readRepository = Effect.fn("TanStackSourceSourceControlProvider.readRepository")(function* (
    operation: string,
    input: Parameters<typeof resolveRepository>[1],
  ) {
    const requested = yield* resolveRepository(operation, input);
    const result = yield* read(operation, input.cwd, `/repos/${requested}`, Json.Repository);
    const canonical = tanStackSourceRepositoryPath(`${result.owner}/${result.name}`);
    if (canonical?.toLowerCase() !== requested.toLowerCase())
      return yield* failure(
        operation,
        input.cwd,
        "TanStack Source returned a different repository.",
      );
    return { ...result, canonical };
  });

  const unsupported = (operation: string) => (input: { readonly cwd: string }) =>
    Effect.fail(
      failure(operation, input.cwd, "Use the TanStack Source site or src CLI for this action."),
    );

  return SourceControl.SourceControlProvider.of({
    kind: KIND,
    getDefaultBranch: (input) =>
      readRepository("getDefaultBranch", input).pipe(Effect.map((repo) => repo.defaultBranch)),
    getRepositoryCloneUrls: (input) =>
      readRepository("getRepositoryCloneUrls", input).pipe(
        Effect.map((repo) => {
          const url = `https://${TANSTACK_SOURCE_HOST}/@${repo.canonical}.git`;
          return { nameWithOwner: repo.canonical, url, sshUrl: url };
        }),
      ),
    resolveLink: (input) => {
      const link = parseChangeRequestUrl(input.url.href, KIND);
      return link === null
        ? undefined
        : readPull("resolveLink", input.cwd, link.repository, link.number).pipe(
            Effect.map(({ title, body }) => ({ title, body })),
          );
    },
    getChangeRequest: Effect.fn("TanStackSourceSourceControlProvider.getChangeRequest")(
      function* (input) {
        const operation = "getChangeRequest";
        const link = parseChangeRequestUrl(input.reference, KIND);
        const number = link?.number ?? Number(/^#?([1-9]\d*)$/u.exec(input.reference.trim())?.[1]);
        if (!Number.isSafeInteger(number) || number < 1)
          return yield* failure(
            operation,
            input.cwd,
            "Enter a TanStack Source pull request URL or number.",
          );
        const repository = link?.repository ?? (yield* resolveRepository(operation, input));
        const pull = yield* readPull(operation, input.cwd, repository, number);
        return changeRequest(repository, pull);
      },
    ),
    listChangeRequests: Effect.fn("TanStackSourceSourceControlProvider.listChangeRequests")(
      function* (input) {
        const operation = "listChangeRequests";
        const repository = yield* resolveRepository(operation, input);
        const branch = SourceControl.sourceBranch(input);
        const source = SourceControl.sourceControlRefFromInput(input);
        const limit = Math.min(20, Math.max(1, input.limit ?? 20));
        const states =
          input.state === "all" ? ["open", "closed"] : [input.state === "open" ? "open" : "closed"];
        const pages = yield* Effect.forEach(
          states,
          (state) => {
            const query = new URLSearchParams({ state, head: branch });
            return read(operation, input.cwd, `/repos/${repository}/pulls?${query}`, Json.Pulls);
          },
          { concurrency: 2 },
        );
        const matches = pages
          .flatMap(({ items }) => items)
          .filter(
            (pull) =>
              Json.headBranchName(pull.head) === branch &&
              (input.state === "all" || pull.state === input.state),
          )
          .toSorted((left, right) => right.createdAt - left.createdAt)
          .slice(0, 20);
        const details = yield* Effect.forEach(
          matches,
          ({ number }) =>
            readPull(operation, input.cwd, repository, number).pipe(
              Effect.map((pull) => changeRequest(repository, pull)),
            ),
          { concurrency: 4 },
        );
        return details
          .filter(
            (pull) =>
              (!source?.repository ||
                pull.headRepositoryNameWithOwner?.toLowerCase() ===
                  source.repository.toLowerCase()) &&
              (!source?.owner ||
                pull.headRepositoryOwnerLogin?.toLowerCase() === source.owner.toLowerCase()),
          )
          .slice(0, limit);
      },
    ),
    checkoutChangeRequest: unsupported("checkoutChangeRequest"),
    createChangeRequest: unsupported("createChangeRequest"),
    createRepository: unsupported("createRepository"),
  });
});
