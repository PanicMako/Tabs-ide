import { ProviderAuthState, type ProviderInstanceId, WS_METHODS } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import { createWsNativeApi, getWsTransport } from "~/wsNativeApi";
import { showCustomConfirm } from "~/lib/customConfirm";
import { Button } from "../ui/button";

export function CodexSavedSignIns({ instanceId }: { instanceId: ProviderInstanceId }) {
  const [auth, setAuth] = useState<ProviderAuthState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    if (!getWsTransport()) createWsNativeApi();
    return getWsTransport()?.subscribeRpc(
      WS_METHODS.providerAuthSubscribe,
      () => ({ instanceId }),
      Schema.decodeUnknownSync(ProviderAuthState),
      (next) => {
        setAuth(next);
        setStatusUnavailable(false);
      },
      () => {
        setAuth(null);
        setStatusUnavailable(true);
      },
    );
  }, [instanceId]);

  const removable = auth?.methods?.filter((method) => method.canRemove === true) ?? [];
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const remove = async (methodId: string, name: string) => {
    if (inFlight.current || active) return;
    inFlight.current = true;
    setError(null);
    try {
      if (!(await showCustomConfirm(`Remove the incomplete sign-in “${name}”?`))) return;
      const transport = getWsTransport();
      if (!transport) throw new Error("The server connection is unavailable.");
      setRemoving(methodId);
      await transport.request(WS_METHODS.providerAuthRemoveMethod, {
        instanceId,
        methodId,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the sign-in.");
    } finally {
      inFlight.current = false;
      setRemoving(null);
    }
  };

  const visibleError = statusUnavailable ? "Could not load saved ChatGPT sign-ins." : error;
  if (removable.length === 0 && !visibleError) return null;
  return (
    <section
      aria-label="Incomplete ChatGPT sign-ins"
      className="grid gap-2 border-t border-border/60 px-4 py-3 sm:px-5"
    >
      <h4 className="text-xs font-medium">Incomplete ChatGPT sign-ins</h4>
      {visibleError && (
        <p role="alert" className="text-xs text-destructive">
          {visibleError}
        </p>
      )}
      <ul className="grid gap-2">
        {removable.map((method) => (
          <li key={method.id} className="flex items-center justify-between gap-3 text-xs">
            <span className="min-w-0 truncate" title={method.name}>
              {method.name}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={active || removing !== null}
              aria-label={`Remove ${method.name}`}
              onClick={() => void remove(method.id, method.name)}
            >
              {removing === method.id ? "Removing…" : "Remove"}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
