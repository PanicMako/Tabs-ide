import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { normalizeGitRemoteUrl } from "@tabs/shared/git";
import { parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { detectSourceControlProviderFromRemoteUrl } from "@tabs/shared/sourceControl";
import * as TanStackSourcePullRequestProvider from "../pullRequest/TanStackSourcePullRequestProvider.ts";
import * as TanStackSourceSourceControlProvider from "./TanStackSourceSourceControlProvider.ts";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import type * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/unstable/process";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/unstable/http";
import { SecretProviderId, VcsProcessSpawnError } from "@tabs/contracts";

import * as ServerConfig from "../config.ts";
import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as AzureDevOpsCli from "./AzureDevOpsCli.ts";
import * as BitbucketApi from "./BitbucketApi.ts";
import * as GitHubCli from "./GitHubCli.ts";
import * as GitLabCli from "./GitLabCli.ts";
import * as ForgejoCli from "./ForgejoCli.ts";
import * as GitCafeApi from "./GitCafeApi.ts";
import * as GitCafeCredentials from "./GitCafeCredentials.ts";
import * as GitCafeSourceControlProvider from "./GitCafeSourceControlProvider.ts";
import * as TanStackSourceApi from "./TanStackSourceApi.ts";
import * as OriginCli from "./OriginCli.ts";
import * as ForgejoSourceControlProvider from "./ForgejoSourceControlProvider.ts";
import * as ForgejoPullRequestProvider from "../pullRequest/ForgejoPullRequestProvider.ts";
import * as SourceControlDiscovery from "./SourceControlDiscovery.ts";
import * as SourceControlProviderRegistry from "./SourceControlProviderRegistry.ts";
import { firstNonEmptyLine } from "./SourceControlProviderDiscovery.ts";

const layerSourceControlProviderRegistryTest = (input: {
  readonly bitbucket: Partial<BitbucketApi.BitbucketApi["Service"]>;
  readonly process: Partial<VcsProcess.VcsProcess["Service"]>;
}) =>
  SourceControlProviderRegistry.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3-source-control-registry-test-",
        }).pipe(Layer.provide(NodeServices.layer)),
        Layer.mock(AzureDevOpsCli.AzureDevOpsCli)({}),
        Layer.mock(BitbucketApi.BitbucketApi)(input.bitbucket),
        Layer.mock(GitHubCli.GitHubCli)({}),
        Layer.mock(GitLabCli.GitLabCli)({}),
        Layer.mock(ForgejoCli.ForgejoCli)({ listLogins: () => Effect.succeed([]) }),
        Layer.mock(GitCafeApi.GitCafeApi)({}),
        Layer.mock(GitCafeCredentials.GitCafeCredentials)({ cliEnv: () => Effect.succeed({}) }),
        Layer.mock(TanStackSourceApi.TanStackSourceApi)({
          discoverAccounts: Effect.succeed([]),
          request: () =>
            Effect.fail(
              new TanStackSourceApi.TanStackSourceApiError({
                reason: "unauthenticated",
                detail: "No fixture Source login.",
              }),
            ),
        }),
        Layer.mock(OriginCli.OriginCli)({
          personalNamespace: () =>
            Effect.fail(
              new OriginCli.OriginCliError({
                operation: "x",
                cwd: "/",
                reason: "failed",
                detail: "x",
              }),
            ),
        }),
        Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({}),
        Layer.mock(VcsProcess.VcsProcess)(input.process),
      ),
    ),
  );

const processOutput = (
  stdout: string,
  options?: {
    readonly stderr?: string;
    readonly exitCode?: ChildProcessSpawner.ExitCode;
  },
): VcsProcess.VcsProcessOutput => ({
  exitCode: options?.exitCode ?? ChildProcessSpawner.ExitCode(0),
  stdout,
  stderr: options?.stderr ?? "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonEffect = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect("submits a Forgejo review without sending its summary in the preliminary GET", () => {
  const methods: string[] = [];
  const fetchReview = async (
    ...[input, init]: Parameters<Context.Service.Shape<typeof FetchHttpClient.Fetch>>
  ) => {
    const request = new Request(input instanceof Request ? input.url : String(input), {
      ...(init?.method === undefined ? {} : { method: init.method }),
      ...(init?.headers === undefined ? {} : { headers: init.headers }),
      ...(init?.body === undefined ? {} : { body: init.body }),
    });
    methods.push(request.method);
    if (request.method === "GET") {
      assert.strictEqual(request.url, "https://forgejo.test/api/v1/repos/maria/project/pulls/42");
      return new Response(
        encodeJson({
          number: 42,
          title: "Review target",
          body: "",
          html_url: "https://forgejo.test/maria/project/pulls/42",
          user: { login: "maria" },
          state: "open",
          merged: false,
          head: { ref: "feature", sha: "head", repo: null },
          base: { ref: "main", sha: "base", repo: null },
          created_at: "2026-09-13T00:00:00Z",
          updated_at: "2026-09-13T00:00:00Z",
          closed_at: null,
          merged_at: null,
          labels: [],
        }),
      );
    }
    assert.strictEqual(request.method, "POST");
    assert.strictEqual(
      request.url,
      "https://forgejo.test/api/v1/repos/maria/project/pulls/42/reviews",
    );
    assert.deepStrictEqual(JSON.parse(await request.text()), {
      event: "COMMENT",
      body: "Review summary",
      commit_id: "head",
      comments: [],
    });
    return new Response('{"id":1}', { status: 200 });
  };
  return Effect.gen(function* () {
    const cli = yield* ForgejoCli.make;
    const provider = yield* ForgejoPullRequestProvider.make.pipe(
      Effect.provideService(ForgejoCli.ForgejoCli, cli),
    );
    yield* provider.submitReview({
      cwd: "/repo",
      repository: "maria/project",
      host: "forgejo.test",
      number: 42,
      verdict: "comment",
      body: "Review summary",
      comments: [],
    });
    assert.deepStrictEqual(methods, ["GET", "POST"]);
  }).pipe(
    Effect.provideService(
      FetchHttpClient.Fetch,
      Object.assign(fetchReview, { preconnect: () => undefined }),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        exists: () => Effect.succeed(true),
        readFileString: () =>
          Effect.succeed(
            encodeJson({ hosts: { "forgejo.test": { type: "Application", token: "test-token" } } }),
          ),
      }),
    ),
    Effect.provide(
      Layer.mock(VcsProcess.VcsProcess)({
        run: (input) => {
          if (input.command === "git") {
            assert.deepStrictEqual(input.args, ["remote", "-v"]);
            return Effect.succeed(
              processOutput("origin\thttps://forgejo.test/maria/project.git (fetch)"),
            );
          }
          assert.strictEqual(input.command, "fj");
          assert.deepStrictEqual(input.args, ["--host", "https://forgejo.test", "whoami"]);
          return Effect.succeed(processOutput(""));
        },
      }),
    ),
  );
});

it.effect("reads Forgejo checks without repository or viewer requests", () => {
  const paths: string[] = [];
  return Effect.gen(function* () {
    const provider = yield* ForgejoPullRequestProvider.make;
    const read = provider.getChangeRequestChecks;
    if (read === undefined) return yield* Effect.die("checks read missing");
    const result = yield* read({
      cwd: "/repo",
      repository: "acme/web",
      host: "forgejo.test",
      number: 1,
    });
    assert.strictEqual(result.state, "open");
    assert.strictEqual(result.checks[0]?.status, "failure");
    assert.deepStrictEqual(paths, [
      "repos/acme/web/pulls/1",
      "repos/acme/web/statuses/head?sort=recentupdate&limit=50&page=1",
      "repos/acme/web/statuses/head?sort=recentupdate&limit=50&page=2",
    ]);
  }).pipe(
    Effect.provide(
      Layer.mock(ForgejoCli.ForgejoCli)({
        api: (input) => {
          paths.push(input.path);
          assert.match(input.path, /^repos\/acme\/web\/(pulls\/1|statuses\/head)/);
          return Effect.succeed(
            processOutput(
              input.path.endsWith("pulls/1")
                ? `{"number":1,"title":"Checks","body":"","html_url":"https://forgejo.test/acme/web/pulls/1", "user":null,"state":"open","merged":false,
            "head":{"ref":"feature","sha":"head","repo":null},"base":{"ref":"main","sha":"base","repo":null},
            "created_at":"2026-09-16T00:00:00Z","updated_at":"2026-09-16T00:00:00Z","closed_at":null,"merged_at":null,"labels":[]}`
                : input.path.endsWith("page=1")
                  ? `[{"context":"build","status":"failure","description":null,"target_url":null,"updated_at":"2026-09-16T00:00:00Z"}]`
                  : "[]",
            ),
          );
        },
      }),
    ),
  );
});

it.effect.each([
  ["Ready", false, true, false, "mergeable"],
  ["Draft", true, false, true, "unknown"],
  ["Blocked", false, false, false, "unknown"],
  ["Unchecked", false, undefined, false, "unknown"],
  ["WIP: Legacy draft", undefined, false, true, "unknown"],
  ["[WIP] Legacy draft", undefined, false, true, "unknown"],
  ["WIP: Explicitly ready", false, false, false, "unknown"],
] as const)(
  "reads Forgejo mergeability for %s (draft=%s, mergeable=%s) across list, summary and detail",
  ([title, draft, mergeable, isDraft, mergeability]) => {
    const pr = {
      number: 42,
      title,
      body: "",
      html_url: "https://forgejo.test/maria/project/pulls/42",
      user: { login: "maria" },
      state: "open",
      merged: false,
      ...(draft === undefined ? {} : { draft }),
      ...(mergeable === undefined ? {} : { mergeable }),
      head: { ref: "feature", sha: "head", repo: null },
      base: { ref: "main", sha: "base", repo: null },
      created_at: "2026-09-16T00:00:00Z",
      updated_at: "2026-09-16T00:00:00Z",
      closed_at: null,
      merged_at: null,
      labels: [],
    };
    return Effect.gen(function* () {
      const provider = yield* ForgejoPullRequestProvider.make;
      const readSummary = provider.getChangeRequestSummary;
      if (readSummary === undefined) return yield* Effect.die("summary read missing");
      const input = { cwd: "/repo", repository: "maria/project", host: "forgejo.test", number: 42 };
      const list = yield* provider.listChangeRequests({
        ...input,
        state: "open",
        involvement: "all",
        viewer: "maria",
        limit: 10,
      });
      const summary = yield* readSummary(input);
      const detail = yield* provider.getChangeRequest(input);
      assert.strictEqual(list.items.length, 1);
      for (const result of [list.items[0]!, summary, detail]) {
        assert.strictEqual(result.mergeability, mergeability);
        assert.strictEqual(result.isDraft, isDraft);
      }
    }).pipe(
      Effect.provide(
        Layer.mock(ForgejoCli.ForgejoCli)({
          api: (input) => {
            const [path, query] = input.path.split("?");
            let response: unknown;
            switch (path) {
              case "repos/maria/project/pulls":
                response = new URLSearchParams(query).get("page") === "1" ? [pr] : [];
                break;
              case "repos/maria/project/pulls/42":
                response = pr;
                break;
              case "repos/maria/project":
                response = { full_name: "maria/project", permissions: { push: true, admin: true } };
                break;
              case "user":
                response = pr.user;
                break;
              case "repos/maria/project/statuses/head":
                response = [];
                break;
              default:
                return Effect.die(`Unexpected Forgejo request: ${input.path}`);
            }
            return encodeJsonEffect(response).pipe(Effect.orDie, Effect.map(processOutput));
          },
        }),
      ),
    );
  },
);

