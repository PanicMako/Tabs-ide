import { describe, expect, it } from "vitest";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import {
  AuthSessionId,
  EnvironmentAuthenticatedPrincipal,
  type AuthEnvironmentScope,
} from "@tabs/contracts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { decideGuestMessageSend, decideGuestShareCommand } from "./GuestShareDecider.ts";
import { guestShareRuntimeLayer } from "./GuestShareRuntime.ts";
import { layer as guestShareSessionStoreLayer } from "./GuestShareSessionStore.ts";
import {
  GuestShareHostBinding,
  GuestShareHttpService,
  layer as guestShareHttpServiceLayer,
} from "./GuestShareHttpService.ts";
import { layer as guestRoutesLayer } from "./http.ts";

describe("guest share HTTP service", () => {
  it("serves the bounded snapshot through the local guest HTTP handler", async () => {
    const service = GuestShareHttpService.of({
      create: () => Effect.die("unused"),
      redeem: () => Effect.die("unused"),
      read: (_shareId, token) =>
        token === "thread:test.session"
          ? Effect.succeed({
              shareId: "abcdefghijklmnopqrstuv",
              title: "Shared thread",
              guestName: "Sam",
              expiresAt: "2026-12-27T00:00:00.000Z",
              messages: [],
              transcript: [{ id: "reply-1", role: "assistant", text: "Visible reply" }],
              model: { driver: null, name: "Test model" },
            })
          : Effect.fail(new Error("inactive")),
      submit: () => Effect.die("unused"),
      resolve: () => Effect.die("unused"),
      close: () => Effect.die("unused"),
    });
    const routes = Layer.mergeAll(guestRoutesLayer, Layer.succeed(GuestShareHttpService, service));
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    try {
      const response = await handler(
        new Request("http://localhost/api/guest/share?share=abcdefghijklmnopqrstuv", {
          headers: { cookie: "tabs_guest_abcdefghijklmnopqrstuv=thread%3Atest.session" },
        }),
        Context.make(EnvironmentAuthenticatedPrincipal, {
          sessionId: AuthSessionId.make("session:guest-route-test"),
          subject: "guest-route-test",
          method: "browser-session-cookie",
          scopes: new Set<AuthEnvironmentScope>(),
        }),
      );
      const body = await response.text();
      expect(response.status, body).toBe(200);
      expect(JSON.parse(body)).toMatchObject({
        title: "Shared thread",
        transcript: [{ id: "reply-1", role: "assistant", text: "Visible reply" }],
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
    } finally {
      await dispose();
    }
  });

  it("creates, redeems, reads, submits, and owner-approves against a fake live connector", async () => {
    let thread: any = {
      id: "thread:guest-http-test",
      title: "Shared thread",
      archivedAt: null,
      deletedAt: null,
      updatedAt: "2026-12-26T00:00:00.000Z",
      modelSelection: { instanceId: "provider:test", model: "model:test" },
      guestShare: null,
    };
    let approvedGuestMessageId: string | undefined;
    let visibleTurnItems = [
      {
        item: {
          id: "owner-row",
          type: "user_message",
          text: "Owner says hi",
          attachments: [{ id: "private-file" }],
          context: {},
        },
      },
      { item: { id: "tool-row", type: "dynamic_tool", text: "internal tool data" } },
      { item: { id: "assistant-row", type: "assistant_message", text: "Assistant reply" } },
    ];
    let hostBinding: any = {
      environmentId: "environment:fake",
      tunnelId: "tunnel:fake",
      hostname: "guest.example.test",
      connected: true,
    };
    let disconnectHostAfterSnapshot = false;
    const orchestrator = {
      dispatch: (command: any) =>
        Effect.sync(() => {
          if (
            command.type === "thread.guest-share.open" ||
            command.type === "thread.guest-share.redeem" ||
            command.type === "thread.guest-message.submit" ||
            command.type === "thread.guest-share.close"
          ) {
            const result = decideGuestShareCommand({
              thread,
              command,
              now: DateTime.makeUnsafe("2026-12-26T00:00:00.000Z"),
            });
            if (result._tag === "Failure") throw new Error(result.failure);
            thread = result.success;
          } else if (command.type === "message.dispatch" && command.guestMessageId) {
            approvedGuestMessageId = command.guestMessageId;
            const result = decideGuestMessageSend({
              thread,
              guestMessageId: command.guestMessageId,
              now: DateTime.makeUnsafe("2026-12-26T00:00:00.000Z"),
            });
            if (result._tag === "Failure") throw new Error(result.failure);
            thread = result.success.thread;
          }
          return {};
        }),
      getThreadRecords: () => Effect.succeed({ thread }),
      getThreadSnapshotWindow: () =>
        Effect.sync(() => {
          if (disconnectHostAfterSnapshot) hostBinding = null;
          return {
            projection: {
              thread,
              visibleTurnItems,
            },
          };
        }),
    } as never;
    const serviceLayer = Layer.provide(
      guestShareHttpServiceLayer,
      Layer.mergeAll(
        Layer.succeed(Orchestrator.OrchestratorV2, orchestrator),
        Layer.succeed(ProviderRegistry.ProviderRegistry, {
          getProviders: Effect.succeed([]),
        } as never),
        Layer.succeed(GuestShareHostBinding, {
          get: Effect.sync(() => ({
            expectedEnvironmentId: "environment:fake",
            expectedTunnelId: "tunnel:fake",
            binding: hostBinding,
          })),
        }),
        Layer.provide(
          guestShareRuntimeLayer,
          Layer.provide(guestShareSessionStoreLayer, SqlitePersistence.layerMemory),
        ),
      ),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const shares = yield* GuestShareHttpService;
        const created = yield* shares.create(thread.id);
        expect(created.url).toMatch(
          /^https:\/\/guest\.example\.test\/guest#[\w-]{22}\.thread:guest-http-test$/u,
        );
        const credential = created.url.split("#")[1]!;
        const redeemed = yield* shares.redeem(credential, "Sam");
        const initial = yield* shares.read(redeemed.shareId, redeemed.token);
        expect(initial).not.toBeNull();
        expect(initial).toMatchObject({
          transcript: [
            { id: "owner-row", role: "owner", text: "Owner says hi" },
            { id: "assistant-row", role: "assistant", text: "Assistant reply" },
          ],
        });
        expect(JSON.stringify(initial)).not.toContain("private-file");
        expect(JSON.stringify(initial)).not.toContain("internal tool data");
        visibleTurnItems = [
          ...visibleTurnItems,
          { item: { id: "new-reply", type: "assistant_message", text: "A new visible reply" } },
        ];
        const reconnected = (yield* shares.read(redeemed.shareId, redeemed.token)) as {
          transcript: Array<{ id: string; role: string; text: string }>;
        };
        expect(reconnected.transcript.at(-1)).toEqual({
          id: "new-reply",
          role: "assistant",
          text: "A new visible reply",
        });
        disconnectHostAfterSnapshot = true;
        expect((yield* Effect.exit(shares.read(redeemed.shareId, redeemed.token)))._tag).toBe(
          "Failure",
        );
        disconnectHostAfterSnapshot = false;
        hostBinding = null;
        expect((yield* Effect.exit(shares.read(redeemed.shareId, redeemed.token)))._tag).toBe(
          "Failure",
        );
        hostBinding = {
          environmentId: "environment:fake",
          tunnelId: "tunnel:fake",
          hostname: "guest.example.test",
          connected: true,
        };
        yield* shares.submit(redeemed.shareId, redeemed.token, "Please check this change");
        const queued = (yield* shares.read(redeemed.shareId, redeemed.token)) as {
          messages: Array<{ id: string; status: string }>;
        };
        expect(queued.messages[0]?.status).toBe("pending");
        yield* shares.resolve(thread.id, queued.messages[0]!.id, true);
        const resolved = (yield* shares.read(redeemed.shareId, redeemed.token)) as {
          messages: Array<{ status: string }>;
        };
        expect(resolved.messages[0]?.status).toBe("sent");
        expect(approvedGuestMessageId).toBe(queued.messages[0]!.id);
        thread = {
          ...thread,
          guestShare: { ...thread.guestShare, expiresAt: "2026-12-25T00:00:00.000Z" },
        };
        expect((yield* Effect.exit(shares.read(redeemed.shareId, redeemed.token)))._tag).toBe(
          "Failure",
        );
        thread = {
          ...thread,
          guestShare: { ...thread.guestShare, expiresAt: "2026-12-27T00:00:00.000Z" },
        };
        yield* shares.close(thread.id);
        expect((yield* Effect.exit(shares.read(redeemed.shareId, redeemed.token)))._tag).toBe(
          "Failure",
        );
      }).pipe(Effect.provide(serviceLayer)),
    );
  });
});
