import type {
  ProviderAuthResponse,
  ProviderAuthState,
  ProviderInstanceId,
  ProviderSetupConnection,
  ServerConfig,
  ServerProvider,
} from "@tabs/contracts";
import { useEffect, useRef, useState } from "react";
import { showCustomConfirm } from "~/lib/customConfirm";
import type { ProviderSetupBinding } from "./providerSetupConnection";

export function signingIn(state: ProviderAuthState | null) {
  return state?.phase === "starting" || state?.phase === "waiting" || state?.phase === "verifying";
}

const unavailable = "The account or connection changed. Reopen setup on this machine.";

export interface SignInTarget {
  readonly connection: ProviderSetupBinding;
  readonly setup: ProviderSetupConnection;
  readonly instanceId: ProviderInstanceId;
  readonly resolve: (config: ServerConfig, id: ProviderInstanceId) => ServerProvider | undefined;
  readonly refresh: () => Promise<void>;
}

/** Only the initiating view may act on its own flow. The server can publish a
 * newer interaction or even finish before the original request returns. */
export function useProviderSignIn({
  connection,
  setup,
  instanceId,
  resolve,
  refresh,
}: SignInTarget) {
  const [auth, setAuth] = useState<ProviderAuthState | null>(null);
  const latest = useRef<ProviderAuthState | null>(null);
  const [owned, setOwned] = useState<string | null>(null);
  const owner = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [lost, setLost] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const sent = useRef<string | null>(null);
  const active = useRef(false);
  const remember = (next: ProviderAuthState) => {
    latest.current = next;
    setAuth(next);
  };
  const current = () => active.current && connection.current() && setup.current();
  useEffect(() => {
    active.current = true;
    const stop = setup.subscribeAuth(
      { instanceId },
      (next) => {
        if (!active.current || next.instanceId !== instanceId) return;
        remember(next);
      },
      () => {
        active.current = false;
        setLost(true);
        setAuth(null);
      },
    );
    return () => {
      active.current = false;
      stop();
      const id = owner.current;
      if (
        id &&
        latest.current?.flowId === id &&
        signingIn(latest.current) &&
        connection.current()
      ) {
        // A dropped connection is left to the server timeout. Never retry on a new socket.
        void setup.cancel({ instanceId, flowId: id }).catch(() => undefined);
      }
    };
  }, [connection, instanceId, setup]);

  const settled = useRef<string | null>(null);
  useEffect(() => {
    if (!owned || auth?.flowId !== owned || signingIn(auth) || settled.current === owned) return;
    settled.current = owned;
    owner.current = null;
    if (auth.phase === "succeeded" || auth.phase === "failed") void refresh();
  }, [auth, owned, refresh]);

  const check = async () => {
    if (!current()) throw new Error(unavailable);
    const config = await connection.read();
    const provider = resolve(config, instanceId);
    if (!current() || !provider) throw new Error(unavailable);
    return { config, provider };
  };

  const run = async (action: () => Promise<void>, failure: string) => {
    if (busy.current || !current()) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch {
      if (active.current) setError(current() ? failure : unavailable);
    } finally {
      busy.current = false;
      if (active.current) setPending(false);
    }
  };
  const start = (methodId: string, callbackMode: "client" | "server" = "client") =>
    run(async () => {
      const { provider } = await check();
      if (provider.auth.status === "authenticated") {
        if (
          !(await showCustomConfirm(
            "Changing this sign-in stops sessions that share it on this machine. Threads keep their history. Continue?",
          ))
        )
          return;
        await check();
      }
      if (
        signingIn(latest.current) ||
        !latest.current?.methods?.some((method) => method.id === methodId)
      ) {
        setError("The available sign-in methods changed. Choose one again.");
        return;
      }
      const before = latest.current;
      const result = await setup.start({ instanceId, methodId, callbackMode });
      const id = result.flowId;
      if (!id || result.instanceId !== instanceId) throw new Error("No sign-in flow.");
      if (!current()) {
        if (connection.current() && signingIn(result))
          await setup.cancel({ instanceId, flowId: id });
        return;
      }
      const streamed = latest.current;
      if (streamed === before || (streamed?.flowId !== id && !signingIn(streamed)))
        remember(result);
      owner.current = id;
      setOwned(id);
      sent.current = null;
      setSubmitted(null);
    }, "Could not start sign-in. Check the account and try again.");

  const waitingFor = (flowId: string) =>
    current() &&
    owner.current === flowId &&
    latest.current?.flowId === flowId &&
    latest.current.phase === "waiting";

  const complete = (flowId: string, callbackUrl: string, interactionId?: string) =>
    run(async () => {
      if (!waitingFor(flowId) || sent.current === flowId) return;
      await check();
      if (!waitingFor(flowId) || latest.current?.interaction?.id !== interactionId) return;
      sent.current = flowId;
      setSubmitted(flowId);
      try {
        // A successful RPC can still return "waiting". Only the stream confirms verification.
        await setup.complete({ instanceId, flowId, callbackUrl });
      } catch (cause) {
        sent.current = null;
        setSubmitted(null);
        throw cause;
      }
    }, "Could not verify that response. Try again or restart sign-in.");

  const matches = (flowId: string, interactionId: string, type: ProviderAuthResponse["type"]) =>
    waitingFor(flowId) &&
    latest.current?.interaction?.id === interactionId &&
    latest.current.interaction.type === type;

  const respond = async (flowId: string, interactionId: string, response: ProviderAuthResponse) => {
    let accepted = false;
    await run(async () => {
      await check();
      if (!matches(flowId, interactionId, response.type)) return;
      await setup.respond({ instanceId, flowId, interactionId, response });
      accepted =
        current() &&
        latest.current?.flowId === flowId &&
        (matches(flowId, interactionId, response.type) || latest.current.phase === "verifying");
    }, "Could not submit the response. Try again.");
    return accepted;
  };

  // A keystroke must not lock out the next one or prevent cancellation. The terminal
  // serializes writes and the server checks the grant on each request.
  const sendTerminal = async (
    flowId: string,
    interactionId: string,
    response: Extract<ProviderAuthResponse, { type: "terminal" }>,
  ) => {
    if (busy.current || !matches(flowId, interactionId, "terminal")) return false;
    await setup.respond({ instanceId, flowId, interactionId, response });
    return matches(flowId, interactionId, "terminal");
  };

  const cancel = () =>
    run(async () => {
      const id = owner.current;
      if (!id || latest.current?.flowId !== id || !signingIn(latest.current)) return;
      const result = await setup.cancel({ instanceId, flowId: id });
      if (current() && latest.current?.flowId === id && signingIn(latest.current)) remember(result);
    }, "Could not cancel sign-in. Check the connection and try again.");

  const logout = () =>
    run(async () => {
      if (
        !(await showCustomConfirm(
          "Disconnect this account? Sessions that share this sign-in on this machine will stop. Threads keep their history.",
        ))
      )
        return;
      await check();
      if (signingIn(latest.current)) return;
      const result = await setup.logout({ instanceId });
      if (!current()) return;
      if (!signingIn(latest.current)) remember(result);
      await refresh();
    }, "Could not disconnect this account. Check its status and try again.");

  const remove = (methodId: string) =>
    run(async () => {
      if (
        !(await showCustomConfirm(
          "Remove this incomplete ChatGPT sign-in? Connected accounts will stay available.",
        ))
      )
        return;
      await check();
      if (
        signingIn(latest.current) ||
        !latest.current?.methods?.some((method) => method.id === methodId && method.canRemove)
      )
        return;
      const result = await setup.removeMethod({ instanceId, methodId });
      if (current() && !signingIn(latest.current)) remember(result);
    }, "Could not remove the incomplete sign-in. Refresh and try again.");

  const flowId = !lost && owned && auth?.flowId === owned ? owned : null;
  return {
    auth,
    flowId,
    pending,
    lost,
    submitted: !!flowId && submitted === flowId,
    error: lost ? unavailable : error,
    setError,
    start,
    complete,
    respond,
    sendTerminal,
    cancel,
    logout,
    remove,
    waitingFor,
    check,
    current,
    run,
  };
}
