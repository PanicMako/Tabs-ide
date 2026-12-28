import { describe, expect, it } from "vitest";
import * as Schema from "effect/Schema";

import {
  GuestRedeemRequest,
  GuestShareId,
  GuestSubmitRequest,
  GUEST_MESSAGE_MAX_LENGTH,
} from "./guestShare.ts";

describe("guest sharing contracts", () => {
  it("bounds invite names and guest message text", () => {
    expect(Schema.is(GuestRedeemRequest)({ credential: "invite", name: "Sam" })).toBe(true);
    expect(Schema.is(GuestRedeemRequest)({ credential: "invite", name: "x".repeat(41) })).toBe(
      false,
    );
    expect(
      Schema.is(GuestSubmitRequest)({
        shareId: "abcdefghijklmnopqrstuv",
        text: "x".repeat(GUEST_MESSAGE_MAX_LENGTH),
      }),
    ).toBe(true);
    expect(
      Schema.is(GuestSubmitRequest)({
        shareId: "abcdefghijklmnopqrstuv",
        text: "x".repeat(GUEST_MESSAGE_MAX_LENGTH + 1),
      }),
    ).toBe(false);
    expect(Schema.is(GuestShareId)("not-an-id")).toBe(false);
  });
});
