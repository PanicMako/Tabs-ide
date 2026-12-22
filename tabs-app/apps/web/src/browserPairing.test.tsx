// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { prepareBrowserPairing } from "./browserPairing";
import { buildPairingLinkUrl } from "./components/settings/remoteAccess.logic";

const request = vi.fn<typeof fetch>();
const session = {
  authenticated: true,
  sessionMethod: "browser-session-cookie",
  scopes: ["orchestration:read", "orchestration:operate", "review:write"],
  expiresAt: "2125-01-01T00:00:00.000Z",
};
const auth = {
  policy: "remote-reachable",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "tabs_session",
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", request);
  window.history.replaceState(null, "", "/pair");
});

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("redeems the host QR once, scrubs the URL before exchange, and checks the granted cookie", async () => {
  const link = new URL(buildPairingLinkUrl(window.location.origin, "abc+/="));
  link.searchParams.set("token", "old-code");
  link.searchParams.set("tabsWsUrl", "wss://other.example");
  window.history.replaceState(null, "", link.href);
  let exchangeUrl: string | undefined;
  request.mockImplementationOnce(async () => {
    exchangeUrl = window.location.href;
    return Response.json(session);
  });
  request.mockResolvedValueOnce(Response.json({ ...session, auth }));

  await expect(prepareBrowserPairing()).resolves.toBeNull();

  expect(exchangeUrl).toBe(`${link.origin}/pair`);
  expect(window.location.href).toBe(`${link.origin}/`);
  expect(request).toHaveBeenCalledTimes(2);
  const [post, check] = request.mock.calls;
  expect(String(post?.[0])).toBe(`${link.origin}/api/auth/browser-session`);
  expect(post?.[1]).toMatchObject({
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    method: "POST",
    body: JSON.stringify({ credential: "abc+/=" }),
  });
  expect(String(check?.[0])).toBe(`${link.origin}/api/auth/session`);
  expect(check?.[1]).toMatchObject({
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
  });
  expect(check?.[1]?.body).toBeUndefined();
});

it("opens only the shared threads page for a verified limited phone", async () => {
  window.history.replaceState(null, "", "/pair#token=shared-phone");
  const scoped = { ...session, scopes: ["phone:shared-threads"] };
  request
    .mockResolvedValueOnce(Response.json(scoped))
    .mockResolvedValueOnce(Response.json({ ...scoped, auth }));
  await expect(prepareBrowserPairing()).resolves.toBeNull();
  expect(window.location.href).toBe(window.location.origin + "/phone");
  expect(request).toHaveBeenCalledTimes(2);
});

it("rejects a mixed grant before launching either application", async () => {
  window.history.replaceState(null, "", "/pair#token=ambiguous");
  request.mockResolvedValueOnce(
    Response.json({ ...session, scopes: [...session.scopes, "phone:shared-threads"] }),
  );
  await expect(prepareBrowserPairing()).resolves.not.toBeNull();
  expect(window.location.pathname).toBe("/pair");
  expect(request).toHaveBeenCalledOnce();
});

it("leaves hosted app handoffs with their own origin and token intact", async () => {
  const url = "/pair?host=other.example#token=hosted";
  window.history.replaceState(null, "", url);
  await expect(prepareBrowserPairing()).resolves.toBeNull();
  expect(window.location.href).toBe(window.location.origin + url);
  vi.stubEnv("VITE_HOSTED_APP_URL", window.location.origin);
  vi.stubEnv("VITE_HTTP_URL", "");
  vi.stubEnv("VITE_WS_URL", "");
  window.history.replaceState(null, "", "/pair#token=hosted");
  await expect(prepareBrowserPairing()).resolves.toBeNull();
  expect(window.location.hash).toBe("#token=hosted");
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { authenticated: false, auth },
  { ...session, auth, sessionMethod: "bearer-access-token" },
  { ...session, auth, scopes: [...session.scopes, "access:write"] },
])("does not open the workspace when the browser session differs from the grant", async (state) => {
  window.history.replaceState(null, "", "/pair#token=phone");
  request.mockResolvedValueOnce(Response.json(session)).mockResolvedValueOnce(Response.json(state));
  await expect(prepareBrowserPairing()).resolves.not.toBeNull();
  expect(window.location.href).toBe(window.location.origin + "/pair");
});

it("offers manual entry without sending an empty code", async () => {
  await expect(prepareBrowserPairing()).resolves.not.toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("retries only with a fresh code after a failure and keeps errors and credentials private", async () => {
  window.history.replaceState(null, "", "/pair?token=private");
  request.mockResolvedValueOnce(Response.json({ message: "private" }, { status: 401 }));
  const retry = await prepareBrowserPairing();
  const container = document.createElement("div");
  const root = createRoot(container);
  document.body.append(container);
  try {
    await act(async () => root.render(retry));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("code");
    expect(container.textContent).not.toContain("private");
    expect(window.location.href).toBe(window.location.origin + "/pair");
    expect(request).toHaveBeenCalledOnce();
    const input = container.querySelector("input")!;
    input.value = "fresh-code";
    request.mockRejectedValueOnce(new Error("sensitive failure"));
    await act(async () => container.querySelector("form")!.requestSubmit());
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ credential: "fresh-code" }));
    expect(input.value).toBe("");
    expect(container.textContent).not.toContain("sensitive failure");
    expect(input.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
