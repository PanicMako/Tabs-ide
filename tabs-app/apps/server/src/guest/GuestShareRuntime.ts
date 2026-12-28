import { randomBytes, createHash } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { GUEST_SHARE_TTL_MS, GuestShareId } from "@tabs/contracts";
import { guestShareOriginFromBinding, type ManagedGuestHostBinding } from "./GuestHostAuthority.ts";
import { GuestShareSessionStore } from "./GuestShareSessionStore.ts";

export class GuestShareUnavailable extends Error {
  constructor() {
    super(
      "Guest sharing is unavailable because this server has no authoritative live host binding.",
    );
    this.name = "GuestShareUnavailable";
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");

/** Runtime boundary for host URLs and the one-browser session claim. */
export interface GuestShareRuntimeShape {
  readonly create: (input: {
    readonly expectedEnvironmentId: string;
    readonly expectedTunnelId: string;
    readonly binding: ManagedGuestHostBinding | null;
  }) => Effect.Effect<
    { readonly shareId: string; readonly expiresAt: string; readonly origin: string },
    unknown
  >;
  readonly bindBrowser: (
    shareId: string,
    browserProof: string,
    now?: number,
  ) => Effect.Effect<boolean, unknown>;
  readonly check: (
    shareId: string,
    browserProof: string,
    now?: number,
  ) => Effect.Effect<boolean, unknown>;
  readonly revoke: (shareId: string, now?: number) => Effect.Effect<void, unknown>;
}

export class GuestShareRuntime extends Context.Service<GuestShareRuntime, GuestShareRuntimeShape>()(
  "tabs/guest/GuestShareRuntime",
) {}

export const guestShareRuntimeLayer = Layer.effect(
  GuestShareRuntime,
  Effect.gen(function* () {
    const store = yield* GuestShareSessionStore;
    return {
      create: (input: {
        readonly expectedEnvironmentId: string;
        readonly expectedTunnelId: string;
        readonly binding: ManagedGuestHostBinding | null;
      }) =>
        Effect.gen(function* () {
          const origin = guestShareOriginFromBinding(input);
          if (origin === null) return yield* Effect.fail(new GuestShareUnavailable());
          yield* store.cleanupExpired(Date.now());
          const shareId = GuestShareId.make(randomBytes(16).toString("base64url"));
          const expiresAt = Date.now() + GUEST_SHARE_TTL_MS;
          yield* store.create(shareId, expiresAt);
          return { shareId, expiresAt: new Date(expiresAt).toISOString(), origin };
        }),
      bindBrowser: (shareId: string, browserProof: string, now = Date.now()) =>
        store.bindBrowser(shareId, digest(browserProof), now),
      check: (shareId: string, browserProof: string, now = Date.now()) =>
        Effect.gen(function* () {
          const record = yield* store.get(shareId);
          if (
            record === null ||
            record.revokedAt !== null ||
            record.expiresAt <= now ||
            record.browserBinding !== digest(browserProof)
          ) {
            return false;
          }
          return true;
        }),
      revoke: (shareId: string, now = Date.now()) => store.revoke(shareId, now),
    } satisfies GuestShareRuntimeShape;
  }),
);
