import { ProviderInstanceId, WS_METHODS } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import type { WsTransport } from "../wsTransport";
import { createProviderSetupConnection } from "./providerSetup";

const instanceId = ProviderInstanceId.make("codex_work");
const auth = {
  instanceId,
  phase: "waiting",
  flowId: "flow",
  expiresAt: null,
  message: null,
  authorizationUrl: null,
};
function setup() {
  const request = vi.fn().mockResolvedValue(auth);
  const stop = vi.fn();
  const subscribeRpc = vi.fn().mockReturnValue(stop);
  const generation = vi.fn<() => number | null>().mockReturnValue(12);
  const connection = createProviderSetupConnection({
    getOpenConnectionGeneration: generation,
    request,
    subscribeRpc,
  } as unknown as WsTransport);
  return { connection, generation, stop, request, subscribeRpc };
}
it("bound sign-in streams end on disconnect and cannot resubscribe on a new generation", () => {
  const { connection, subscribeRpc, generation, stop } = setup();
  const change = vi.fn(),
    lost = vi.fn();
  const dispose = connection.subscribeAuth({ instanceId }, change, lost);
  const [method, read, decode, notify, , , disconnect] = subscribeRpc.mock.calls[0]!;
  expect(method).toBe(WS_METHODS.providerAuthSubscribe);
  expect(read()).toEqual({ instanceId });
  notify(decode(auth));
  expect(change).toHaveBeenCalledWith(auth);
  expect(() => decode({ ...auth, instanceId: "a-different-account" })).toThrow();
  expect(() => decode({ ...auth, authorizationUrl: "javascript:void(0)" })).toThrow();
  disconnect();
  generation.mockReturnValue(13);
  expect(lost).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(() => read()).toThrow();
  notify(auth);
  expect(change).toHaveBeenCalledTimes(1);
  dispose();
  expect(stop).toHaveBeenCalledTimes(1);
});
it("checks the connection on both sides of every request, including late callbacks", async () => {
  const { connection, generation, request } = setup();
  const input = { instanceId, flowId: "flow", callbackUrl: "http://localhost:12345/auth/callback" };
  expect(await connection.complete(input)).toEqual(auth);
  expect(request).toHaveBeenCalledWith(WS_METHODS.providerAuthComplete, input, {
    connectionGeneration: 12,
    connectedOnly: true,
  });
  const result = connection.start({ instanceId });
  generation.mockReturnValue(13);
  await expect(result).rejects.toThrow("connection");
  await expect(connection.complete(input)).rejects.toThrow("connection");
  expect(request).toHaveBeenCalledTimes(2);
});
it("never forwards an error containing a pasted redirect or a malformed status", async () => {
  const { connection, request } = setup();
  request
    .mockRejectedValueOnce(new Error("no access?code=private"))
    .mockResolvedValueOnce({ ...auth, authorizationUrl: "file:///private" });
  for (let i = 0; i < 2; i++) {
    await expect(connection.cancel({ instanceId, flowId: "flow" })).rejects.toThrow(
      /^Could not complete the account operation\.$/,
    );
  }
});
it("fails closed on a connection that was already offline at bind time", async () => {
  const request = vi.fn(),
    subscribeRpc = vi.fn(),
    fail = vi.fn();
  const generation = vi.fn<() => number | null>().mockReturnValueOnce(null).mockReturnValue(3);
  const connection = createProviderSetupConnection({
    getOpenConnectionGeneration: generation,
    request,
    subscribeRpc,
  } as unknown as WsTransport);
  connection.subscribeInstall({ instanceId }, vi.fn(), fail);
  expect(fail).toHaveBeenCalledOnce();
  await expect(connection.install({ instanceId })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  expect(subscribeRpc).not.toHaveBeenCalled();
});

it("sends only the confirmed installer on the bound generation and drops late install events", async () => {
  const { connection, generation, request, subscribeRpc, stop } = setup();
  const input = { instanceId, accountVersion: "account-v1", installer: "vendor" as const };
  const state = {
    driver: "codex",
    phase: "verifying",
    operationId: "work-1",
    downloadedBytes: 0,
    totalBytes: null,
    installedVersion: null,
    version: null,
    canRemove: false,
    message: null,
  };
  request.mockResolvedValueOnce(state);
  expect(await connection.install(input)).toEqual(state);
  expect(request).toHaveBeenCalledWith(WS_METHODS.providerInstallStart, input, {
    connectionGeneration: 12,
    connectedOnly: true,
  });
  const change = vi.fn();
  const fail = vi.fn();
  connection.subscribeInstall({ instanceId }, change, fail);
  const [method, read, decode, notify] = subscribeRpc.mock.calls[0]!;
  expect(method).toBe(WS_METHODS.providerInstallSubscribe);
  expect(read()).toEqual({ instanceId });
  notify(decode(state));
  generation.mockReturnValue(13);
  notify(decode({ ...state, phase: "succeeded" }));
  expect(change).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledOnce();
  await expect(connection.cancelInstall({ instanceId, operationId: "work-1" })).rejects.toThrow(
    "connection",
  );
  expect(request).toHaveBeenCalledOnce();
});