it.effect("loads Forgejo pull request references from files and commits views", () =>
  Effect.gen(function* () {
    const provider = yield* ForgejoSourceControlProvider.make;
    for (const reference of [
      "42",
      "#42",
      "https://forgejo.test/maria/project/pulls/42",
      "https://forgejo.test/maria/project/pulls/42/",
      "https://forgejo.test/maria/project/pulls/42/files?w=1#diff-1",
      "http://forgejo.test:3000/git/maria/project/pulls/42/commits",
    ]) {
      const result = yield* provider.getChangeRequest({ cwd: "/repo", reference });
      assert.strictEqual(result.number, 42);
      assert.strictEqual(result.title, "Forgejo view reference");
    }
    const invalid = yield* provider
      .getChangeRequest({
        cwd: "/repo",
        reference: "https://forgejo.test/maria/project/pulls/42invalid/files",
      })
      .pipe(Effect.result);
    assert.strictEqual(invalid._tag, "Failure");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Layer.mock(VcsProcess.VcsProcess)({}),
        Layer.mock(ForgejoCli.ForgejoCli)({
          resolveRepository: () =>
            Effect.succeed({
              login: "work",
              repository: "maria/project",
              baseUrl: "https://forgejo.test",
            }),
          api: (input) => {
            assert.strictEqual(input.path, "repos/maria/project/pulls/42");
            return encodeJsonEffect({
              number: 42,
              title: "Forgejo view reference",
              html_url: "https://forgejo.test/maria/project/pulls/42",
              state: "open",
              merged: false,
              base: { ref: "main", sha: "base", repo: null },
              head: { ref: "feature", sha: "head", repo: null },
            }).pipe(Effect.orDie, Effect.map(processOutput));
          },
        }),
      ),
    ),
  ),
);

it.effect(
  "loads Forgejo reactions on comments, reviews and inline threads and resolves review mutations",
  () => {
    const user = { login: "maria" };
    const review = {
      id: 8,
      body: "review body",
      user,
      state: "COMMENT",
      submitted_at: "2026-09-12T00:00:00Z",
      html_url: "https://forgejo.test/maria/project/pulls/2#issuecomment-37",
      comments_count: 1,
    };
    const comment = { id: 12, body: "ordinary", user, created_at: review.submitted_at };
    const responses: Record<string, unknown> = {
      user,
      "repos/maria/project/issues/2/comments": [comment],
      "repos/maria/project/pulls/2/reviews": [review],
      "repos/maria/project/pulls/2/reviews/8": review,
      "repos/maria/project/pulls/2/reviews/9": { ...review, id: 9, html_url: "" },
      "repos/maria/project/pulls/2/commits": [],
      "repos/maria/project/issues/2/reactions": [],
      "repos/maria/project/pulls/2/reviews/8/comments": [
        {
          ...comment,
          id: 38,
          body: "inline",
          path: "file.ts",
          position: 1,
          original_position: 1,
          commit_id: "head",
          original_commit_id: "head",
          resolver: null,
        },
      ],
      "repos/maria/project/issues/comments/12/reactions": [{ content: "+1", user }],
      "repos/maria/project/issues/comments/37/reactions": [{ content: "heart", user }],
      "repos/maria/project/issues/comments/38/reactions": [
        { content: "rocket", user: { login: "reviewer" } },
      ],
    };
    const writes: ForgejoCli.ForgejoApiInput[] = [];
    let reactionReads = 0;
    return Effect.gen(function* () {
      const provider = yield* ForgejoPullRequestProvider.make;
      const input = { cwd: "/repo", repository: "maria/project", host: "forgejo.test", number: 2 };
      const activity = yield* provider.getChangeRequestActivity(input);
      assert.deepStrictEqual(
        activity.comments.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          reactions: entry.reactions,
        })),
        [
          {
            id: "12",
            kind: "issue-comment",
            reactions: [{ content: "thumbs-up", count: 1, actors: [], viewerHasReacted: true }],
          },
          {
            id: "review:8",
            kind: "review",
            reactions: [{ content: "heart", count: 1, actors: [], viewerHasReacted: true }],
          },
          {
            id: "38",
            kind: "review-comment",
            reactions: [
              { content: "rocket", count: 1, actors: ["reviewer"], viewerHasReacted: false },
            ],
          },
        ],
      );
      const inlineComment = activity.comments[2];
      assert.ok(inlineComment);
      assert.deepStrictEqual(activity.reviewThreads[0]?.comments, [inlineComment]);
      for (const reacted of [true, false]) {
        yield* provider.setReaction({ ...input, subjectId: "review:8", content: "heart", reacted });
        yield* provider.setReaction({ ...input, subjectId: "38", content: "rocket", reacted });
      }
      assert.deepStrictEqual(
        writes.map(({ path, method, body }) => ({ path, method, body })),
        [
          {
            path: "repos/maria/project/issues/comments/37/reactions",
            method: "POST",
            body: { content: "heart" },
          },
          {
            path: "repos/maria/project/issues/comments/38/reactions",
            method: "POST",
            body: { content: "rocket" },
          },
          {
            path: "repos/maria/project/issues/comments/37/reactions",
            method: "DELETE",
            body: { content: "heart" },
          },
          {
            path: "repos/maria/project/issues/comments/38/reactions",
            method: "DELETE",
            body: { content: "rocket" },
          },
        ],
      );
      const missing = yield* provider
        .setReaction({ ...input, subjectId: "review:9", content: "heart", reacted: true })
        .pipe(Effect.result);
      assert.strictEqual(missing._tag, "Failure");
      if (missing._tag === "Failure") assert.include(missing.failure.detail, "comment ID");
      assert.strictEqual(writes.length, 4);
      responses["repos/maria/project/pulls/2/reviews/8/comments"] = Array.from(
        { length: 501 },
        (_, index) => ({
          ...comment,
          id: 1000 + index,
          path: "file.ts",
          position: 1,
          original_position: 1,
          commit_id: "head",
          original_commit_id: "head",
          resolver: null,
        }),
      );
      for (let index = 0; index < 500; index++) {
        responses[`repos/maria/project/issues/comments/${1000 + index}/reactions`] = [];
      }
      reactionReads = 0;
      const bounded = yield* provider.getChangeRequestActivity(input);
      assert.strictEqual(bounded.reviewThreads.length, 500);
      assert.strictEqual(
        bounded.comments.filter((entry) => entry.kind === "review-comment").length,
        500,
      );
      assert.strictEqual(bounded.commentsTruncated, true);
      assert.strictEqual(reactionReads, 502);
    }).pipe(
      Effect.provide(
        Layer.mock(ForgejoCli.ForgejoCli)({
          api: (input) => {
            if (input.method) {
              writes.push(input);
              return Effect.succeed(processOutput("{}"));
            }
            const path = input.path.split("?")[0]!;
            if (/\/issues\/comments\/\d+\/reactions$/.test(path)) reactionReads++;
            assert.ok(Object.hasOwn(responses, path), `Unexpected Forgejo request: ${path}`);
            const page = Number(new URLSearchParams(input.path.split("?")[1]).get("page"));
            return encodeJsonEffect(page > 1 ? [] : responses[path]).pipe(
              Effect.orDie,
              Effect.map(processOutput),
            );
          },
        }),
      ),
    );
  },
);

it.effect("reports implemented tools separately from locally available executables", () => {
  const processMock = {
    run: (input: VcsProcess.VcsProcessInput) => {
      if (input.command === "git") {
        return Effect.succeed(processOutput("git version 2.51.0\n"));
      }
      if (input.command === "gh" && input.args[0] === "--version") {
        return Effect.succeed(processOutput("gh version 2.83.0\n"));
      }
      if (input.command === "gh" && input.args.join(" ") === "auth status --json hosts") {
        return Effect.succeed(
          processOutput(
            encodeJson({
              hosts: {
                "github.com": [
                  {
                    state: "success",
                    active: true,
                    host: "github.com",
                    login: "juliusmarminge",
                    tokenSource: "keyring",
                    gitProtocol: "ssh",
                  },
                ],
              },
            }),
          ),
        );
      }
      return Effect.fail(
        new VcsProcessSpawnError({
          operation: input.operation,
          command: input.command,
          cwd: input.cwd,
          cause: new Error(`${input.command} not found`),
        }),
      );
    },
  } satisfies Partial<VcsProcess.VcsProcess["Service"]>;
  const layerTest = SourceControlDiscovery.layer.pipe(
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-source-control-discovery-",
      }),
    ),
    Layer.provide(Layer.mock(VcsProcess.VcsProcess)(processMock)),
    Layer.provide(
      layerSourceControlProviderRegistryTest({
        process: processMock,
        bitbucket: {
          probeAuth: Effect.succeed({
            status: "unauthenticated",
            account: Option.none(),
            host: Option.some("bitbucket.org"),
            detail: Option.some(
              "Add a Bitbucket token in Settings → Source Control, or set the T3CODE_BITBUCKET_* environment variables on the server.",
            ),
          }),
        },
      }),
    ),
    Layer.provideMerge(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const discovery = yield* SourceControlDiscovery.SourceControlDiscovery;
    const result = yield* discovery.discover;

    assert.deepStrictEqual(
      result.versionControlSystems.map((item) => ({
        kind: item.kind,
        implemented: item.implemented,
        status: item.status,
      })),
      [
        { kind: "git", implemented: true, status: "available" },
        { kind: "jj", implemented: false, status: "missing" },
      ],
    );
    assert.deepStrictEqual(
      result.sourceControlProviders.map((item) => ({
        kind: item.kind,
        status: item.status,
        auth: item.auth.status,
        account: item.auth.account,
      })),
      [
        {
          kind: "github",
          status: "available",
          auth: "authenticated",
          account: Option.some("juliusmarminge"),
        },
        {
          kind: "gitlab",
          status: "missing",
          auth: "unknown",
          account: Option.none(),
        },
        {
          kind: "azure-devops",
          status: "missing",
          auth: "unknown",
          account: Option.none(),
        },
        {
          kind: "bitbucket",
          status: "available",
          auth: "unauthenticated",
          account: Option.none(),
        },
        {
          kind: "forgejo",
          status: "missing",
          auth: "unknown",
          account: Option.none(),
        },
        {
          kind: "gitcafe",
          status: "missing",
          auth: "unknown",
          account: Option.none(),
        },
        {
          kind: "tanstack-source",
          status: "available",
          auth: "unauthenticated",
          account: Option.none(),
        },
        {
          kind: "cursor-origin",
          status: "missing",
          auth: "unknown",
          account: Option.none(),
        },
      ],
    );
    const bitbucket = result.sourceControlProviders.find((item) => item.kind === "bitbucket");
    assert.ok(bitbucket);
    assert.strictEqual(bitbucket.executable, undefined);
  }).pipe(Effect.provide(layerTest));
});

