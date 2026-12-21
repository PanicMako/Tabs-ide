import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { cancelCodexSignIn, receiveCodexSignIn } from "./codexSignIn";

const windowSender = () =>
  Object.assign(new EventEmitter(), { isDestroyed: () => false }) as unknown as WebContents;
async function request() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No bound port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  const redirect = `http://127.0.0.1:${address.port}/auth/callback`;
  const state = "x".repeat(43);
  url.search = new URLSearchParams({
    redirect_uri: redirect,
    state,
    response_type: "code",
    client_id: "dynamic_agent_client",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.href, callback: redirect + "?code=fixture&state=" + state };
}
it("never opens an untrusted address or returns its text over IPC", async () => {
  const open = vi.fn();
  await expect(
    receiveCodexSignIn(windowSender(), "https://example.test/private", open),
  ).rejects.toThrow(/^Invalid ChatGPT sign-in request\.$/);
  expect(open).not.toHaveBeenCalled();
});
it("only lets the initiating window cancel and releases listeners on close", async () => {
  const sender = windowSender();
  const { url, callback } = await request();
  for (const cancel of [() => cancelCodexSignIn(sender, url), () => sender.emit("destroyed")]) {
    await expect(
      receiveCodexSignIn(sender, url, async () => {
        cancel();
      }),
    ).rejects.toThrow("Could not receive");
    expect(sender.listenerCount("destroyed")).toBe(0);
  }
  const completion = receiveCodexSignIn(sender, url, async (target) => {
    expect(target).toBe(url);
    cancelCodexSignIn(windowSender(), url);
    await fetch(callback);
  });
  expect(await completion).toBe(callback);
  expect(sender.listenerCount("will-navigate")).toBe(0);
});
