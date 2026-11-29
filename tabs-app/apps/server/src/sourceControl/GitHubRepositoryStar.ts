import { SourceControlRepositoryError, type SourceControlStarredInput } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import type { GitHubCli } from "./GitHubCli.ts";

export const githubRepositoryStar = Effect.fn("githubRepositoryStar")(function* (
  github: Pick<GitHubCli["Service"], "execute">,
  cwd: string,
  { host, provider, repository }: SourceControlStarredInput,
  method: "GET" | "PUT",
) {
  const failed = (detail: string) =>
    new SourceControlRepositoryError({
      provider,
      operation: method === "GET" ? "starred" : "star",
      detail,
    });
  const parts = repository.split("/");
  if (
    parts.length !== 2 ||
    parts.some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === "." || part === "..")
  )
    return yield* failed("Enter a GitHub repository in owner/name format.");
  const endpoint = `user/starred/${parts.map(encodeURIComponent).join("/")}`;
  const result = yield* Effect.result(
    github.execute({
      cwd,
      args: ["api", "--hostname", host, "--include", "--method", method, endpoint],
      acceptNotModified: true,
      rateLimitHost: host,
      allowReserve: method !== "GET",
      maxOutputBytes: 8_192,
    }),
  );
  if (result._tag === "Failure") {
    const error = result.failure;
    if (method === "GET" && error._tag === "GitHubCliCommandError" && error.httpStatus === 404) {
      return false;
    }
    return yield* failed(error.message);
  }
  if (/^HTTP\/\S+ 204\b/.test(result.success.stdout)) return true;
  return yield* failed("GitHub did not confirm the repository star.");
});