it.effect("probes provider authentication without exposing token details", () => {
  const processMock = {
    run: (input: VcsProcess.VcsProcessInput) => {
      if (input.args[0] === "--version") {
        return Effect.succeed(processOutput(`${input.command} version test\n`));
      }
      if (input.command === "gh" && input.args.join(" ") === "auth status --json hosts") {
        return Effect.succeed(
          processOutput(
            encodeJson({
              hosts: {
                "github.com": [
                  {
                    state: "success",
                    active: true,
                    host: "github.com",
                    login: "octocat",
                    tokenSource: "keyring",
                    gitProtocol: "ssh",
                  },
                ],
              },
            }),
          ),
        );
      }
      if (input.command === "glab" && input.args.join(" ") === "auth status") {
        return Effect.succeed(
          processOutput(`gitlab.com
Logged in to gitlab.com as gitlab-user
`),
        );
      }
      if (input.command === "tea" && input.args[0] === "login") {
        return Effect.succeed(
          processOutput(
            encodeJson([
              {
                name: "forgejo",
                url: "https://forgejo.example.com",
                ssh_host: "forgejo.example.com",
                user: "forgejo-user",
                valid: "true",
                default: "true",
              },
            ]),
          ),
        );
      }
      if (
        input.command === "az" &&
        input.args.join(" ") === "account show --query user.name -o tsv"
      ) {
        return Effect.succeed(processOutput("azure-user@example.com\n"));
      }
      if (input.command === "cafe") {
        assert.isUndefined(input.env);
      }
      return Effect.fail(
        new VcsProcessSpawnError({
          operation: input.operation,
          command: input.command,
          cwd: input.cwd,
          cause: new Error(`${input.command} not found`),
        }),
      );
    },
  } satisfies Partial<VcsProcess.VcsProcess["Service"]>;
  const layerTest = SourceControlDiscovery.layer.pipe(
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-source-control-auth-discovery-",
      }),
    ),
    Layer.provide(Layer.mock(VcsProcess.VcsProcess)(processMock)),
    Layer.provide(
      layerSourceControlProviderRegistryTest({
        process: processMock,
        bitbucket: {
          probeAuth: Effect.succeed({
            status: "authenticated",
            account: Option.some("bitbucket-user"),
            host: Option.some("bitbucket.org"),
            detail: Option.none(),
          }),
        },
      }),
    ),
    Layer.provideMerge(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const discovery = yield* SourceControlDiscovery.SourceControlDiscovery;
    const result = yield* discovery.discover;

    assert.deepStrictEqual(
      result.sourceControlProviders.map((item) => ({
        kind: item.kind,
        auth: item.auth.status,
        account: item.auth.account,
        detail: item.auth.detail,
      })),
      [
        {
          kind: "github",
          auth: "authenticated",
          account: Option.some("octocat"),
          detail: Option.none(),
        },
        {
          kind: "gitlab",
          auth: "authenticated",
          account: Option.some("gitlab-user"),
          detail: Option.none(),
        },
        {
          kind: "azure-devops",
          auth: "authenticated",
          account: Option.some("azure-user@example.com"),
          detail: Option.none(),
        },
        {
          kind: "bitbucket",
          auth: "authenticated",
          account: Option.some("bitbucket-user"),
          detail: Option.none(),
        },
        {
          kind: "forgejo",
          auth: "authenticated",
          account: Option.some("forgejo-user"),
          detail: Option.none(),
        },
        {
          kind: "gitcafe",
          auth: "unknown",
          account: Option.none(),
          detail: Option.some(
            `VCS process failed to spawn in source-control.discovery.auth: cafe (${process.cwd()})`,
          ),
        },
        {
          kind: "tanstack-source",
          auth: "unauthenticated",
          account: Option.none(),
          detail: Option.some("No fixture Source login."),
        },
        {
          kind: "cursor-origin",
          auth: "unknown",
          account: Option.none(),
          detail: Option.some(
            `VCS process failed to spawn in source-control.discovery.auth: origin (${process.cwd()})`,
          ),
        },
      ],
    );
  }).pipe(Effect.provide(layerTest));
});

const gitCafeReference = encodeStoredReference({
  provider: SecretProviderId.make("fixture"),
  reference: "op://vault/item/token",
});

function probeGitCafe(input: {
  readonly token: string;
  readonly readToken?: () => string | undefined;
  readonly run: VcsProcess.VcsProcess["Service"]["run"];
}) {
  const process = Layer.succeed(VcsProcess.VcsProcess, { run: input.run });
  const settings = ServerSettings.ServerSettingsService.layerTest({
    gitcafe: { token: input.token, stagingToken: "fixture-staging-token" },
  });
  const resolver = Layer.mock(SecretResolver)({
    read: () => Effect.sync(() => [input.readToken?.()]),
    label: () => Effect.succeed("Test vault"),
  });
  const credentials = GitCafeCredentials.layer.pipe(
    Layer.provide(Layer.mergeAll(process, settings, resolver)),
  );
  return GitCafeSourceControlProvider.makeDiscovery.pipe(
    Effect.flatMap((discovery) => discovery.probe("/repo")),
    Effect.provide(Layer.merge(process, credentials)),
  );
}

it.effect("uses the saved GitCafe token only for auth status on git.cafe", () =>
  Effect.gen(function* () {
    const saved = "fixture-saved-token";
    for (const token of [saved, gitCafeReference]) {
      const operations: string[] = [];
      const item = yield* probeGitCafe({
        token,
        readToken: () => saved,
        run: (input) => {
          operations.push(input.operation);
          assert.strictEqual(input.command, "cafe");
          if (input.operation === "source-control.discovery.probe") {
            assert.deepStrictEqual(input.args, ["--version"]);
            assert.isUndefined(input.env);
            return Effect.succeed(processOutput("cafe version test"));
          }
          assert.deepStrictEqual(input.env, {
            CAFE_HOST: "https://git.cafe/api",
            CAFE_TOKEN: saved,
          });
          assert.deepStrictEqual(input.args, [
            "--host",
            "https://git.cafe/api",
            "--no-input",
            "--no-update-check",
            "auth",
            "status",
            "--json",
          ]);
          assert.isUndefined(input.stdin);
          return Effect.succeed(
            processOutput(
              encodeJson({ schemaVersion: 1, data: { host: "git.cafe", username: "saved-user" } }),
            ),
          );
        },
      });
      assert.deepStrictEqual(operations, [
        "source-control.discovery.probe",
        "source-control.discovery.auth",
      ]);
      assert.strictEqual(item.status, "available");
      assert.deepStrictEqual(item.auth, {
        status: "authenticated",
        account: Option.some("saved-user"),
        host: Option.some("git.cafe"),
        detail: Option.none(),
      });
      assert.notInclude(encodeJson(item), saved);
    }
  }),
);

it.effect("does not expose a saved GitCafe token echoed in auth errors", () =>
  Effect.gen(function* () {
    const token = "fixture-rejected-token";
    const item = yield* probeGitCafe({
      token,
      run: (input) =>
        Effect.succeed(
          input.operation === "source-control.discovery.probe"
            ? processOutput("cafe version test")
            : processOutput("", {
                exitCode: ChildProcessSpawner.ExitCode(1),
                stderr: encodeJson({
                  schemaVersion: 1,
                  error: {
                    code: "AUTHENTICATION_REQUIRED",
                    status: 401,
                    message: `Rejected ${token}`,
                  },
                }),
              }),
        ),
    });
    assert.strictEqual(item.auth.status, "unauthenticated");
    assert.deepStrictEqual(item.auth.detail, Option.none());
    assert.notInclude(encodeJson(item), token);
  }),
);

it.effect("skips GitCafe auth status when the saved token reference is unreadable", () =>
  Effect.gen(function* () {
    const item = yield* probeGitCafe({
      token: gitCafeReference,
      run: (input) => {
        assert.strictEqual(input.operation, "source-control.discovery.probe");
        assert.isUndefined(input.env);
        return Effect.succeed(processOutput("cafe version test"));
      },
    });
    assert.strictEqual(item.status, "available");
    assert.deepStrictEqual(item.version, Option.some("cafe version test"));
    assert.strictEqual(item.auth.status, "unauthenticated");
    assert.deepStrictEqual(item.auth.host, Option.some("git.cafe"));
    assert.include(Option.getOrThrow(item.auth.detail), "Test vault");
    assert.notInclude(encodeJson(item), "op://");
  }),
);

it.effect("reports a missing GitCafe CLI without resolving a saved token", () =>
  Effect.gen(function* () {
    const item = yield* probeGitCafe({
      token: gitCafeReference,
      readToken: () => assert.fail("The saved token should only be read for auth status."),
      run: (input) => {
        assert.strictEqual(input.operation, "source-control.discovery.probe");
        return Effect.fail(
          new VcsProcessSpawnError({
            operation: input.operation,
            command: input.command,
            cwd: input.cwd,
            cause: new Error("cafe not found"),
          }),
        );
      },
    });
    assert.strictEqual(item.status, "missing");
    assert.strictEqual(item.auth.status, "unknown");
  }),
);

