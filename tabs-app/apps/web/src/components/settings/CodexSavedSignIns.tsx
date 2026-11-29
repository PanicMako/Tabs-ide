import { ProviderAuthState, type ProviderInstanceId, WS_METHODS } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import { createWsNativeApi, getWsTransport } from "~/wsNativeApi";
import { showCustomConfirm } from "~/lib/customConfirm";
import { Button } from "../ui/button";
import { QuietList, QuietListRow } from "./QuietList";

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
      className="border-t border-border px-4 py-4 sm:px-5"
    >
      <h4 className="quiet-list-heading">Incomplete ChatGPT sign-ins</h4>
      <p className="quiet-list-meta">
        These sign-ins were started but never finished. Remove them to tidy up; finished accounts
        are not affected.
      </p>
      {visibleError && (
        <p role="alert" className="quiet-list-note" data-tone="error">
          {visibleError}
        </p>
      )}
      <div className="mt-3">
        <QuietList>
          {removable.map((method) => (
            <QuietListRow
              key={method.id}
              label={method.name}
              title={method.name}
              actions={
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
              }
            />
          ))}
        </QuietList>
      </div>
    </section>
  );
}
