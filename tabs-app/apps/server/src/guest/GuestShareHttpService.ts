import { randomBytes, randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  CommandId,
  GuestMessageId,
  MessageId,
  GuestShareId,
  ThreadId,
  type ThreadGuestShare,
} from "@tabs/contracts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "../orchestration-v2/threadHistoryPaging.ts";
import { GuestShareRuntime } from "./GuestShareRuntime.ts";
import { guestShareView, guestThreadModel } from "./guestView.ts";
import { guestShareOriginFromBinding, type ManagedGuestHostBinding } from "./GuestHostAuthority.ts";

export interface GuestShareHttpServiceShape {
  readonly create: (
    threadId: string,
  ) => Effect.Effect<{ url: string; share: ThreadGuestShare }, unknown>;
  readonly redeem: (
    credential: string,
    name: string,
  ) => Effect.Effect<{ shareId: string; token: string }, unknown>;
  readonly read: (shareId: string, token: string) => Effect.Effect<unknown, unknown>;
  readonly submit: (shareId: string, token: string, text: string) => Effect.Effect<void, unknown>;
  readonly resolve: (
    threadId: string,
    messageId: string,
    accept: boolean,
  ) => Effect.Effect<void, unknown>;
  readonly close: (threadId: string) => Effect.Effect<void, unknown>;
}

export class GuestShareHttpService extends Context.Service<
  GuestShareHttpService,
  GuestShareHttpServiceShape
>()("tabs/guest/GuestShareHttpService") {}

/** A host authority adapter; production currently has no hostname proof and therefore returns null. */
export class GuestShareHostBinding extends Context.Service<
  GuestShareHostBinding,
  {
    readonly get: Effect.Effect<{
      readonly expectedEnvironmentId: string;
      readonly expectedTunnelId: string;
      readonly binding: ManagedGuestHostBinding | null;
    }>;
  }
>()("tabs/guest/GuestShareHostBinding") {}