it.effect("discovers Forgejo accounts and retains the server port", () =>
  Effect.gen(function* () {
    const auth = ForgejoSourceControlProvider.discovery.parseAuth(
      processOutput(
        yield* encodeJsonEffect([
          {
            name: "work",
            url: "http://forgejo.local:3000",
            ssh_host: "git.forgejo.local",
            user: "maria",
            default: "true",
            valid: "true",
          },
        ]),
      ),
    );
    assert.deepStrictEqual(
      firstNonEmptyLine("\u001b[1mtea version 0.16.0\u001b[0m\n"),
      Option.some("tea version 0.16.0"),
    );
    assert.strictEqual(auth.status, "authenticated");
    assert.deepStrictEqual(auth.account, Option.some("maria"));
    assert.deepStrictEqual(auth.host, Option.some("forgejo.local:3000"));
    const revoked = ForgejoSourceControlProvider.discovery.parseAuth(
      processOutput(
        encodeJson([
          {
            name: "work",
            url: "http://forgejo.local:3000",
            user: "maria",
            default: "true",
            valid: "false",
          },
        ]),
      ),
    );
    assert.strictEqual(revoked.status, "unauthenticated");
    const refined = ForgejoSourceControlProvider.discovery.refineUnknownRemote({
      cwd: "/repo",
      context: {
        provider: {
          kind: "unknown",
          name: "git.forgejo.local",
          baseUrl: "https://git.forgejo.local",
        },
        remoteName: "origin",
        remoteUrl: "git@git.forgejo.local:maria/project.git",
      },
      auth: processOutput(
        yield* encodeJsonEffect([
          {
            name: "work",
            url: "http://forgejo.local:3000",
            ssh_host: "git.forgejo.local",
            user: "maria",
            default: "true",
          },
        ]),
      ),
    });
    assert.deepStrictEqual(refined, {
      kind: "forgejo",
      name: "Forgejo / Gitea",
      baseUrl: "http://forgejo.local:3000",
    });
  }),
);

it.effect("does not choose a default Forgejo login across ambiguous SSH server ports", () =>
  Effect.gen(function* () {
    const logins = ForgejoCli.parseForgejoLogins(
      yield* encodeJsonEffect([
        {
          name: "one",
          url: "http://forgejo.local:3000",
          ssh_host: "forgejo.local",
          user: "maria",
          default: "true",
        },
        {
          name: "two",
          url: "http://forgejo.local:4000",
          ssh_host: "forgejo.local",
          user: "maria",
          default: "false",
        },
      ]),
    );
    const remote = ForgejoCli.parseForgejoRemote("git@forgejo.local:maria/project.git");
    assert.isNotNull(remote);
    assert.deepStrictEqual(
      ForgejoCli.parseForgejoRemote("forgejo.local:maria/project.git"),
      remote,
    );
    assert.isUndefined(ForgejoCli.matchForgejoLogin(logins, remote!));
    assert.strictEqual(
      ForgejoCli.matchForgejoLogin(logins, remote!, "forgejo.local:4000")?.name,
      "two",
    );
    assert.isUndefined(ForgejoCli.matchForgejoLogin(logins, remote!, "other.local:4000"));
    const alias = ForgejoCli.parseForgejoRemote("git@ssh.forgejo.local:maria/project.git");
    assert.isNotNull(alias);
    assert.isUndefined(ForgejoCli.matchForgejoLogin(logins, alias!, "forgejo.local:4000"));
    const refined = ForgejoSourceControlProvider.discovery.refineUnknownRemote({
      cwd: "/repo",
      context: {
        provider: { kind: "unknown", name: "Forgejo", baseUrl: "https://forgejo.local" },
        remoteName: "origin",
        remoteUrl: "git@forgejo.local:maria/project.git",
        requestedHost: "forgejo.local:4000",
      },
      auth: processOutput(yield* encodeJsonEffect(logins)),
    });
    assert.strictEqual(refined?.baseUrl, "http://forgejo.local:4000");
    const https = ForgejoCli.parseForgejoRemote("http://forgejo.local:4000/maria/project.git");
    assert.isNotNull(https);
    assert.strictEqual(ForgejoCli.matchForgejoLogin(logins, https!)?.name, "two");
    const hostOnly = ForgejoCli.parseForgejoRemote("http://forgejo.local:4000");
    assert.strictEqual(
      ForgejoCli.matchForgejoLogin(logins, hostOnly!, undefined, true)?.name,
      "two",
    );
    const mounted = logins.map((login) => ({
      ...login,
      url: `http://forgejo.local:4000/${login.name}`,
    }));
    assert.isUndefined(ForgejoCli.matchForgejoLogin(mounted, hostOnly!, undefined, true));
  }),
);

it.effect("rejects HTTP failures even when tea exits successfully", () =>
  Effect.gen(function* () {
    const cli = yield* ForgejoCli.make;
    const result = yield* cli
      .api({
        cwd: "/repo",
        repository: "http://forgejo.local:3000/maria/project",
        path: "repos/maria/project/pulls/42",
        method: "PATCH",
        body: { state: "closed" },
      })
      .pipe(Effect.result);
    assert.strictEqual(result._tag, "Failure");
    if (result._tag === "Failure")
      assert.strictEqual(
        result.failure.detail,
        "Forgejo repository or pull request was not found.",
      );
  }).pipe(
    Effect.provideService(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        exists: () => Effect.succeed(false),
      }),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make(() => {
        throw new Error("tea must handle its own HTTP request");
      }),
    ),
    Effect.provide(
      Layer.mock(VcsProcess.VcsProcess)({
        run: (input) => {
          if (input.args[0] === "api") {
            assert.strictEqual(input.stdin, '{"state":"closed"}');
            assert.include(input.args, "work");
            assert.include(
              input.args,
              "http://forgejo.local:3000/api/v1/repos/maria/project/pulls/42",
            );
          }
          return Effect.succeed(
            input.args[0] === "login"
              ? processOutput(
                  encodeJson([
                    {
                      name: "work",
                      url: "http://forgejo.local:3000",
                      ssh_host: "forgejo.local",
                      user: "maria",
                      default: "true",
                    },
                  ]),
                )
              : processOutput('{"message":"not found"}', { stderr: "HTTP/1.1 404 Not Found\n" }),
          );
        },
      }),
    ),
  ),
);

it.effect("routes mounted Forgejo repositories without repeating the mount in API paths", () =>
  Effect.gen(function* () {
    const cli = yield* ForgejoCli.make;
    const viewer = yield* cli.api({ cwd: "/upstream-only", host: "code.test", path: "user" });
    assert.strictEqual(viewer.stdout, "[]");
    const mountedRepository = yield* cli.resolveRepository({
      cwd: "/upstream-only",
      host: "code.test",
      repository: "maria/project",
    });
    assert.strictEqual(mountedRepository.baseUrl, "https://code.test/forgejo");
    assert.strictEqual(mountedRepository.repository, "maria/project");
    for (const path of [
      "repos/forgejo/maria/project/pulls?state=open",
      "repos/forgejo/maria/project",
      "repos/reviewer/project/contents/file.ts",
    ]) {
      const result = yield* cli.api({
        cwd: "/repo",
        repository: "forgejo/maria/project",
        context: {
          provider: { kind: "forgejo", name: "Forgejo", baseUrl: "https://code.test/forgejo" },
          remoteName: "origin",
          remoteUrl: "https://code.test/forgejo/maria/project.git",
        },
        path,
      });
      assert.strictEqual(result.stdout, "[]");
    }
    const sameOwnerAsMount = yield* cli.resolveRepository({
      cwd: "/repo",
      repository: "forgejo/project",
      context: {
        provider: { kind: "forgejo", name: "Forgejo", baseUrl: "https://code.test/forgejo" },
        remoteName: "origin",
        remoteUrl: "ssh://git@code.test/forgejo/project.git",
      },
    });
    assert.strictEqual(sameOwnerAsMount.command, "tea");
    assert.strictEqual(sameOwnerAsMount.repository, "forgejo/project");
  }).pipe(
    Effect.provideService(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        exists: () => Effect.succeed(true),
        readFileString: () =>
          Effect.succeed(
            encodeJson({
              hosts: { "code.test/forgejo": { type: "Application", token: "test-token" } },
            }),
          ),
      }),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make(() => {
        throw new Error("tea must handle its own HTTP request");
      }),
    ),
    Effect.provide(
      Layer.mock(VcsProcess.VcsProcess)({
        run: (input) => {
          if (input.command === "git")
            return Effect.succeed(processOutput("", { exitCode: ChildProcessSpawner.ExitCode(2) }));
          if (input.args[0] === "login")
            return Effect.succeed(
              processOutput(
                encodeJson([
                  {
                    name: "mounted",
                    url: "https://code.test/forgejo",
                    ssh_host: "code.test",
                    user: "maria",
                    default: "true",
                  },
                ]),
              ),
            );
          const supported = [
            "https://code.test/forgejo/api/v1/user",
            "https://code.test/forgejo/api/v1/repos/maria/project/pulls?state=open",
            "https://code.test/forgejo/api/v1/repos/maria/project",
            "https://code.test/forgejo/api/v1/repos/reviewer/project/contents/file.ts",
          ];
          if (input.args.at(-1)?.endsWith("/user")) assert.notInclude(input.args, "--repo");
          assert.strictEqual(input.command, "tea");
          return Effect.succeed(
            supported.includes(input.args.at(-1) ?? "")
              ? processOutput("[]", { stderr: "HTTP/1.1 200 OK\n" })
              : processOutput("{}", { stderr: "HTTP/1.1 404 Not Found\n" }),
          );
        },
      }),
    ),
  ),
);

