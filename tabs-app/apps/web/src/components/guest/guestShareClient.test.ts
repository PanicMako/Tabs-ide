import { describe, expect, it, vi } from "vitest";
import { GuestShareId } from "@tabs/contracts";
import {
  checkGuestShareSession,
  redeemGuestShare,
  submitGuestMessage,
} from "./guestShareClient.ts";

describe("guest share client", () => {
  it("uses browser cookies for the share named by each request", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const shareId = GuestShareId.make("abcdefghijklmnopqrstuv");
    await redeemGuestShare({ credential: "invite", name: "Sam" }, fetcher);
    await checkGuestShareSession(shareId, fetcher);
    await submitGuestMessage({ shareId, text: "Please fix this" }, fetcher);

    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      "/api/guest/redeem",
      expect.objectContaining({ credentials: "include", cache: "no-store" }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      `/api/guest/session?share=${shareId}`,
      expect.objectContaining({ credentials: "include", cache: "no-store" }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      3,
      `/api/guest/messages?share=${shareId}`,
      expect.objectContaining({ credentials: "include", cache: "no-store" }),
    );
  });
});
