import {
  AuthBrowserSessionResult,
  AuthOrchestrationReadScope,
  AuthPhoneSharedThreadsScope,
  AuthSessionState,
} from "@tabs/contracts";
import { oauthScopeSetEquals } from "@tabs/shared/oauthScope";
import * as Schema from "effect/Schema";
import { useRef, useState } from "react";

import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { isHostedStaticApp } from "./hostedPairing";
import { getPairingTokenFromUrl } from "./pairingUrl";

const readGrant = Schema.decodeUnknownSync(Schema.toCodecJson(AuthBrowserSessionResult));
const readSession = Schema.decodeUnknownSync(Schema.toCodecJson(AuthSessionState));

type PairingOutcome = { readonly path: "/" | "/phone" } | { readonly error: string };

async function redeemCode(credential: string): Promise<PairingOutcome> {
  const options = {
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15_000),
  } satisfies RequestInit;
  const origin = window.location.origin;
  try {
    const response = await fetch(new URL("/api/auth/browser-session", origin), {
      ...options,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
    });
    if (response.status === 401 || response.status === 403) {
      return {
        error:
          "This code is invalid or expired. Make a new code on the machine you want to control.",
      };
    }
    if (!response.ok)
      return { error: "This machine could not pair. Check that Tabs is running and try again." };
    const grant = readGrant(await response.json());
    const sharedPhone = grant.scopes.includes(AuthPhoneSharedThreadsScope);
    if (
      grant.sessionMethod !== "browser-session-cookie" ||
      (sharedPhone ? grant.scopes.length !== 1 : !grant.scopes.includes(AuthOrchestrationReadScope))
    ) {
      return {
        error: "This code does not grant browser access to threads. Make a device pairing code.",
      };
    }
    // A successful exchange does not mean the browser accepted its HttpOnly cookie.
    const check = await fetch(new URL("/api/auth/session", origin), options);
    const session = check.ok ? readSession(await check.json()) : null;
    if (
      !session?.authenticated ||
      session.sessionMethod !== grant.sessionMethod ||
      !session.scopes ||
      !oauthScopeSetEquals(session.scopes.join(" "), grant.scopes)
    ) {
      return {
        error:
          "Tabs could not verify this session. Allow cookies for this site and make a new code.",
      };
    }
    return { path: sharedPhone ? "/phone" : "/" };
  } catch {
    // Never show server responses or errors that could include a pairing credential.
    return { error: "Could not verify the connection. Check your network and make a new code." };
  }
}

export async function prepareBrowserPairing() {
  const url = new URL(window.location.href);
  if (url.searchParams.has("host") || isHostedStaticApp(url)) return null;
  const credential = getPairingTokenFromUrl(url);
  // Drop both token forms and any socket overrides before making a request.
  window.history.replaceState(null, "", "/pair");
  if (!credential) return <PairingForm initialError={null} />;
  const result = await redeemCode(credential);
  if ("error" in result) return <PairingForm initialError={result.error} />;
  window.history.replaceState(null, "", result.path);
  return null;
}

function PairingForm({ initialError }: { initialError: string | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(initialError);
  const [pending, setPending] = useState(false);
  return (
    <main className="flex h-dvh items-center justify-center overflow-y-auto bg-background p-6 text-foreground">
      <form
        className="my-auto w-full max-w-sm space-y-5"
        aria-busy={pending}
        onSubmit={async (event) => {
          event.preventDefault();
          const field = input.current;
          const code = field?.value.trim();
          if (pending || !field || !code) return;
          field.value = "";
          setError(null);
          setPending(true);
          const result = await redeemCode(code);
          if ("path" in result) {
            window.location.replace(result.path);
            return;
          }
          setError(result.error);
          setPending(false);
        }}
      >
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">Pair this device</h1>
          <p className="text-sm text-muted-foreground">
            Enter the one-time code from Tabs on{" "}
            <strong className="break-all">{window.location.host}</strong>.
          </p>
        </div>
        <label className="block space-y-2 text-sm font-medium">
          Pairing code
          <Input
            ref={input}
            nativeInput
            type="password"
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            required
            disabled={pending}
            className="h-11"
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="xl" className="w-full" disabled={pending}>
          {pending ? "Pairing…" : "Pair device"}
        </Button>
      </form>
    </main>
  );
}