it.effect("prefers fj for HTTP and ported SSH aliases on root servers", () => {
  const commands: string[] = [];
  const requests: string[] = [];
  return Effect.gen(function* () {
    const cli = yield* ForgejoCli.make;
    for (const remoteUrl of [
      "http://forgejo.local:3000/maria/project.git",
      "ssh://git@ssh.forgejo.local:2222/maria/project.git",
      "ssh://git@forgejo.local:2222/maria/project.git",
    ]) {
      const result = yield* cli.api({
        cwd: "/repo",
        repository: "maria/project",
        context: {
          provider: {
            kind: "forgejo",
            name: "Forgejo",
            baseUrl: "http://forgejo.local:3000",
          },
          remoteName: "origin",
          remoteUrl,
          requestedHost: "forgejo.local:3000",
        },
        path: "repos/maria/project/issues/42/comments",
        method: "POST",
        body: { body: "verified through fj" },
      });
      assert.strictEqual(result.stdout, '{"id":99}');
    }
    assert.deepStrictEqual(commands, ["fj"]);
    assert.deepStrictEqual(requests, [
      "http://forgejo.local:3000/api/v1/repos/maria/project/issues/42/comments",
      "http://forgejo.local:3000/api/v1/repos/maria/project/issues/42/comments",
      "http://forgejo.local:3000/api/v1/repos/maria/project/issues/42/comments",
    ]);
    const viewer = yield* cli.api({
      cwd: "/no-remotes",
      host: "forgejo.local:3000",
      path: "user",
    });
    assert.strictEqual(viewer.stdout, '{"login":"maria"}');
    assert.strictEqual(requests.at(-1), "https://forgejo.local:3000/api/v1/user");
    const upstreamViewer = yield* cli.api({
      cwd: "/upstream-only",
      host: "forgejo.local:3000",
      path: "user",
    });
    assert.strictEqual(upstreamViewer.stdout, '{"login":"maria"}');
    assert.strictEqual(requests.at(-1), "http://forgejo.local:3000/api/v1/user");
    const upstreamRepository = yield* cli.resolveRepository({
      cwd: "/upstream-only",
      host: "forgejo.local:3000",
      repository: "maria/project",
    });
    assert.strictEqual(upstreamRepository.baseUrl, "http://forgejo.local:3000");
    assert.strictEqual(upstreamRepository.repository, "maria/project");
    const httpViewer = yield* cli.api({ cwd: "/repo", host: "forgejo.local:3000", path: "user" });
    assert.strictEqual(httpViewer.stdout, '{"login":"maria"}');
    assert.strictEqual(requests.at(-1), "http://forgejo.local:3000/api/v1/user");
  }).pipe(
    Effect.provideService(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        exists: () => Effect.succeed(true),
        readFileString: () =>
          Effect.succeed(
            encodeJson({
              hosts: {
                "forgejo.local:3000": { type: "Application", token: "test-token" },
                "forgejo.local:4000": { type: "Application", token: "other-token" },
              },
              aliases: { "ssh.forgejo.local:2222": "forgejo.local:3000" },
            }),
          ),
      }),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        requests.push(request.url);
        if (request.url.endsWith("/user")) {
          assert.strictEqual(request.method, "GET");
          assert.strictEqual(request.headers.authorization, "token test-token");
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response('{"login":"maria"}')),
          );
        }
        assert.strictEqual(request.method, "POST");
        assert.strictEqual(request.headers.authorization, "token test-token");
        assert.strictEqual(request.body._tag, "Uint8Array");
        if (request.body._tag === "Uint8Array")
          assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(request.body.body)), {
            body: "verified through fj",
          });
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response('{"id":99}', { status: 201 })),
        );
      }),
    ),
    Effect.provide(
      Layer.mock(VcsProcess.VcsProcess)({
        run: (input) => {
          commands.push(input.command);
          if (input.command === "git")
            return Effect.succeed(
              input.cwd === "/no-remotes"
                ? processOutput("", { exitCode: ChildProcessSpawner.ExitCode(2) })
                : processOutput(
                    `${input.cwd === "/upstream-only" ? "upstream" : "origin"}\thttp://forgejo.local:3000/maria/project.git (fetch)\nother\thttp://forgejo.local:3000/maria/other.git (fetch)\nunrelated\thttp://other.local:3000/maria/project.git (fetch)`,
                  ),
            );
          assert.strictEqual(input.command, "fj");
          assert.deepStrictEqual(input.args, [
            "--host",
            input.cwd === "/no-remotes"
              ? "https://forgejo.local:3000"
              : "http://forgejo.local:3000",
            "whoami",
          ]);
          return Effect.succeed(processOutput(""));
        },
      }),
    ),
  );
});

it.effect("loads later fj review pages when the server caps pages below the requested size", () => {
  const pages: number[] = [];
  let issueCommentRequests = 0;
  return Effect.gen(function* () {
    const cli = yield* ForgejoCli.make;
    const provider = yield* ForgejoPullRequestProvider.make.pipe(
      Effect.provideService(ForgejoCli.ForgejoCli, cli),
    );
    const activity = yield* provider.getChangeRequestActivity({
      cwd: "/repo",
      repository: "maria/project",
      host: "forgejo.test",
      number: 42,
    });
    assert.strictEqual(activity.commentCount, 42);
    assert.strictEqual(activity.comments.at(-1)?.id, "review:41");
    assert.strictEqual(activity.commentsTruncated, false);
    assert.deepStrictEqual(pages, [1, 2, 3]);
    assert.strictEqual(issueCommentRequests, 1);
  }).pipe(
    Effect.provideService(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        exists: () => Effect.succeed(true),
        readFileString: () =>
          Effect.succeed(
            encodeJson({ hosts: { "forgejo.test": { type: "Application", token: "test-token" } } }),
          ),
      }),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        const url = new URL(request.url);
        if (url.pathname === "/api/v1/repos/maria/project/issues/42/comments") {
          issueCommentRequests++;
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                encodeJson([
                  {
                    id: 100,
                    body: "Unpaginated issue comment",
                    user: { login: "maria" },
                    created_at: "2026-09-13T00:00:00Z",
                  },
                ]),
              ),
            ),
          );
        }
        if (url.pathname.endsWith("/reviews")) {
          const page = Number(url.searchParams.get("page"));
          pages.push(page);
          assert.ok(page >= 1 && page <= 3);
          const reviews = Array.from({ length: page < 3 ? 20 : 1 }, (_, index) => ({
            id: (page - 1) * 20 + index + 1,
            body: "Review from a capped page",
            user: { login: "maria" },
            state: "COMMENT",
            submitted_at: "2026-09-13T00:00:00Z",
            comments_count: 0,
          }));
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(encodeJson(reviews), {
                headers:
                  page === 2
                    ? {}
                    : {
                        Link:
                          page === 1
                            ? `<${url.origin}${url.pathname}?limit=50&page=2>; rel="next"`
                            : `<${url.origin}${url.pathname}?limit=50&page=1>; rel="prev"`,
                      },
              }),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(encodeJson(url.pathname === "/api/v1/user" ? { login: "maria" } : [])),
          ),
        );
      }),
    ),
    Effect.provide(
      Layer.mock(VcsProcess.VcsProcess)({
        run: (input) => {
          if (input.command === "git") {
            assert.deepStrictEqual(input.args, ["remote", "-v"]);
            return Effect.succeed(
              processOutput("origin\thttps://forgejo.test/maria/project.git (fetch)"),
            );
          }
          assert.strictEqual(input.command, "fj");
          assert.deepStrictEqual(input.args, ["--host", "https://forgejo.test", "whoami"]);
          return Effect.succeed(processOutput(""));
        },
      }),
    ),
  );
});

it.effect("falls back to tea when fj is missing or has no account for this server", () =>
  Effect.gen(function* () {
    for (const scenario of ["missing-cli", "missing-account", "stale-invalid-storage"] as const) {
      const commands: string[] = [];
      yield* Effect.gen(function* () {
        const cli = yield* ForgejoCli.make;
        const result = yield* cli.api({
          cwd: "/repo",
          repository: "https://forgejo.local:3000/maria/project",
          path: "repos/maria/project/pulls",
        });
        assert.strictEqual(result.stdout, "[]");
        assert.deepStrictEqual(
          commands,
          scenario === "missing-account" ? ["tea", "tea"] : ["fj", "tea", "tea"],
        );
        const viewer = yield* cli.api({
          cwd: "/upstream-only",
          host: "forgejo.local:3000",
          path: "user",
        });
        assert.strictEqual(viewer.stdout, "[]");
      }).pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.makeNoop({
            exists: () => Effect.succeed(true),
            readFileString: () =>
              Effect.succeed(
                scenario === "stale-invalid-storage"
                  ? "invalid json"
                  : encodeJson({
                      hosts: {
                        [scenario === "missing-cli" ? "forgejo.local:3000" : "other.local"]: {
                          type: "Application",
                          token: "test-token",
                        },
                      },
                    }),
              ),
          }),
        ),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => {
            throw new Error("tea must handle its own HTTP request");
          }),
        ),
        Effect.provide(
          Layer.mock(VcsProcess.VcsProcess)({
            run: (input) => {
              commands.push(input.command);
              if (input.command === "git")
                return Effect.succeed(
                  processOutput("", { exitCode: ChildProcessSpawner.ExitCode(2) }),
                );
              if (input.command === "fj")
                return Effect.fail(
                  new VcsProcessSpawnError({
                    operation: input.operation,
                    command: input.command,
                    cwd: input.cwd,
                    cause: new Error("fj not found"),
                  }),
                );
              assert.strictEqual(input.command, "tea");
              if (input.args.at(-1)?.endsWith("/user")) assert.notInclude(input.args, "--repo");
              return Effect.succeed(
                input.args[0] === "login"
                  ? processOutput(
                      encodeJson([
                        {
                          name: "work",
                          url: "https://forgejo.local:3000",
                          user: "maria",
                          default: "true",
                          valid: "true",
                        },
                      ]),
                    )
                  : processOutput("[]", { stderr: "HTTP/1.1 200 OK\n" }),
              );
            },
          }),
        ),
      );
    }
  }),
);

it.effect("handles fj mutation statuses without retrying failures or reading absent bodies", () =>
  Effect.gen(function* () {
    for (const status of [204, 205, 302, 401, 403, 404, 429, 500]) {
      let writes = 0;
      yield* Effect.gen(function* () {
        const cli = yield* ForgejoCli.make;
        const result = yield* cli
          .api({
            cwd: "/repo",
            repository: "https://forgejo.local/maria/project",
            path: "repos/maria/project/issues/42/comments",
            method: "POST",
            body: { body: "only once" },
          })
          .pipe(Effect.result);
        assert.strictEqual(result._tag, status < 300 ? "Success" : "Failure");
        if (result._tag === "Success") assert.strictEqual(result.success.stdout, "");
        if (result._tag === "Failure") {
          assert.strictEqual(result.failure.command, "fj");
          assert.strictEqual(result.failure.httpStatus, status);
        }
        assert.strictEqual(writes, 1);
      }).pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.makeNoop({
            exists: () => Effect.succeed(true),
            readFileString: () =>
              Effect.succeed(
                encodeJson({
                  hosts: {
                    "forgejo.local": { type: "Application", token: "test-token" },
                  },
                }),
              ),
          }),
        ),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            writes++;
            assert.strictEqual(
              request.url,
              "https://forgejo.local/api/v1/repos/maria/project/issues/42/comments",
            );
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(status < 300 ? null : "", {
                  status,
                  headers: { location: "https://other.local/" },
                }),
              ),
            );
          }),
        ),
        Effect.provide(
          Layer.mock(VcsProcess.VcsProcess)({
            run: (input) => {
              assert.strictEqual(
                input.command,
                "fj",
                "a failed mutation must never switch accounts or CLI",
              );
              return Effect.succeed(processOutput(""));
            },
          }),
        ),
      );
    }
  }),
);

