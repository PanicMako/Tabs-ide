import { ATTACHMENT_UPLOAD_URL_TTL_MS } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "@effect/vitest";

import { layer, PendingUploadOwners } from "./PendingUploadOwners.ts";

describe("PendingUploadOwners", () => {
  it.effect("records, verifies, forgets, and expires pending upload ownership", () =>
    Effect.gen(function* () {
      const owners = yield* PendingUploadOwners;
      yield* owners.record("att-1", "session-a");
      expect(owners.owns("att-1", "session-a")).toBe(true);
      expect(owners.owns("att-1", "session-b")).toBe(false);

      yield* TestClock.adjust(`${24 * 60 * 60 * 1000 + ATTACHMENT_UPLOAD_URL_TTL_MS + 1} millis`);
      yield* owners.record("att-2", "session-b");
      expect(owners.owns("att-1", "session-a")).toBe(false);
      expect(owners.owns("att-2", "session-b")).toBe(true);

      yield* owners.forget("att-2");
      expect(owners.owns("att-2", "session-b")).toBe(false);
    }).pipe(Effect.provide(layer)),
  );
});