export const layer = Layer.effect(
  GuestShareHttpService,
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const runtime = yield* GuestShareRuntime;
    const hostBinding = yield* GuestShareHostBinding;
    const dispatch = (command: Parameters<typeof orchestrator.dispatch>[0]) =>
      orchestrator.dispatch(command).pipe(Effect.asVoid);
    const getShare = (threadIdValue: string, shareId: string) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(threadIdValue);
        const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
        const share = thread.guestShare;
        if (
          !share ||
          share.id !== shareId ||
          thread.archivedAt !== null ||
          thread.deletedAt !== null ||
          Date.parse(share.expiresAt) <= Date.now()
        )
          return yield* Effect.fail(new Error("Guest link is inactive."));
        return { thread, share };
      });
    const makeCommandId = (label: string) =>
      CommandId.make(`server:guest-share:${label}:${randomUUID()}`);
    const requireCurrentHost = (host: string) =>
      hostBinding.get.pipe(
        Effect.flatMap((input) => {
          const origin = guestShareOriginFromBinding(input);
          return origin !== null && new URL(origin).host === host
            ? Effect.void
            : Effect.fail(new Error("Guest host is unavailable."));
        }),
      );

    return GuestShareHttpService.of({
      create: (threadIdValue) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(threadIdValue);
          const created = yield* hostBinding.get.pipe(
            Effect.flatMap((input) => runtime.create(input)),
          );
          const origin = created.origin;
          const host = new URL(origin).host;
          const shareId = GuestShareId.make(created.shareId);
          const expiresAt = created.expiresAt;
          yield* dispatch({
            type: "thread.guest-share.open",
            commandId: makeCommandId("open"),
            threadId,
            shareId,
            host,
            expiresAt,
          });
          const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
          if (!thread.guestShare || thread.guestShare.id !== shareId)
            return yield* Effect.fail(new Error("Guest link could not be created."));
          return { url: `${origin}/guest#${shareId}.${threadId}`, share: thread.guestShare };
        }),
      redeem: (credential, name) =>
        Effect.gen(function* () {
          const [shareId, threadId, extra] = credential.split(".");
          if (!shareId || !threadId || extra !== undefined)
            return yield* Effect.fail(new Error("Guest link is invalid."));
          const { thread, share } = yield* getShare(threadId, shareId);
          yield* requireCurrentHost(share.host);
          if (share.guestName !== null)
            return yield* Effect.fail(new Error("Guest link was already used."));
          yield* dispatch({
            type: "thread.guest-share.redeem",
            commandId: makeCommandId("redeem"),
            threadId: thread.id,
            shareId: share.id,
            guestName: name,
          });
          const token = `${thread.id}.${randomBytes(32).toString("base64url")}`;
          if (!(yield* runtime.bindBrowser(share.id, token)))
            return yield* Effect.fail(new Error("Guest session is unavailable."));
          return { shareId: share.id, token };
        }),
      read: (shareId, token) =>
        Effect.gen(function* () {
          if (!(yield* runtime.check(shareId, token)))
            return yield* Effect.fail(new Error("Guest session is invalid."));
          const [threadId] = token.split(".");
          if (!threadId || token.split(".").length !== 2)
            return yield* Effect.fail(new Error("Guest session is invalid."));
          const { thread, share } = yield* getShare(threadId, shareId);
          yield* requireCurrentHost(share.host);
          if (share.guestName === null)
            return yield* Effect.fail(new Error("Guest link is inactive."));
          const snapshot = yield* orchestrator.getThreadSnapshotWindow(thread.id, {
            rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
            userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
          });
          if (
            snapshot.projection.thread.guestShare?.id !== share.id ||
            snapshot.projection.thread.archivedAt !== null ||
            snapshot.projection.thread.deletedAt !== null
          )
            return yield* Effect.fail(new Error("Guest link is inactive."));
          // A bounded snapshot is authoritative only while the same share is still active. The
          // final check closes the race with revocation, expiry, or a host binding change while
          // the projection was being read.
          const current = yield* getShare(thread.id, share.id);
          yield* requireCurrentHost(current.share.host);
          if (current.share.guestName === null || !(yield* runtime.check(shareId, token)))
            return yield* Effect.fail(new Error("Guest session is invalid."));
          const snapshotThread = snapshot.projection.thread;
          const modelSelection = snapshotThread.modelSelection;
          const model = guestThreadModel(modelSelection, yield* providers.getProviders);
          return guestShareView(snapshotThread, model, snapshot.projection.visibleTurnItems);
        }),
      submit: (shareId, token, text) =>
        Effect.gen(function* () {
          if (!(yield* runtime.check(shareId, token)))
            return yield* Effect.fail(new Error("Guest session is invalid."));
          const [threadId] = token.split(".");
          if (!threadId || token.split(".").length !== 2)
            return yield* Effect.fail(new Error("Guest session is invalid."));
          const { thread, share } = yield* getShare(threadId, shareId);
          yield* requireCurrentHost(share.host);
          if (share.guestName === null || !text.trim())
            return yield* Effect.fail(new Error("Guest message is not valid."));
          yield* dispatch({
            type: "thread.guest-message.submit",
            commandId: makeCommandId("submit"),
            threadId: thread.id,
            shareId: share.id,
            guestMessageId: GuestMessageId.make(randomUUID()),
            text: text.trim(),
          });
        }),
      resolve: (threadIdValue, messageId, accept) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(threadIdValue);
          if (!accept) {
            yield* dispatch({
              type: "thread.guest-message.dismiss",
              commandId: makeCommandId("dismiss"),
              threadId,
              guestMessageId: GuestMessageId.make(messageId),
            });
            return;
          }
          const result = yield* orchestrator.getThreadRecords(threadId, []);
          const message = result.thread.guestShare?.messages.find((item) => item.id === messageId);
          if (!message || message.status !== "pending")
            return yield* Effect.fail(new Error("Guest message is not pending."));
          // Owner approval uses the normal message intake pipeline; orchestration records guest attribution.
          const messageIdValue = MessageId.make(randomUUID());
          yield* dispatch({
            type: "message.dispatch",
            commandId: makeCommandId("approve"),
            threadId,
            messageId: messageIdValue,
            text: "",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            guestMessageId: GuestMessageId.make(messageId),
          });
        }),
      close: (threadIdValue) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(threadIdValue);
          const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
          const shareId = thread.guestShare?.id;
          yield* dispatch({
            type: "thread.guest-share.close",
            commandId: makeCommandId("close"),
            threadId,
          });
          if (shareId) yield* runtime.revoke(shareId);
        }),
    });
  }),
);