it.effect(
  "discovers fj first and retains configured authentication failures instead of switching accounts",
  () =>
    Effect.gen(function* () {
      for (const scenario of ["authenticated", "revoked", "missing", "invalid-storage"] as const) {
        const commands: string[] = [];
        yield* Effect.gen(function* () {
          const spec = yield* ForgejoSourceControlProvider.makeDiscovery;
          assert.strictEqual(spec.type, "managed-cli");
          if (spec.type !== "managed-cli") return;
          const result = yield* spec.probe("/repo");
          assert.strictEqual(result.executable, scenario === "missing" ? "tea" : "fj");
          assert.strictEqual(
            result.auth.status,
            scenario === "revoked"
              ? "unauthenticated"
              : scenario === "invalid-storage"
                ? "unknown"
                : "authenticated",
          );
          if (scenario !== "revoked" && scenario !== "invalid-storage")
            assert.deepStrictEqual(result.auth.host, Option.some("forgejo.local:3000"));
          assert.deepStrictEqual(
            result.auth.account,
            scenario === "authenticated" || scenario === "missing"
              ? Option.some("maria")
              : Option.none(),
          );
          assert.strictEqual(
            commands.some((command) => command.startsWith("tea ")),
            scenario === "missing",
          );
          assert.include(commands, "fj version");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ForgejoCli.ForgejoCli)({
                getAccount: (input) => {
                  assert.strictEqual(scenario, "authenticated");
                  assert.deepStrictEqual(input, {
                    cwd: "/repo",
                    baseUrl: "http://forgejo.local:3000",
                  });
                  return Effect.succeed("maria");
                },
                listLogins: (input) => {
                  assert.strictEqual(
                    input.remoteUrl,
                    "http://forgejo.local:3000/maria/project.git",
                  );
                  if (scenario === "invalid-storage")
                    return Effect.fail(
                      new ForgejoCli.ForgejoCliError({
                        command: "fj",
                        cwd: input.cwd,
                        reason: "authentication",
                        detail: "fj authentication storage is invalid.",
                      }),
                    );
                  return Effect.succeed([
                    {
                      name: "forgejo.local:3000",
                      url: "http://forgejo.local:3000",
                      user: "",
                      default: "false",
                    },
                  ]);
                },
              }),
              Layer.mock(VcsProcess.VcsProcess)({
                run: (input) => {
                  commands.push(`${input.command} ${input.args.join(" ")}`);
                  if (input.command === "git")
                    return Effect.succeed(
                      processOutput("http://forgejo.local:3000/maria/project.git\n"),
                    );
                  if (input.command === "fj") {
                    if (scenario === "missing")
                      return Effect.fail(
                        new VcsProcessSpawnError({
                          operation: input.operation,
                          command: input.command,
                          cwd: input.cwd,
                          cause: new Error("fj not found"),
                        }),
                      );
                    if (input.args[0] === "version")
                      return Effect.succeed(processOutput("fj 0.10.0"));
                    if (scenario === "invalid-storage") {
                      assert.deepStrictEqual(input.args, ["auth", "list"]);
                      return Effect.succeed(processOutput(""));
                    }
                    assert.deepStrictEqual(input.args, [
                      "--host",
                      "http://forgejo.local:3000",
                      "whoami",
                    ]);
                    return Effect.succeed(
                      processOutput("", {
                        exitCode: ChildProcessSpawner.ExitCode(scenario === "revoked" ? 1 : 0),
                      }),
                    );
                  }
                  assert.strictEqual(input.command, "tea");
                  return Effect.succeed(
                    input.args[0] === "--version"
                      ? processOutput("tea version 0.16.0")
                      : processOutput(
                          encodeJson([
                            {
                              name: "work",
                              url: "http://forgejo.local:3000",
                              user: "maria",
                              default: "true",
                              valid: "true",
                            },
                          ]),
                        ),
                  );
                },
              }),
            ),
          ),
        );
      }
    }),
);

it.effect(
  "checks out fj pull refs and preserves existing branches and dirty files until forced",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const git = yield* VcsProcess.VcsProcess;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fj-checkout-" });
      const source = path.join(root, "source");
      const cwd = path.join(root, "checkout");
      yield* fs.makeDirectory(source);
      for (const args of [
        ["init", "-b", "main"],
        ["config", "user.name", "Test"],
        ["config", "user.email", "test@example.com"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: source, args });
      yield* fs.writeFileString(path.join(source, "base.txt"), "base\n");
      for (const args of [
        ["add", "base.txt"],
        ["commit", "-m", "base"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: source, args });
      const base = (yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: source,
        args: ["rev-parse", "HEAD"],
      })).stdout.trim();
      yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: root,
        args: ["clone", source, cwd],
      });
      yield* fs.writeFileString(path.join(source, "feature.txt"), "pull request change\n");
      for (const args of [
        ["add", "feature.txt"],
        ["commit", "-m", "feature"],
        ["update-ref", "refs/pull/42/head", "HEAD"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: source, args });
      const head = (yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: source,
        args: ["rev-parse", "HEAD"],
      })).stdout.trim();
      const fetched: string[] = [];
      const provider = yield* ForgejoSourceControlProvider.make.pipe(
        Effect.provideService(
          VcsProcess.VcsProcess,
          VcsProcess.VcsProcess.of({
            run: (input) => {
              if (input.args[0] !== "fetch") return git.run(input);
              const url = input.args[2];
              assert.isDefined(url);
              fetched.push(url!);
              // Only SSH transport is substituted; both paths fetch the real pull ref.
              return git.run({
                ...input,
                args: input.args.map((arg) =>
                  arg === "git@forgejo.test:reviewer/project.git" ? source : arg,
                ),
              });
            },
          }),
        ),
        Effect.provide(
          Layer.mock(ForgejoCli.ForgejoCli)({
            resolveRepository: () =>
              Effect.succeed({
                command: "fj",
                login: "work",
                repository: "reviewer/project",
                baseUrl: "https://forgejo.test",
              }),
            api: (input) => {
              assert.include(
                ["repos/reviewer/project", "repos/reviewer/project/pulls/42"],
                input.path,
              );
              return Effect.succeed(
                processOutput(
                  encodeJson(
                    input.path.endsWith("/pulls/42")
                      ? {
                          number: 42,
                          title: "Checkout",
                          html_url: "https://forgejo.test/reviewer/project/pulls/42",
                          state: "open",
                          merged: false,
                          base: { ref: "main", sha: base, repo: null },
                          head: { ref: "feature", sha: head, repo: null },
                        }
                      : {
                          full_name: "reviewer/project",
                          clone_url: source,
                          ssh_url: "git@forgejo.test:reviewer/project.git",
                          default_branch: "main",
                        },
                  ),
                ),
              );
            },
          }),
        ),
      );
      yield* provider.checkoutChangeRequest({
        cwd,
        reference: "https://forgejo.test/reviewer/project/pulls/42",
      });
      assert.strictEqual(
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd,
          args: ["branch", "--show-current"],
        })).stdout.trim(),
        "pulls/42",
      );
      assert.strictEqual(
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd,
          args: ["rev-parse", "HEAD"],
        })).stdout.trim(),
        head,
      );
      assert.strictEqual(
        yield* fs.readFileString(path.join(cwd, "feature.txt")),
        "pull request change\n",
      );
      for (const args of [
        ["checkout", "main"],
        ["branch", "-f", "pulls/42", "main"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd, args });
      yield* fs.writeFileString(path.join(cwd, "base.txt"), "uncommitted work\n");
      yield* provider.checkoutChangeRequest({ cwd, reference: "42" });
      assert.strictEqual(
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd,
          args: ["rev-parse", "HEAD"],
        })).stdout.trim(),
        base,
      );
      assert.strictEqual(yield* fs.exists(path.join(cwd, "feature.txt")), false);
      yield* provider.checkoutChangeRequest({
        cwd,
        reference: "42",
        force: true,
        context: {
          provider: { kind: "forgejo", name: "Forgejo", baseUrl: "https://forgejo.test" },
          remoteName: "origin",
          remoteUrl: "git@forgejo.test:maria/project.git",
        },
      });
      assert.strictEqual(
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd,
          args: ["rev-parse", "HEAD"],
        })).stdout.trim(),
        head,
      );
      assert.strictEqual(
        yield* fs.readFileString(path.join(cwd, "base.txt")),
        "uncommitted work\n",
      );
      assert.strictEqual(
        yield* fs.readFileString(path.join(cwd, "feature.txt")),
        "pull request change\n",
      );
      assert.deepStrictEqual(fetched, [source, source, "git@forgejo.test:reviewer/project.git"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(VcsProcess.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
);

const sourceRemote = "https://source.tanstack.com/@Acme/Web.git";
const sourceItem = {
  number: 42,
  title: "Fix Source review",
  state: "open",
  draft: false,
  author: "alice",
  head: "Acme:fix/review",
  createdAt: 1_000,
};
const sourceDetail = {
  ...sourceItem,
  base: "main",
  body: "Fixes review",
  headRepo: "Acme/Web",
  headSha: "a".repeat(40),
  mergedAt: null,
  mergeable: true,
  changedFiles: 2,
};
const sourceFileRows = [
  { path: "new.ts", oldPath: "old.ts", additions: 3, deletions: 1 },
  { path: "binary.png" },
];
const sourcePatch =
  "diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-old\n+new\n";
const sourcePull = {
  host: "source.tanstack.com",
  repository: "@Acme/Web",
  cwd: "/repo",
  number: 42,
};

it("routes Source clone URLs and pull request links through stable repository keys", () => {
  assert.equal(detectSourceControlProviderFromRemoteUrl(sourceRemote)?.kind, "tanstack-source");
  assert.equal(normalizeGitRemoteUrl(sourceRemote), "source.tanstack.com/acme/web");
  assert.equal(
    normalizeGitRemoteUrl(sourceRemote.replace("@", "%40")),
    "source.tanstack.com/acme/web",
  );
  assert.deepEqual(parseChangeRequestUrl("https://source.tanstack.com/@Acme/Web/pull/42"), {
    host: "source.tanstack.com",
    repository: "acme/web",
    number: 42,
  });
  assert.isNull(
    parseChangeRequestUrl(
      "https://source.tanstack.com.evil.test/@Acme/Web/pull/42",
      "tanstack-source",
    ),
  );
  assert.isNull(
    parseChangeRequestUrl("https://token@source.tanstack.com/@Acme/Web/pull/42", "tanstack-source"),
  );
});

it.effect("looks up TanStack Source clone URLs from a full source.tanstack.com URL", () =>
  Effect.gen(function* () {
    const provider = yield* TanStackSourceSourceControlProvider.make;
    const urls = yield* provider.getRepositoryCloneUrls({
      cwd: "/repo",
      repository: "https://source.tanstack.com/@Acme/Web.git",
    });
    assert.deepEqual(urls, {
      nameWithOwner: "Acme/Web",
      url: sourceRemote,
      sshUrl: sourceRemote,
    });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.mock(VcsProcess.VcsProcess)({}),
        Layer.succeed(
          TanStackSourceApi.TanStackSourceApi,
          TanStackSourceApi.TanStackSourceApi.of({
            request: (path) => {
              if (path === "/repos/Acme/Web") {
                return Effect.succeed(
                  JSON.stringify({
                    owner: "Acme",
                    name: "Web",
                    defaultBranch: "main",
                    cloneUrl: sourceRemote,
                  }),
                );
              }
              return Effect.die(`Unexpected Source route ${path}`);
            },
          }),
        ),
      ),
    ),
  ),
);

it.effect("falls back to clone_url when Forgejo omits ssh_url for repository clone lookup", () =>
  Effect.gen(function* () {
    const provider = yield* ForgejoSourceControlProvider.make;
    const urls = yield* provider.getRepositoryCloneUrls({
      cwd: "/repo",
      repository: "reviewer/project",
    });
    assert.deepEqual(urls, {
      nameWithOwner: "reviewer/project",
      url: "https://forgejo.test/reviewer/project.git",
      sshUrl: "https://forgejo.test/reviewer/project.git",
    });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.mock(VcsProcess.VcsProcess)({}),
        Layer.mock(ForgejoCli.ForgejoCli)({
          resolveRepository: () =>
            Effect.succeed({
              command: "fj",
              login: "work",
              repository: "reviewer/project",
              baseUrl: "https://forgejo.test",
            }),
          api: (input) => {
            assert.equal(input.path, "repos/reviewer/project");
            return Effect.succeed(
              processOutput(
                encodeJson({
                  full_name: "reviewer/project",
                  clone_url: "https://forgejo.test/reviewer/project.git",
                  ssh_url: "",
                  default_branch: "main",
                }),
              ),
            );
          },
        }),
      ),
    ),
  ),
);

