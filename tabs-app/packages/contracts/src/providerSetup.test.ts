import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  ProviderAuthInteraction,
  ProviderInstallStartInput,
  ProviderAuthResponse,
  ProviderAuthState,
} from "./providerSetup.ts";

it("accepts an explicit installer and strips any client command or download URL", () => {
  const decode = Schema.decodeUnknownSync(ProviderInstallStartInput);
  const legacy = { instanceId: "codex" };
  expect(decode(legacy)).toEqual(legacy);
  const vendor = { ...legacy, installer: "vendor", accountVersion: "v1" };
  expect(decode({ ...vendor, command: "extra", url: "https://example.invalid" })).toEqual(vendor);
  expect(() => decode({ ...vendor, installer: "custom" })).toThrow();
  expect(() => decode({ ...vendor, accountVersion: "" })).toThrow();
});

const decodeResponse = Schema.decodeUnknownSync(ProviderAuthResponse);
const decodeState = Schema.decodeUnknownSync(ProviderAuthState);

describe("provider browser interactions", () => {
  const decode = Schema.decodeUnknownSync(ProviderAuthInteraction);
  const base = {
    type: "browser",
    id: "login",
    requiresConsent: false,
    url: "https://example.test/authorize",
    acceptsCallback: true,
  };
  it("recognizes codes and full callback addresses while preserving earlier methods", () => {
    expect(decode(base)).toEqual(base);
    for (const callbackKind of ["code", "url"])
      expect(decode({ ...base, callbackKind })).toMatchObject({ callbackKind });
    expect(() => decode({ ...base, callbackKind: "token" })).toThrow();
  });
  it("rejects non-web, embedded credential and oversized launch targets", () => {
    for (const url of [
      "file:///tmp/test",
      "javascript:void(0)",
      "https://user:pass@example.test/",
      "https://",
      "https://example.test/" + "x".repeat(16384),
    ]) {
      expect(() => decode({ ...base, url })).toThrow();
      expect(() => decode({ type: "deviceCode", id: "code", url, userCode: "abcd" })).toThrow();
    }
  });
});

describe("provider credential responses", () => {
  it("accepts the advertised field limit and rejects oversized or invalid fields", () => {
    const values = Object.fromEntries(
      Array.from({ length: 16 }, (_, i) => [`field_${i}`, "value"]),
    );
    expect(decodeResponse({ type: "credentials", values })).toEqual({
      type: "credentials",
      values,
    });
    expect(() =>
      decodeResponse({ type: "credentials", values: { ...values, extra: "value" } }),
    ).toThrow();
    expect(() => decodeResponse({ type: "credentials", values: { "": "value" } })).toThrow();
    expect(() =>
      decodeResponse({ type: "credentials", values: { token: "x".repeat(16_385) } }),
    ).toThrow();
  });
});

describe("provider auth state", () => {
  it("drops auth variants from newer servers instead of rejecting the state", () => {
    const method = { id: "browser", name: "Browser", description: null, type: "agent" };
    expect(
      decodeState({
        instanceId: "cursor",
        phase: "waiting",
        flowId: null,
        authorizationUrl: null,
        expiresAt: null,
        message: null,
        methods: [method, { ...method, id: "passkey", type: "passkey" }],
        interaction: { type: "passkey", id: "passkey" },
        credentialOwner: "keychain",
      }),
    ).toEqual({
      instanceId: "cursor",
      phase: "waiting",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [method],
    });
  });
});

describe("provider terminal replies", () => {
  it("preserves Unicode text and only permits byte strings in binary mode", () => {
    const terminal = { type: "terminal", data: "\x1b[M \x80(", binary: true };
    expect(decodeResponse(terminal)).toEqual(terminal);
    expect(decodeResponse({ type: "terminal", data: "東京" })).toEqual({
      type: "terminal",
      data: "東京",
    });
    expect(() => decodeResponse({ ...terminal, data: "東京" })).toThrow();
    expect(() => decodeResponse({ ...terminal, data: "x".repeat(4097) })).toThrow();
    expect(() => decodeResponse({ ...terminal, size: { cols: 501, rows: 20 } })).toThrow();
  });
});
