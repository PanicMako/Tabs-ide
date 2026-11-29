import {
  ProviderMcpSignInError,
  type ProviderMcpSignInCompleteInput,
  type ProviderMcpSignInStartInput,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

import { authorizationPage } from "./McpOAuthUrls.ts";

export const makeMcpSignIn = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const safeError = Schema.is(ProviderMcpSignInError);

  const resolve = Effect.fn("ProviderMcpSignIn.resolve")(function* (
    input: ProviderMcpSignInStartInput,
  ) {
    const stopped = new ProviderMcpSignInError({
      server: input.server,
      detail: "The agent session has ended. Send a message, then sign in again.",
    });
    const projection = yield* threads.getThreadRecords(input.threadId, ["providerThreads"]);
    const providerThread = projection.providerThreads.find(
      (row) =>
        row.id === input.providerThreadId &&
        row.appThreadId === input.threadId &&
        row.contextStartRunId === projection.thread.contextStartRunId,
    );
    if (projection.thread.archivedAt !== null || providerThread?.providerSessionId == null) {
      return yield* stopped;
    }
    const runtime = Option.getOrUndefined(yield* sessions.get(providerThread.providerSessionId));
    if (!runtime || runtime.instanceId !== providerThread.providerInstanceId) return yield* stopped;
    if (!runtime.mcpSignIn) {
      return yield* new ProviderMcpSignInError({
        server: input.server,
        detail: "This agent does not support signing MCP servers in from Tabs.",
      });
    }
    return { providerThread, signIn: runtime.mcpSignIn };
  });

  const sanitize = (server: string, detail: string) => (cause: unknown) =>
    safeError(cause) ? cause : new ProviderMcpSignInError({ server, detail });

  return {
    start: (input: ProviderMcpSignInStartInput) =>
      Effect.gen(function* () {
        const { providerThread, signIn } = yield* resolve(input);
        const { authorizationUrl } = yield* signIn.start({ providerThread, server: input.server });
        if (authorizationUrl !== null) yield* Effect.try(() => authorizationPage(authorizationUrl));
        return {
          authorizationUrl,
          signedInAt: authorizationUrl === null ? DateTime.formatIso(yield* DateTime.now) : null,
        };
      }).pipe(Effect.mapError(sanitize(input.server, "Could not start the MCP sign-in."))),
    complete: (input: ProviderMcpSignInCompleteInput) =>
      Effect.gen(function* () {
        const { providerThread, signIn } = yield* resolve(input);
        yield* signIn.complete({
          providerThread,
          server: input.server,
          callbackUrl: input.callbackUrl,
        });
        return { signedInAt: DateTime.formatIso(yield* DateTime.now) };
      }).pipe(Effect.mapError(sanitize(input.server, "Could not finish the MCP sign-in."))),
  };
});