it.effect("sends an environment token only to the Source API and disables redirects", () => {
  const seen: Array<{ url: string; auth: string | null; redirect: RequestInit["redirect"] }> = [];
  const fakeFetch = async (...[input, init]: Parameters<typeof globalThis.fetch>) => {
    seen.push({
      url: String(input),
      auth: new Headers(init?.headers).get("authorization"),
      redirect: init?.redirect,
    });
    return new Response("", { status: 302, headers: { location: "https://elsewhere.test/" } });
  };
  return Effect.gen(function* () {
    const api = yield* TanStackSourceApi.make;
    const failure = yield* Effect.flip(api.request("/user"));
    assert.equal(failure.reason, "failed");
    yield* Effect.flip(api.request("/../../off-api"));
    assert.deepEqual(seen, [
      {
        url: "https://source.tanstack.com/api/v1/user",
        auth: "Bearer source-test-token",
        redirect: "error",
      },
    ]);
  }).pipe(
    Effect.provideService(
      FetchHttpClient.Fetch,
      Object.assign(fakeFetch, { preconnect: () => undefined }),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(Layer.mock(SecretResolver)({})),
    Effect.provide(ServerSettings.layerTest()),
    Effect.provideService(HostProcessEnvironment, { SRC_TOKEN: "source-test-token" }),
    Effect.provideService(
      VcsProcess.VcsProcess,
      VcsProcess.VcsProcess.of({
        run: () => Effect.die("Environment credential should avoid the CLI."),
      }),
    ),
  );
});

it.effect("uses the Source CLI when SRC_TOKEN belongs to another host", () => {
  const fakeFetch = async (...[input, init]: Parameters<typeof globalThis.fetch>) => {
    assert.equal(String(input), "https://source.tanstack.com/api/v1/user");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer cli-test-token");
    return Response.json({ username: "reader" });
  };
  return Effect.gen(function* () {
    const api = yield* TanStackSourceApi.make;
    assert.deepEqual(JSON.parse(yield* api.request("/user")), { username: "reader" });
  }).pipe(
    Effect.provideService(
      FetchHttpClient.Fetch,
      Object.assign(fakeFetch, { preconnect: () => undefined }),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(Layer.mock(SecretResolver)({})),
    Effect.provide(ServerSettings.layerTest()),
    Effect.provideService(HostProcessEnvironment, {
      SRC_TOKEN: "other-token",
      SRC_HOST: "other.test",
    }),
    Effect.provideService(
      VcsProcess.VcsProcess,
      VcsProcess.VcsProcess.of({
        run: (input) => {
          assert.equal(input.command, "src");
          assert.deepEqual(input.args, ["auth", "token", "--hostname", "source.tanstack.com"]);
          assert.equal(input.env?.SRC_TOKEN, "");
          return Effect.succeed({
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: "cli-test-token\n",
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          });
        },
      }),
    ),
  );
});

it.effect("discovers the signed-in account and constructs a credential-free HTTPS clone URL", () =>
  Effect.gen(function* () {
    const info = yield* TanStackSourceSourceControlProvider.makeDiscovery;
    const auth = yield* info.probeAuth;
    assert.equal(auth.status, "authenticated");
    assert.deepEqual(auth.account, Option.some("alice"));
    const provider = yield* TanStackSourceSourceControlProvider.make;
    const urls = yield* provider.getRepositoryCloneUrls({ cwd: "/repo", repository: "@Acme/Web" });
    assert.deepEqual(urls, { nameWithOwner: "Acme/Web", url: sourceRemote, sshUrl: sourceRemote });
    const pull = yield* provider.getChangeRequest({
      cwd: "/repo",
      reference: "https://source.tanstack.com/@Acme/Web/pull/42",
    });
    assert.equal(pull.headRefName, "fix/review");
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provide(VcsProcess.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Effect.provideService(
      TanStackSourceApi.TanStackSourceApi,
      TanStackSourceApi.TanStackSourceApi.of({
        request: (input) => {
          const path = typeof input === "string" ? input : input.path;
          if (path === "/user") return Effect.succeed(JSON.stringify({ username: "alice" }));
          if (path === "/repos/Acme/Web")
            return Effect.succeed(
              JSON.stringify({
                owner: "Acme",
                name: "Web",
                defaultBranch: "main",
                cloneUrl: "https://other.test/",
              }),
            );
          if (path === "/repos/acme/web/pulls/42")
            return Effect.succeed(JSON.stringify(sourceDetail));
          return Effect.die(`Unexpected Source route ${path}`);
        },
      }),
    ),
  ),
);

it.effect(
  "lists Source pull requests and reads counts, omitted files, and exact file paths",
  () => {
    const requests: string[] = [];
    return Effect.gen(function* () {
      const provider = yield* TanStackSourcePullRequestProvider.make;
      const page = yield* provider.listChangeRequests({
        ...sourcePull,
        state: "open",
        involvement: "all",
        viewer: "alice",
        limit: 5,
        query: "review",
      });
      assert.deepEqual(
        page.items.map(({ number, baseBranch }) => [number, baseBranch]),
        [[42, "main"]],
      );
      assert.isTrue(requests.some((path) => path.includes("query=review&state=open")));
      const detail = yield* provider.getChangeRequest(sourcePull);
      assert.deepEqual([detail.changedFiles, detail.additions, detail.deletions], [2, 3, 1]);
      assert.deepEqual(detail.viewerPermissions.actions, [
        "draft",
        "close",
        "merge",
        "update-branch",
        "enable-auto-merge",
      ]);
      assert.deepEqual(
        page.items.map(({ additions, deletions }) => [additions, deletions]),
        [[3, 1]],
      );
      if (provider.getDiffFilePaths === undefined)
        throw new Error("TanStack Source did not expose file paths.");
      const diff = yield* provider.getDiff(sourcePull);
      assert.isTrue(diff.truncated);
      assert.deepEqual(
        diff.omittedFileStats?.map(({ path, additions, deletions }) => [
          path,
          additions,
          deletions,
        ]),
        [["binary.png", 0, 0]],
      );
      const files = yield* provider.getDiffFilePaths(sourcePull);
      assert.deepEqual(files.files[0], { oldPath: "old.ts", newPath: "new.ts" });
      const before = requests.length;
      yield* Effect.flip(provider.getChangeRequest({ ...sourcePull, host: "other.test" }));
      assert.equal(requests.length, before);
    }).pipe(
      Effect.provideService(
        TanStackSourceApi.TanStackSourceApi,
        TanStackSourceApi.TanStackSourceApi.of({
          request: (input) => {
            const path = typeof input === "string" ? input : input.path;
            requests.push(path);
            if (path === "/user") return Effect.succeed(JSON.stringify({ username: "bob" }));
            if (path.startsWith("/repos/Acme/Web/pulls?"))
              return Effect.succeed(JSON.stringify({ items: [sourceItem], next: null }));
            if (path === "/repos/Acme/Web/pulls/42")
              return Effect.succeed(JSON.stringify(sourceDetail));
            if (path.endsWith("/files"))
              return Effect.succeed(
                JSON.stringify({ available: true, truncated: false, files: sourceFileRows }),
              );
            if (path.endsWith("/diff"))
              return Effect.succeed(
                JSON.stringify({ available: true, truncated: true, patch: sourcePatch }),
              );
            if (path.includes("/check-runs?")) return Effect.succeed(JSON.stringify([]));
            if (path.includes("/ci/runs?"))
              return Effect.succeed(JSON.stringify({ items: [], next: null }));
            if (path.endsWith("/pulls/42/checks"))
              return Effect.succeed(JSON.stringify({ checks: [], mayMerge: true }));
            if (path.endsWith("/pulls/42/stack"))
              return Effect.succeed(JSON.stringify({ members: [] }));
            return Effect.die(`Unexpected Source route ${path}`);
          },
        }),
      ),
    );
  },
);

it.effect("continues the Source listing across open and closed pages", () => {
  const merged = { ...sourceItem, number: 43, createdAt: 2_000, state: "merged" };
  const closed = { ...sourceItem, number: 41, createdAt: 500, state: "closed" };
  return Effect.gen(function* () {
    const provider = yield* TanStackSourcePullRequestProvider.make;
    const input = {
      ...sourcePull,
      state: "all",
      involvement: "all",
      viewer: "alice",
      limit: 2,
    } as const;
    const first = yield* provider.listChangeRequests(input);
    assert.deepEqual(
      first.items.map(({ number }) => number),
      [43, 42],
    );
    assert.isString(first.resumeAfter);
    const next = yield* provider.listChangeRequests({
      ...input,
      cursor: {
        delivered: 2,
        updatedBefore: "1970-01-01T00:00:01.000Z",
        resumeAfter: first.resumeAfter,
      },
    });
    assert.deepEqual(
      next.items.map(({ number }) => number),
      [41],
    );
    assert.isFalse(next.truncated);
  }).pipe(
    Effect.provideService(
      TanStackSourceApi.TanStackSourceApi,
      TanStackSourceApi.TanStackSourceApi.of({
        request: (input) => {
          const path = typeof input === "string" ? input : input.path;
          if (path.endsWith("/files"))
            return Effect.succeed(
              JSON.stringify({ available: false, files: null, truncated: null }),
            );
          if (path.includes("state=open"))
            return Effect.succeed(JSON.stringify({ items: [sourceItem], next: null }));
          if (path.includes("cursor=next"))
            return Effect.succeed(JSON.stringify({ items: [closed], next: null }));
          if (path.includes("state=closed"))
            return Effect.succeed(JSON.stringify({ items: [merged], next: "next" }));
          const row = [sourceItem, merged, closed].find(({ number }) =>
            path.endsWith(`/${number}`),
          );
          return row
            ? Effect.succeed(JSON.stringify({ ...sourceDetail, ...row }))
            : Effect.die(`Unexpected Source route ${path}`);
        },
      }),
    ),
  );
});

it.effect("sends Source API mutations with JSON bodies and handles 403 vs 401 cleanly", () => {
  const seen: Array<{ method: string; url: string; body: string | null }> = [];
  let status = 200;
  let replyBody: unknown = { ok: true };
  const fakeFetch = async (...[input, init]: Parameters<typeof globalThis.fetch>) => {
    const bodyText =
      init?.body instanceof Uint8Array
        ? new TextDecoder().decode(init.body)
        : typeof init?.body === "string"
          ? init.body
          : null;
    seen.push({ method: init?.method ?? "GET", url: String(input), body: bodyText });
    return new Response(JSON.stringify(replyBody), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return Effect.gen(function* () {
    const api = yield* TanStackSourceApi.make;
    yield* api.request({ method: "POST", path: "/repos/Acme/Web/pulls", body: { title: "PR" } });
    status = 403;
    replyBody = { error: "Write access required." };
    const forbidden = yield* Effect.flip(
      api.request({ method: "PUT", path: "/repos/Acme/Web/pulls/42/merge", body: { sha: "abc" } }),
    );
    assert.equal(forbidden.reason, "failed");
    assert.equal(forbidden.detail, "Write access required.");
    status = 401;
    const unauth = yield* Effect.flip(api.request("/user"));
    assert.equal(unauth.reason, "unauthenticated");
    assert.deepEqual(seen, [
      {
        method: "POST",
        url: "https://source.tanstack.com/api/v1/repos/Acme/Web/pulls",
        body: JSON.stringify({ title: "PR" }),
      },
      {
        method: "PUT",
        url: "https://source.tanstack.com/api/v1/repos/Acme/Web/pulls/42/merge",
        body: JSON.stringify({ sha: "abc" }),
      },
      {
        method: "GET",
        url: "https://source.tanstack.com/api/v1/user",
        body: null,
      },
    ]);
  }).pipe(
    Effect.provideService(
      FetchHttpClient.Fetch,
      Object.assign(fakeFetch, { preconnect: () => undefined }),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(Layer.mock(SecretResolver)({})),
    Effect.provide(ServerSettings.layerTest()),
    Effect.provideService(HostProcessEnvironment, { SRC_TOKEN: "source-test-token" }),
    Effect.provideService(
      VcsProcess.VcsProcess,
      VcsProcess.VcsProcess.of({
        run: () => Effect.die("Environment credential should avoid the CLI."),
      }),
    ),
  );
});

it.effect("creates repositories and pull requests on the fixed TanStack Source HTTPS host", () => {
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-source-create-" });
    const bodyFile = path.join(root, "pr-body.md");
    yield* fs.writeFileString(bodyFile, "Describe the change\n");

    const provider = yield* TanStackSourceSourceControlProvider.make;
    const urls = yield* provider.createRepository({
      cwd: root,
      repository: "@Acme/NewRepo",
      visibility: "private",
    });
    assert.deepEqual(urls, {
      nameWithOwner: "Acme/NewRepo",
      url: "https://source.tanstack.com/@Acme/NewRepo.git",
      sshUrl: "https://source.tanstack.com/@Acme/NewRepo.git",
    });

    const crossRepoError = yield* Effect.flip(
      provider.createChangeRequest({
        cwd: root,
        context: {
          provider: {
            kind: "tanstack-source",
            name: "TanStack Source",
            baseUrl: "https://source.tanstack.com",
          },
          remoteName: "origin",
          remoteUrl: sourceRemote,
        },
        baseRefName: "main",
        headSelector: "fork-owner:feature",
        title: "Cross-repo PR",
        bodyFile,
      }),
    );
    assert.include(crossRepoError.detail, "same repository");

    yield* provider.createChangeRequest({
      cwd: root,
      context: {
        provider: {
          kind: "tanstack-source",
          name: "TanStack Source",
          baseUrl: "https://source.tanstack.com",
        },
        remoteName: "origin",
        remoteUrl: sourceRemote,
      },
      baseRefName: "main",
      headSelector: "Acme:fix/review",
      title: "Fix review",
      bodyFile,
    });

    assert.deepEqual(requests, [
      {
        method: "POST",
        path: "/repos",
        body: { name: "NewRepo", owner: "Acme", visibility: "private" },
      },
      {
        method: "POST",
        path: "/repos/Acme/Web/pulls",
        body: {
          title: "Fix review",
          head: "fix/review",
          base: "main",
          body: "Describe the change\n",
        },
      },
    ]);
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.provide(VcsProcess.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Effect.provideService(
      TanStackSourceApi.TanStackSourceApi,
      TanStackSourceApi.TanStackSourceApi.of({
        request: (input) => {
          const req: TanStackSourceApi.TanStackSourceApiRequest =
            typeof input === "string" ? { method: "GET", path: input } : input;
          requests.push({ method: req.method ?? "GET", path: req.path, body: req.body });
          if (req.method === "POST" && req.path === "/repos") {
            return Effect.succeed(
              JSON.stringify({
                owner: "Acme",
                name: "NewRepo",
                defaultBranch: "main",
                cloneUrl: "https://untrusted.example.test/ignored.git",
              }),
            );
          }
          if (req.method === "POST" && req.path === "/repos/Acme/Web/pulls") {
            return Effect.succeed(JSON.stringify({ number: 43 }));
          }
          return Effect.die(`Unexpected Source route ${req.path}`);
        },
      }),
    ),
  );
});

it.effect(
  "checks out TanStack Source same-repo and fork pull requests while guarding local pr-n branches",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const git = yield* VcsProcess.VcsProcess;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-source-checkout-" });
      const remoteRepo = path.join(root, "remote");
      const localRepo = path.join(root, "local");
      yield* fs.makeDirectory(remoteRepo);

      for (const args of [
        ["init", "-b", "main"],
        ["config", "user.name", "Test"],
        ["config", "user.email", "test@example.com"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: remoteRepo, args });
      yield* fs.writeFileString(path.join(remoteRepo, "base.txt"), "base\n");
      for (const args of [
        ["add", "base.txt"],
        ["commit", "-m", "base"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: remoteRepo, args });

      yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: root,
        args: ["clone", remoteRepo, localRepo],
      });
      for (const args of [
        ["config", "user.name", "Test"],
        ["config", "user.email", "test@example.com"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: localRepo, args });

      // Same-repo branch commit on remote
      yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: remoteRepo,
        args: ["checkout", "-b", "fix/review"],
      });
      yield* fs.writeFileString(path.join(remoteRepo, "same.txt"), "same repo\n");
      for (const args of [
        ["add", "same.txt"],
        ["commit", "-m", "same repo"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: remoteRepo, args });

      // Fork PR ref on remote
      yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: remoteRepo,
        args: ["checkout", "main"],
      });
      yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: remoteRepo,
        args: ["checkout", "-b", "fork-work"],
      });
      yield* fs.writeFileString(path.join(remoteRepo, "fork.txt"), "fork pr\n");
      for (const args of [
        ["add", "fork.txt"],
        ["commit", "-m", "fork pr"],
        ["update-ref", "refs/pull/44/head", "HEAD"],
      ])
        yield* git.run({ operation: "test.setup", command: "git", cwd: remoteRepo, args });

      // Both shortened remote names and the local branch name may also be tags.
      for (const name of ["source/fix/review", "origin/fix/review", "fix/review"]) {
        yield* git.run({
          operation: "test.setup",
          command: "git",
          cwd: localRepo,
          args: ["tag", name],
        });
      }

      const provider = yield* TanStackSourceSourceControlProvider.make.pipe(
        Effect.provideService(
          VcsProcess.VcsProcess,
          VcsProcess.VcsProcess.of({
            run: (input) =>
              git.run({
                ...input,
                args: input.args.map((arg) =>
                  arg.toLowerCase() === sourceRemote.toLowerCase() ? remoteRepo : arg,
                ),
              }),
          }),
        ),
      );

      yield* provider.checkoutChangeRequest({
        cwd: localRepo,
        reference: "https://source.tanstack.com/@Acme/Web/pull/42",
      });
      assert.equal(
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd: localRepo,
          args: ["branch", "--show-current"],
        })).stdout.trim(),
        "fix/review",
      );
      assert.equal(yield* fs.readFileString(path.join(localRepo, "same.txt")), "same repo\n");

      yield* provider.checkoutChangeRequest({
        cwd: localRepo,
        reference: "https://source.tanstack.com/@Acme/Web/pull/42",
      });
      assert.equal(
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd: localRepo,
          args: ["rev-parse", "@{upstream}"],
        })).stdout.trim(),
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd: localRepo,
          args: ["rev-parse", "HEAD"],
        })).stdout.trim(),
      );

      // Unrelated local branch named pr-44 blocks non-forced checkout.
      yield* git.run({
        operation: "test.setup",
        command: "git",
        cwd: localRepo,
        args: ["branch", "pr-44", "main"],
      });
      const guardError = yield* Effect.flip(
        provider.checkoutChangeRequest({
          cwd: localRepo,
          reference: "https://source.tanstack.com/@Acme/Web/pull/44",
        }),
      );
      assert.include(guardError.detail, "was not made for pull request #44");

      yield* provider.checkoutChangeRequest({
        cwd: localRepo,
        reference: "https://source.tanstack.com/@Acme/Web/pull/44",
        force: true,
      });
      assert.equal(
        (yield* git.run({
          operation: "test.verify",
          command: "git",
          cwd: localRepo,
          args: ["branch", "--show-current"],
        })).stdout.trim(),
        "pr-44",
      );
      assert.equal(yield* fs.readFileString(path.join(localRepo, "fork.txt")), "fork pr\n");
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeServices.layer),
      Effect.provide(VcsProcess.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      Effect.provideService(
        TanStackSourceApi.TanStackSourceApi,
        TanStackSourceApi.TanStackSourceApi.of({
          request: (input) => {
            const path = typeof input === "string" ? input : input.path;
            if (path.endsWith("/pulls/42")) return Effect.succeed(JSON.stringify(sourceDetail));
            if (path.endsWith("/pulls/44")) {
              return Effect.succeed(
                JSON.stringify({
                  ...sourceDetail,
                  number: 44,
                  head: "contributor:fork-work",
                  headRepo: "contributor/Web",
                }),
              );
            }
            return Effect.die(`Unexpected Source route ${path}`);
          },
        }),
      ),
    ),
);
