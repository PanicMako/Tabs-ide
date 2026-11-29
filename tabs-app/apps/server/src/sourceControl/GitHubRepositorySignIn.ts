import {
  SourceControlRepositoryError,
  type AuthSessionId,
  type SourceControlAppAccess,
  type SourceControlSignInPrompt,
  type SourceControlStarredInput,
} from "@tabs/contracts";
import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../config.ts";
import { ProcessRunner } from "../processRunner.ts";
import type { GitHubCli } from "./GitHubCli.ts";

const timeoutMs = 10 * 60_000;
const signInError = (detail: string) =>
  new SourceControlRepositoryError({ provider: "github", operation: "signIn", detail });

export function readGitHubDeviceCode(output: string): string | null {
  return /\bone-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(output)?.[1] ?? null;
}

export const repositoryAccess = Effect.fn("GitHubRepositorySignIn.repositoryAccess")(function* (
  github: Pick<GitHubCli["Service"], "execute">,
  cwd: string,
  input: SourceControlStarredInput,
): Effect.fn.Return<SourceControlAppAccess, SourceControlRepositoryError> {
  const authenticated = yield* Effect.result(
    github.execute({
      cwd,
      args: ["auth", "status", "--hostname", input.host],
      maxOutputBytes: 8192,
    }),
  );
  if (authenticated._tag === "Failure") return { status: "signed-out" };
  const parts = input.repository.split("/");
  if (
    parts.length !== 2 ||
    parts.some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === "." || part === "..")
  )
    return yield* signInError("Enter a GitHub repository in owner/name format.");
  const result = yield* Effect.result(
    github.execute({
      cwd,
      args: [
        "api",
        "--hostname",
        input.host,
        "--include",
        `repos/${parts.map(encodeURIComponent).join("/")}`,
      ],
      acceptNotModified: true,
      rateLimitHost: input.host,
      allowReserve: false,
      maxOutputBytes: 16_384,
    }),
  );
  if (result._tag === "Success") return { status: "available" };
  const error = result.failure;
  if (
    error._tag === "GitHubCliCommandError" &&
    (error.httpStatus === 403 || error.httpStatus === 404)
  ) {
    return { status: "needs-access" };
  }
  return yield* signInError(error.message);
});

interface SignInFlow {
  readonly owner: AuthSessionId;
  readonly id: string;
  readonly prompt: Deferred.Deferred<SourceControlSignInPrompt, SourceControlRepositoryError>;
  readonly done: Deferred.Deferred<void, SourceControlRepositoryError>;
  fiber?: Fiber.Fiber<void>;
}

export class GitHubRepositorySignIn extends Context.Service<
  GitHubRepositorySignIn,
  {
    readonly start: (
      owner: AuthSessionId,
    ) => Effect.Effect<SourceControlSignInPrompt, SourceControlRepositoryError>;
    readonly wait: (
      owner: AuthSessionId,
      id: string,
    ) => Effect.Effect<void, SourceControlRepositoryError>;
    readonly cancel: (
      owner: AuthSessionId,
      id: string,
    ) => Effect.Effect<void, SourceControlRepositoryError>;
  }
>()("tabs/sourceControl/GitHubRepositorySignIn") {}

const make = Effect.gen(function* () {
  const { cwd } = yield* ServerConfig;
  const runner = yield* ProcessRunner;
  const scope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);

  let current: SignInFlow | null = null;

  const find = (owner: AuthSessionId, id: string) =>
    Effect.suspend(() =>
      current?.owner === owner && current.id === id
        ? Effect.succeed(current)
        : Effect.fail(signInError("This GitHub sign-in is no longer active.")),
    );

  const start: GitHubRepositorySignIn["Service"]["start"] = (owner) =>
    lock
      .withPermit(
        Effect.gen(function* () {
          if (current && !(yield* Deferred.isDone(current.done))) {
            if (current.owner === owner) return current.prompt;
            return yield* signInError("GitHub sign-in is already in progress on this environment.");
          }
          const flow: SignInFlow = {
            owner,
            id: randomUUID(),
            done: yield* Deferred.make<void, SourceControlRepositoryError>(),
            prompt: yield* Deferred.make<SourceControlSignInPrompt, SourceControlRepositoryError>(),
          };
          current = flow;
          const expiresAt = (yield* Clock.currentTimeMillis) + timeoutMs;
          let captured = "";
          let published = false;
          const recordChunk = (chunk: Uint8Array) => {
            if (published) return;
            // GitHub CLI uses ASCII for the public device code and its label.
            captured = (captured + Buffer.from(chunk).toString("utf8")).slice(-2048);
            const userCode = readGitHubDeviceCode(captured);
            if (userCode === null) return;
            published = true;
            captured = "";
            Effect.runFork(
              Deferred.succeed(flow.prompt, {
                flowId: flow.id,
                userCode,
                verificationUri: "https://github.com/login/device",
                expiresAt,
              }),
            );
          };
          flow.fiber = yield* runner
            .run({
              command: "gh",
              args: [
                "auth",
                "login",
                "--hostname",
                "github.com",
                "--web",
                "--git-protocol",
                "https",
                "--skip-ssh-key",
              ],
              cwd,
              // Prevent the server from opening the browser. Only the originating client shows the code.
              env: {
                GH_BROWSER:
                  process.platform === "win32" ? "cmd.exe /d /q /c exit 0" : "/usr/bin/true",
                GH_PROMPT_DISABLED: "1",
                GH_DEBUG: "",
                NO_COLOR: "1",
              },
              onStdoutChunk: recordChunk,
              onStderrChunk: recordChunk,
              maxOutputBytes: 16_384,
              timeout: timeoutMs,
            })
            .pipe(
              Effect.mapError(() =>
                signInError(
                  "GitHub sign-in could not finish. Ensure GitHub CLI is installed and try again.",
                ),
              ),
              Effect.flatMap(({ code }) =>
                code === 0
                  ? Effect.void
                  : Effect.fail(
                      signInError(
                        "GitHub CLI sign-in failed. Try again or sign in from the terminal.",
                      ),
                    ),
              ),
              Effect.onExit((exit) => {
                const failure = signInError(
                  Exit.isSuccess(exit)
                    ? "GitHub CLI did not present a device code. Use terminal sign-in if you need to switch accounts."
                    : "GitHub sign-in ended before displaying a device code.",
                );
                return Deferred.fail(flow.prompt, failure);
              }),
              Deferred.into(flow.done),
              Effect.asVoid,
              Effect.forkIn(scope),
            );
          return flow.prompt;
        }),
      )
      .pipe(Effect.flatMap(Deferred.await));

  return GitHubRepositorySignIn.of({
    start,
    wait: (owner, id) => find(owner, id).pipe(Effect.flatMap(({ done }) => Deferred.await(done))),
    cancel: (owner, id) =>
      lock.withPermit(
        find(owner, id).pipe(
          Effect.flatMap((flow) =>
            Effect.gen(function* () {
              if (flow.fiber && !(yield* Deferred.isDone(flow.done))) {
                yield* Deferred.fail(flow.done, signInError("GitHub sign-in was cancelled."));
                yield* Fiber.interrupt(flow.fiber);
              }
            }),
          ),
        ),
      ),
  });
});

export const layer = Layer.effect(GitHubRepositorySignIn, make);
