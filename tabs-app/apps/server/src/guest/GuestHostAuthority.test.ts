import { describe, expect, it } from "vitest";
import { guestShareOriginFromBinding, type ManagedGuestHostBinding } from "./GuestHostAuthority.ts";

const expected = { expectedEnvironmentId: "environment:one", expectedTunnelId: "tunnel-one" };
const authoritative: ManagedGuestHostBinding = {
  environmentId: "environment:one",
  tunnelId: "tunnel-one",
  hostname: "share.example.test",
  connected: true,
};

describe("guest share host authority", () => {
  it("accepts only a connected binding for the requested environment and tunnel", () => {
    expect(guestShareOriginFromBinding({ ...expected, binding: authoritative })).toBe(
      "https://share.example.test",
    );
    expect(guestShareOriginFromBinding({ ...expected, binding: null })).toBeNull();
    expect(
      guestShareOriginFromBinding({ ...expected, binding: { ...authoritative, connected: false } }),
    ).toBeNull();
    expect(
      guestShareOriginFromBinding({
        ...expected,
        binding: { ...authoritative, environmentId: "environment:other" },
      }),
    ).toBeNull();
    expect(
      guestShareOriginFromBinding({
        ...expected,
        binding: { ...authoritative, tunnelId: "tunnel-other" },
      }),
    ).toBeNull();
  });

  it("rejects malformed and authority-like host values", () => {
    for (const hostname of [
      "localhost",
      "127.0.0.1",
      "evil.test:443",
      "user@host.test",
      "bad_name.test",
      "-bad.test",
    ]) {
      expect(
        guestShareOriginFromBinding({ ...expected, binding: { ...authoritative, hostname } }),
      ).toBeNull();
    }
  });
});
