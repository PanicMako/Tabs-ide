import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, SecretProviderId } from "@tabs/contracts";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { Effect, FileSystem, Layer, Ref } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { afterEach, expect, vi } from "vitest";

import { ServerConfig } from "../../config.ts";
import { runProcess } from "../../processRunner.ts";
import { SecretResolver } from "../../secrets/SecretResolverCore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as GitHubCredentials from "../../sourceControl/GitHubCredentials.ts";
import { VcsProcess } from "../../vcs/VcsProcess.ts";
import { clearGitHubDirectCaches } from "../Services/GitHubDirect.ts";
import { clearPushAccessCache } from "../Services/PushAccessCache.ts";
import { makeGitCore } from "./GitCore.ts";

vi.mock("../../processRunner.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../processRunner.ts")>()),
  runProcess: vi.fn(),
}));

const ok = (stdout: string) => ({ code: 0, stdout, stderr: "", signal: null, timedOut: false });
const mockRunProcess = vi.mocked(runProcess);
const host = "github.com";
const remoteUrl = `https://${host}/owner/repository.git`;
const secretToken = encodeStoredReference({
  provider: SecretProviderId.make("secret-provider"),
  reference: "op://vault/github/token",
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  mockRunProcess.mockReset();
  clearGitHubDirectCaches();
  clearPushAccessCache();
});

const setup = (options?: { readonly secret?: string }) =>
  Effect.gen(function* () {
    const defaultSettings = DEFAULT_SERVER_SETTINGS.sourceControlHosts.github;
    const settings = yield* Ref.make(defaultSettings);
    const credentialCalls = vi.fn();
    mockRunProcess.mockImplementation(async (command, args) => {
      if (command === "git") return ok(args[0] === "remote" ? remoteUrl : "");
      if (args[0] === "auth") return ok("");
      if (args[0] === "run") return ok(JSON.stringify([{ name: "cli-run" }]));
      if (args[0] === "repo") return ok(JSON.stringify({ viewerPermission: "READ" }));
      throw new Error("Unexpected process invocation");
    });
    vi.stubEnv("GH_REPO", undefined);
    vi.stubEnv("GH_HOST", undefined);
    vi.stubEnv("GH_TOKEN", undefined);
    vi.stubEnv("GITHUB_TOKEN", undefined);

    const serverSettings = yield* ServerSettingsService;
    const credentials = yield* GitHubCredentials.make.pipe(
      Effect.provideService(VcsProcess, {
        run: (input) =>
          Effect.sync(() => {
            credentialCalls(input.args);
            return {
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout: "mock-account-token",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }),
      }),
      Effect.provideService(ServerSettingsService, {
        ...serverSettings,
        getSettings: Ref.get(settings).pipe(
          Effect.map((github) => ({
            ...DEFAULT_SERVER_SETTINGS,
            sourceControlHosts: { ...DEFAULT_SERVER_SETTINGS.sourceControlHosts, github },
          })),
        ),
      }),
      Effect.provideService(SecretResolver, {
        read: (references) => Effect.succeed(references.map(() => options?.secret)),
        invalidate: () => Effect.void,
        label: () => Effect.succeed("Test secrets"),
      }),
    );
    const cwd = yield* FileSystem.FileSystem.use((fs) =>
      fs.makeTempDirectoryScoped({ prefix: "tabs-github-host-auth-" }),
    );
    const core = yield* makeGitCore().pipe(
      Effect.provideService(GitHubCredentials.GitHubCredentials, credentials),
    );
    yield* core.initRepo({ cwd });
    for (const args of [
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "--allow-empty",
        "-m",
        "initial",
      ],
      ["remote", "add", "origin", remoteUrl],
    ]) {
      yield* core.execute({ operation: "test.setup", cwd, args });
    }
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(`${cwd}/.github/workflows`, { recursive: true });
    yield* fs.writeFileString(`${cwd}/.github/workflows/test.yml`, "name: test");
    yield* core.execute({
      operation: "test.setup",
      cwd,
      args: ["add", ".github/workflows/test.yml"],
    });

    return {
      cwd,
      core,
      settings,
      credentialCalls,
      listRuns: core.listWorkflowRuns({ cwd, branch: "main" }),
    };
  });

