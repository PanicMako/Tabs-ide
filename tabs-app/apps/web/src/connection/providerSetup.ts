import {
  ProviderAuthState,
  ProviderInstallState,
  WS_METHODS,
  type ProviderSetupInput,
  type ProviderSetupConnection,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import type { WsTransport } from "../wsTransport";

const authState = Schema.decodeUnknownSync(ProviderAuthState);
const installation = Schema.decodeUnknownSync(ProviderInstallState);
const decodeAuth = (target: ProviderSetupInput) => (value: unknown) => {
  const state = authState(value);
  if (state.instanceId !== target.instanceId)
    throw new Error("The sign-in belongs to a different account.");
  return state;
};

/** A credential, code or signed URL always belongs to one authenticated socket.
 * Unlike an ordinary config subscription, a setup stream must never auto-resume. */
export function createProviderSetupConnection(transport: WsTransport): ProviderSetupConnection {
  const generation = transport.getOpenConnectionGeneration();
  const current = () =>
    generation !== null && transport.getOpenConnectionGeneration() === generation;
  const assertCurrent = () => {
    if (!current()) throw new Error("The connection changed. Reopen account setup.");
  };
  const request = async <T>(
    method: string,
    input: ProviderSetupInput,
    decode: (value: unknown) => T,
  ) => {
    assertCurrent();
    try {
      const value = await transport.request(method, input, {
        connectedOnly: true,
        connectionGeneration: generation!,
      });
      assertCurrent();
      return decode(value);
    } catch {
      assertCurrent();
      // Transport and schema errors can contain signed URLs or pasted credentials.
      throw new Error("Could not complete the account operation.");
    }
  };
  const subscribe = <T>(
    method: string,
    input: ProviderSetupInput,
    decode: (value: unknown) => T,
    onChange: (state: T) => void,
    onError: () => void,
  ) => {
    let active = true;
    let stop: (() => void) | undefined;
    const close = () => {
      if (!active) return;
      active = false;
      stop?.();
    };
    const fail = () => {
      if (!active) return;
      close();
      onError();
    };
    if (!current()) fail();
    else {
      stop = transport.subscribeRpc(
        method,
        () => {
          assertCurrent();
          return input;
        },
        decode,
        (state) => {
          if (active && current()) onChange(state);
          else fail();
        },
        fail,
        fail,
        fail,
      );
      if (!active) stop();
    }
    return close;
  };
  return {
    current,
    subscribeAuth: (input, change, fail) =>
      subscribe(WS_METHODS.providerAuthSubscribe, input, decodeAuth(input), change, fail),
    start: (input) => request(WS_METHODS.providerAuthStart, input, decodeAuth(input)),
    complete: (input) => request(WS_METHODS.providerAuthComplete, input, decodeAuth(input)),
    cancel: (input) => request(WS_METHODS.providerAuthCancel, input, decodeAuth(input)),
    respond: (input) => request(WS_METHODS.providerAuthRespond, input, decodeAuth(input)),
    logout: (input) => request(WS_METHODS.providerAuthLogout, input, decodeAuth(input)),
    removeMethod: (input) => request(WS_METHODS.providerAuthRemoveMethod, input, decodeAuth(input)),
    subscribeInstall: (input, change, fail) =>
      subscribe(WS_METHODS.providerInstallSubscribe, input, installation, change, fail),
    install: (input) => request(WS_METHODS.providerInstallStart, input, installation),
    cancelInstall: (input) => request(WS_METHODS.providerInstallCancel, input, installation),
  };
}
