import { SourceControlProviderError, type ChangeRequest } from "@tabs/contracts";
import { parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import { normalizeGitRemoteUrl } from "@tabs/shared/git";
import {
  TANSTACK_SOURCE_HOST,
  parseTanStackSourceRemote,
  tanStackSourceRepositoryPath,
} from "@tabs/shared/sourceControl";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as Api from "./TanStackSourceApi.ts";
import * as Json from "./tanStackSourceJson.ts";
import * as SourceControl from "./SourceControlProvider.ts";
import {
  providerAuth,
  type SourceControlApiDiscoverySpec,
} from "./SourceControlProviderDiscovery.ts";

const KIND = "tanstack-source";
const MAX_BRANCH_MATCHES = 20;

const failure = (operation: string, cwd: string, detail: string, cause?: unknown) =>
  new SourceControlProviderError({
    provider: KIND,
    operation,
    cwd,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const cloneUrls = (repository: string) => {
  const url = `https://${TANSTACK_SOURCE_HOST}/@${repository}.git`;
  return { nameWithOwner: repository, url, sshUrl: url };
};

export const makeDiscovery = Effect.gen(function* () {
  const api = yield* Api.TanStackSourceApi;
  return {
    kind: KIND,
    type: "api",
    label: "TanStack Source",
    installHint: Api.TANSTACK_SOURCE_SIGN_IN,
    probeAuth: Effect.gen(function* () {
      const accounts = yield* api.discoverAccounts ?? Effect.succeed([]);
      const viewer = yield* Effect.result(Api.read(api, "/user", Json.User));
      const auth = Result.isSuccess(viewer)
        ? providerAuth({
            status: "authenticated",
            account: viewer.success.username,
            host: TANSTACK_SOURCE_HOST,
          })
        : providerAuth({
            status: viewer.failure.reason === "unauthenticated" ? "unauthenticated" : "unknown",
            host: TANSTACK_SOURCE_HOST,
            detail: viewer.failure.detail,
          });
      return accounts.length ? { ...auth, accounts } : auth;
    }),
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
  const fileSystem = yield* FileSystem.FileSystem;
  const process = yield* VcsProcess.VcsProcess;

  const git = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    allowNonZeroExit = false,
  ) => process.run({ operation, command: "git", cwd, args, allowNonZeroExit });

  const read = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    cwd: string,
    input: string | Api.TanStackSourceApiRequest,
    schema: S,
  ) =>
    Api.read(api, input, schema).pipe(
      Effect.mapError((error) => failure(operation, cwd, error.detail, error)),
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
        : (parseTanStackSourceRemote(input.repository) ??
          tanStackSourceRepositoryPath(input.repository));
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

  const resolveCheckoutTargetRepository = Effect.fn(
    "TanStackSourceSourceControlProvider.resolveCheckoutTargetRepository",
  )(function* (
    operation: string,
    input: {
      readonly cwd: string;
      readonly context?: SourceControl.SourceControlProviderContext;
    },
  ) {
    if (input.context?.remoteUrl !== undefined) {
      return parseTanStackSourceRemote(input.context.remoteUrl);
    }
    const remotes = yield* git(operation, input.cwd, ["remote"], true);
    if (remotes.exitCode !== 0) return null;
    const names = remotes.stdout
      .split(/\r?\n/u)
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    const ordered = names.includes("origin")
      ? ["origin", ...names.filter((name) => name !== "origin")]
      : names;
    for (const remoteName of ordered) {
      const urlResult = yield* git(operation, input.cwd, ["remote", "get-url", remoteName], true);
      if (urlResult.exitCode !== 0) continue;
      const parsed = parseTanStackSourceRemote(urlResult.stdout.trim());
      if (parsed !== null) return parsed;
    }
    return null;
  });

  const ensureRemote = Effect.fn("TanStackSourceSourceControlProvider.ensureRemote")(function* (
    operation: string,
    cwd: string,
    preferredName: string,
    url: string,
  ) {
    const normalizedTarget = normalizeGitRemoteUrl(url);
    const remotes = yield* git(operation, cwd, ["remote"], true);
    const names =
      remotes.exitCode === 0
        ? remotes.stdout
            .split(/\r?\n/u)
            .map((name) => name.trim())
            .filter((name) => name.length > 0)
        : [];
    for (const name of names) {
      const existing = yield* git(operation, cwd, ["remote", "get-url", name], true);
      if (existing.exitCode === 0 && normalizeGitRemoteUrl(existing.stdout) === normalizedTarget) {
        return name;
      }
    }
    let candidate = preferredName.replace(/[^A-Za-z0-9_.-]/gu, "-") || "source";
    if (names.includes(candidate)) {
      let suffix = 1;
      while (names.includes(`${candidate}-${suffix}`)) suffix += 1;
      candidate = `${candidate}-${suffix}`;
    }
    yield* git(operation, cwd, ["remote", "add", "--", candidate, url]);
    return candidate;
  });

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

  const getPull = Effect.fn("TanStackSourceSourceControlProvider.getPull")(function* (input: {
    readonly cwd: string;
    readonly context?: SourceControl.SourceControlProviderContext;
    readonly reference: string;
  }) {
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
  });

  return SourceControl.SourceControlProvider.of({
    kind: KIND,
    getDefaultBranch: (input) =>
      readRepository("getDefaultBranch", input).pipe(Effect.map((repo) => repo.defaultBranch)),
    getRepositoryCloneUrls: (input) =>
      readRepository("getRepositoryCloneUrls", input).pipe(
        Effect.map((repo) => cloneUrls(repo.canonical)),
      ),
    resolveLink: (input) => {
      const link = parseChangeRequestUrl(input.url.href, KIND);
      return link === null
        ? undefined
        : readPull("resolveLink", input.cwd, link.repository, link.number).pipe(
            Effect.map(({ title, body }) => ({ title, body })),
          );
    },
    getChangeRequest: getPull,
    listChangeRequests: Effect.fn("TanStackSourceSourceControlProvider.listChangeRequests")(
      function* (input) {
        const operation = "listChangeRequests";
        const repository = yield* resolveRepository(operation, input);
        const branch = SourceControl.sourceBranch(input);
        const source = SourceControl.sourceControlRefFromInput(input);
        const limit = Math.min(MAX_BRANCH_MATCHES, Math.max(1, input.limit ?? MAX_BRANCH_MATCHES));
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
          .slice(0, MAX_BRANCH_MATCHES);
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
    createChangeRequest: Effect.fn("TanStackSourceSourceControlProvider.createChangeRequest")(
      function* (input) {
        const operation = "createChangeRequest";
        const target = yield* resolveRepository(operation, {
          ...input,
          ...(input.target?.repository ? { repository: input.target.repository } : {}),
        });
        const source = SourceControl.sourceControlRefFromInput(input);
        if (
          (source?.repository && source.repository.toLowerCase() !== target.toLowerCase()) ||
          (source?.owner && source.owner.toLowerCase() !== target.split("/")[0]?.toLowerCase())
        )
          return yield* failure(
            operation,
            input.cwd,
            "TanStack Source opens pull requests from a branch of the same repository. Push the branch there first.",
          );
        const body = yield* fileSystem
          .readFileString(input.bodyFile)
          .pipe(
            Effect.mapError((cause) =>
              failure(operation, input.cwd, "Could not read the pull request description.", cause),
            ),
          );
        yield* api
          .request({
            method: "POST",
            path: `/repos/${target}/pulls`,
            body: {
              title: input.title,
              head: SourceControl.sourceBranch(input),
              base: input.target?.refName ?? input.baseRefName,
              ...(body.trim().length === 0 ? {} : { body }),
            },
          })
          .pipe(Effect.mapError((cause) => failure(operation, input.cwd, cause.detail, cause)));
      },
    ),
    createRepository: Effect.fn("TanStackSourceSourceControlProvider.createRepository")(
      function* (input) {
        const operation = "createRepository";
        const requested = yield* resolveRepository(operation, {
          cwd: input.cwd,
          repository: input.repository,
        });
        const [owner, name] = requested.split("/");
        const created = yield* read(
          operation,
          input.cwd,
          {
            method: "POST",
            path: "/repos",
            body: { name, owner, visibility: input.visibility },
          },
          Json.Repository,
        );
        const canonical = tanStackSourceRepositoryPath(`${created.owner}/${created.name}`);
        if (canonical?.toLowerCase() !== requested.toLowerCase())
          return yield* failure(
            operation,
            input.cwd,
            "TanStack Source returned a different repository.",
          );
        return cloneUrls(canonical);
      },
    ),
    checkoutChangeRequest: Effect.fn("TanStackSourceSourceControlProvider.checkoutChangeRequest")(
      function* (input) {
        const pull = yield* getPull(input);
        const pullRepository = parseChangeRequestUrl(pull.url, KIND)?.repository ?? null;
        if (pullRepository === null)
          return yield* failure(
            "checkoutChangeRequest",
            input.cwd,
            "TanStack Source did not name the pull request repository.",
          );
        const operation = "TanStackSourceSourceControlProvider.checkoutChangeRequest";
        yield* Effect.gen(function* () {
          const targetRepository = yield* resolveCheckoutTargetRepository(
            "checkoutChangeRequest",
            input,
          );
          const remoteName =
            input.context &&
            targetRepository !== null &&
            targetRepository.toLowerCase() === pullRepository.toLowerCase()
              ? input.context.remoteName
              : yield* ensureRemote(operation, input.cwd, "source", cloneUrls(pullRepository).url);
          const branchesOutput = yield* git(operation, input.cwd, [
            "for-each-ref",
            "--format=%(refname:short)",
            "refs/heads",
          ]);
          const branches = branchesOutput.stdout
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          const companion =
            pull.headRepositoryNameWithOwner?.toLowerCase() ===
            `${pullRepository}.private`.toLowerCase()
              ? pull.headRepositoryNameWithOwner
              : null;
          if (!pull.isCrossRepository || companion !== null) {
            const localBranch = pull.headRefName;
            const fetchRemoteName =
              companion === null
                ? remoteName
                : yield* ensureRemote(
                    operation,
                    input.cwd,
                    companion.split("/")[0] ?? "private",
                    cloneUrls(companion).url,
                  );
            const tracking = `refs/remotes/${fetchRemoteName}/${localBranch}`;
            if (input.force !== true && !branches.includes(localBranch)) {
              yield* git(operation, input.cwd, [
                "fetch",
                "--no-tags",
                "--",
                fetchRemoteName,
                `+refs/heads/${localBranch}:${tracking}`,
              ]);
              yield* git(operation, input.cwd, ["branch", "--track", localBranch, tracking]);
            } else {
              yield* git(operation, input.cwd, [
                "fetch",
                "--no-tags",
                "--",
                fetchRemoteName,
                `+refs/heads/${localBranch}:${tracking}`,
              ]);
              if (input.force === true) {
                yield* git(operation, input.cwd, [
                  "checkout",
                  "--no-track",
                  "-B",
                  localBranch,
                  tracking,
                  "--",
                ]);
              }
            }
            yield* git(operation, input.cwd, [
              "branch",
              "--set-upstream-to",
              `${fetchRemoteName}/${localBranch}`,
              localBranch,
            ]);
            if (companion !== null) {
              yield* git(operation, input.cwd, [
                "config",
                `branch.${localBranch}.pushRemote`,
                fetchRemoteName,
              ]);
            }
            yield* git(operation, input.cwd, ["checkout", localBranch, "--"]);
            return;
          }

          const localBranch = `pr-${pull.number}`;
          const tracking = `refs/remotes/${remoteName}/pull/${pull.number}`;
          yield* git(operation, input.cwd, [
            "fetch",
            "--no-tags",
            "--",
            remoteName,
            `+refs/pull/${pull.number}/head:${tracking}`,
          ]);
          const exists = branches.includes(localBranch);
          const ownerKey = `branch.${localBranch}.t3TanstackSourcePull`;
          const owner = `${pullRepository}#${pull.number}`;
          if (exists && input.force !== true) {
            const recordedResult = yield* git(
              operation,
              input.cwd,
              ["config", "--get", ownerKey],
              true,
            );
            const recorded = recordedResult.exitCode === 0 ? recordedResult.stdout.trim() : null;
            const behind =
              recorded === owner &&
              (yield* git(
                operation,
                input.cwd,
                ["merge-base", "--is-ancestor", `refs/heads/${localBranch}`, tracking],
                true,
              ).pipe(Effect.map((result) => result.exitCode === 0)));
            if (!behind)
              return yield* failure(
                "checkoutChangeRequest",
                input.cwd,
                recorded === owner
                  ? `Local branch ${localBranch} has commits pull request #${pull.number} does not. Rename it, or check out with force to replace it.`
                  : `Local branch ${localBranch} was not made for pull request #${pull.number}. Rename it, or check out with force to replace it.`,
              );
          }
          if (exists) {
            yield* git(operation, input.cwd, [
              "checkout",
              "--no-track",
              "-B",
              localBranch,
              tracking,
              "--",
            ]);
          } else {
            yield* git(operation, input.cwd, ["branch", "--no-track", localBranch, tracking]);
          }
          yield* git(operation, input.cwd, ["config", ownerKey, owner]);
          yield* git(operation, input.cwd, ["checkout", localBranch, "--"]);
        }).pipe(
          Effect.asVoid,
          Effect.mapError((cause) =>
            cause instanceof SourceControlProviderError
              ? cause
              : failure(
                  "checkoutChangeRequest",
                  input.cwd,
                  "Could not check out the TanStack Source pull request.",
                  cause,
                ),
          ),
        );
      },
    ),
  });
});
