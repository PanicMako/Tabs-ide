import {
  AuthPeerOperateScope,
  AuthPeerReadScope,
  AuthSessionId,
  EnvironmentAuthenticatedPrincipal,
  type EnvironmentSessionPrincipalShape,
  PeerRemoteChildCreateResult,
  PEER_REMOTE_CHILD_STATUS_PATH,
  PEER_REMOTE_CHILD_ANSWER_PATH,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@tabs/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Etag from "effect/unstable/http/Etag";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import { HttpRouter } from "effect/unstable/http";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";

import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import { PEER_LINK_SUBJECT } from "../PeerLinks.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as PeerRemoteChildHttp from "./PeerRemoteChildHttp.ts";
import { RemoteChildTaskService } from "./RemoteChildTask.ts";

describe("PeerRemoteChildHttp", () => {
  it.live(
    "runs as a standalone handler, enforces peer operate auth, and calls the child service",
    () =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const operate = {
          sessionId: AuthSessionId.make("session:operate"),
          subject: PEER_LINK_SUBJECT,
          method: "bearer-access-token",
          scopes: new Set([AuthPeerOperateScope]),
          expiresAt: now,
        } as unknown as EnvironmentSessionPrincipalShape;
        const readOnly = {
          ...operate,
          sessionId: AuthSessionId.make("session:read"),
          scopes: new Set([AuthPeerReadScope]),
        } as unknown as EnvironmentSessionPrincipalShape;
        const calls: Array<unknown> = [];
        const statusCalls: Array<unknown> = [];
        const answerCalls: Array<unknown> = [];
        const service = {
          create: (sessionId: string, input: unknown) => {
            calls.push({ sessionId, input });
            return Effect.succeed({
              threadId: ThreadId.make("thread:peer-child"),
              createCommandId: "command:create" as never,
              dispatchCommandId: "command:dispatch" as never,
            } satisfies typeof PeerRemoteChildCreateResult.Type);
          },
          status: (sessionId: string, input: unknown) => {
            statusCalls.push({ sessionId, input });
            return Effect.succeed({ status: "waiting", pendingRequestIds: ["request:remote"] });
          },
          answer: (sessionId: string, input: unknown) => {
            answerCalls.push({ sessionId, input });
            return Effect.succeed({ replayed: false });
          },
        } as unknown as RemoteChildTaskService["Service"];
        const environmentAuth = {
          authenticateHttpRequest: (request: {
            readonly headers: { readonly authorization?: string };
          }) =>
            Effect.succeed(request.headers.authorization === "Bearer read" ? readOnly : operate),
        } as unknown as EnvironmentAuth["Service"];
        const settings = {
          getSettings: Effect.succeed({ linkedEnvironmentsEnabled: true }),
        } as unknown as ServerSettingsService["Service"];
        const appLayer = Layer.mergeAll(
          PeerRemoteChildHttp.layerRoutes,
          Layer.succeed(RemoteChildTaskService, service),
          Layer.succeed(EnvironmentAuth, environmentAuth),
          Layer.succeed(ServerSettingsService, settings),
        ).pipe(
          Layer.provideMerge(
            HttpPlatform.layer.pipe(
              Layer.provideMerge(NodeServices.layer),
              Layer.provideMerge(Etag.layerWeak),
            ),
          ),
        );
        const requestContext = Context.empty() as never;
        const { handler, dispose } = HttpRouter.toWebHandler(appLayer, { disableLogger: true });
        try {
          const originResponse = yield* Effect.promise(() =>
            handler(
              new Request("https://peer.example/api/links/inbound/remote-delegation/child", {
                method: "POST",
                headers: {
                  authorization: "Bearer operate",
                  origin: "https://browser.example",
                  "content-type": "application/json",
                },
                body: "{}",
              }),
              requestContext,
            ),
          );
          expect(originResponse.status).toBe(403);

          const readResponse = yield* Effect.promise(() =>
            handler(
              new Request("https://peer.example/api/links/inbound/remote-delegation/child", {
                method: "POST",
                headers: { authorization: "Bearer read", "content-type": "application/json" },
                body: JSON.stringify({
                  requestId: "req",
                  projectId: ProjectId.make("project:dest"),
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  model: "model-a",
                  title: "Remote child",
                  prompt: "Do the task",
                }),
              }),
              requestContext,
            ),
          );
          expect(readResponse.status).toBe(403);

          const accepted = yield* Effect.promise(() =>
            handler(
              new Request("https://peer.example/api/links/inbound/remote-delegation/child", {
                method: "POST",
                headers: { authorization: "Bearer operate", "content-type": "application/json" },
                body: JSON.stringify({
                  requestId: "req",
                  projectId: ProjectId.make("project:dest"),
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  model: "model-a",
                  title: "Remote child",
                  prompt: "Do the task",
                }),
              }),
              requestContext,
            ),
          );
          expect(accepted.status).toBe(200);
          expect(calls).toHaveLength(1);
          expect(calls[0]).toMatchObject({ sessionId: AuthSessionId.make("session:operate") });

          const statusResponse = yield* Effect.promise(() =>
            handler(
              new Request(`https://peer.example${PEER_REMOTE_CHILD_STATUS_PATH}`, {
                method: "POST",
                headers: { authorization: "Bearer operate", "content-type": "application/json" },
                body: JSON.stringify({
                  requestId: "req",
                  threadId: ThreadId.make("thread:peer-child"),
                }),
              }),
              requestContext,
            ),
          );
          expect(statusResponse.status).toBe(200);
          expect(statusCalls).toEqual([
            {
              sessionId: AuthSessionId.make("session:operate"),
              input: { requestId: "req", threadId: ThreadId.make("thread:peer-child") },
            },
          ]);
          const answerResponse = yield* Effect.promise(() =>
            handler(
              new Request(`https://peer.example${PEER_REMOTE_CHILD_ANSWER_PATH}`, {
                method: "POST",
                headers: { authorization: "Bearer operate", "content-type": "application/json" },
                body: JSON.stringify({
                  parentThreadId: ThreadId.make("thread:parent"),
                  taskId: "req",
                  environmentId: "environment:source",
                  threadId: ThreadId.make("thread:peer-child"),
                  requestId: "req",
                  runtimeRequestId: "request:remote",
                  answers: { answer: "details" },
                }),
              }),
              requestContext,
            ),
          );
          expect(answerResponse.status).toBe(200);
          expect(answerCalls).toEqual([
            {
              sessionId: AuthSessionId.make("session:operate"),
              input: {
                parentThreadId: ThreadId.make("thread:parent"),
                taskId: "req",
                environmentId: "environment:source",
                threadId: ThreadId.make("thread:peer-child"),
                requestId: "req",
                runtimeRequestId: "request:remote",
                answers: { answer: "details" },
              },
            },
          ]);
        } finally {
          yield* Effect.promise(() => dispose());
        }
      }),
  );
});