const layer = ServerConfig.layerTest(process.cwd(), {
  prefix: "tabs-github-host-auth-config-",
}).pipe(
  Layer.provideMerge(ServerSettingsService.layerTest()),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layer)("GitCore GitHub host authorization", (it) => {
  it.effect(
    "uses the saved credential and stops reads after disabling the host or losing the secret",
    () =>
      Effect.gen(function* () {
        const { cwd, core, settings, listRuns } = yield* setup();
        const fetch = vi.fn(async (_url: string, input?: RequestInit) => {
          const headers = new Headers(input?.headers);
          const saved = headers.get("authorization") === "bearer mock-saved-token";
          return input?.method === "POST"
            ? Response.json({
                data: { repository: { viewerPermission: saved ? "WRITE" : "READ" } },
              })
            : Response.json({
                workflow_runs: [{ name: saved ? "saved-account" : "ambient-account" }],
              });
        });
        vi.stubGlobal("fetch", fetch);
        vi.stubEnv("GH_TOKEN", "mock-ambient-token");
        yield* Ref.set(settings, { hosts: {}, tokens: { [host]: "mock-saved-token" } });

        expect((yield* listRuns).runs[0]?.name).toBe("saved-account");
        expect((yield* core.listBranches({ cwd })).pushAccess).toBe("write");
        expect((yield* core.listBranches({ cwd })).pushAccess).toBe("write");
        expect(fetch).toHaveBeenCalledTimes(2);

        yield* Ref.set(settings, { hosts: { [host]: { enabled: false } }, tokens: {} });
        expect((yield* Effect.flip(listRuns)).detail).toContain("disabled");
        expect((yield* core.listBranches({ cwd })).pushAccess).toBe("unknown");

        yield* Ref.set(settings, { hosts: {}, tokens: { [host]: secretToken } });
        expect((yield* Effect.flip(listRuns)).detail).toContain("Test secrets");
        expect((yield* core.listBranches({ cwd })).pushAccess).toBe("unknown");
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(mockRunProcess.mock.calls.filter(([command]) => command === "gh")).toHaveLength(0);

        yield* Ref.set(settings, { hosts: {}, tokens: { [host]: "mock-rotated-token" } });
        expect((yield* core.listBranches({ cwd })).pushAccess).toBe("read_only");
        expect(fetch).toHaveBeenCalledTimes(3);
      }),
  );

  it.effect(
    "uses a pin and a resolved secret, with the installed CLI fallback for unset hosts",
    () =>
      Effect.gen(function* () {
        const { cwd, core, settings, credentialCalls, listRuns } = yield* setup({
          secret: "mock-secret-token",
        });
        const matches = vi.fn();
        vi.stubGlobal(
          "fetch",
          vi.fn(async (_url: string, input?: RequestInit) => {
            const header = new Headers(input?.headers).get("authorization");
            matches(header === "bearer mock-account-token", header === "bearer mock-secret-token");
            return new Response(null, { status: 503 });
          }),
        );
        yield* Ref.set(settings, {
          hosts: { [host]: { enabled: true, account: "alice" } },
          tokens: {},
        });
        expect((yield* Effect.flip(listRuns)).detail).toContain("configured GitHub credential");
        expect(credentialCalls).toHaveBeenCalledWith([
          "auth",
          "token",
          "--hostname",
          host,
          "--user",
          "alice",
        ]);
        expect(matches).toHaveBeenNthCalledWith(1, true, false);

        yield* Ref.set(settings, { hosts: {}, tokens: { [host]: secretToken } });
        expect((yield* Effect.flip(listRuns)).detail).toContain("configured GitHub credential");
        expect(matches).toHaveBeenNthCalledWith(2, false, true);
        expect(mockRunProcess.mock.calls.filter(([command]) => command === "gh")).toHaveLength(0);

        yield* Ref.set(settings, DEFAULT_SERVER_SETTINGS.sourceControlHosts.github);
        expect((yield* listRuns).runs[0]?.name).toBe("cli-run");
        expect((yield* core.listBranches({ cwd })).pushAccess).toBe("read_only");
      }),
  );

  it.effect("rechecks policy before retrying a failed direct request through gh", () =>
    Effect.gen(function* () {
      const { settings, listRuns } = yield* setup();
      vi.stubEnv("GH_TOKEN", "mock-ambient-token");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          await Effect.runPromise(
            Ref.set(settings, {
              hosts: { [host]: { enabled: false } },
              tokens: {},
            }),
          );
          return new Response(null, { status: 503 });
        }),
      );
      expect((yield* Effect.flip(listRuns)).detail).toContain("configured GitHub credential");
      expect(mockRunProcess.mock.calls.filter(([command]) => command === "gh")).toHaveLength(0);
    }),
  );
});
