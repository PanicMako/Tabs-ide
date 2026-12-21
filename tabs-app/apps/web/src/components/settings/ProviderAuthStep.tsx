import type { ProviderAuthInteraction } from "@tabs/contracts";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { ensureNativeApi } from "~/nativeApi";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import type { useProviderSignIn } from "./useProviderSignIn";

const ProviderAuthTerminal = lazy(() => import("./ProviderAuthTerminal"));

export function signInAddress(value: string) {
  const url = URL.parse(value);
  return url && /^https?:\/\//iu.test(value) && !url.username && !url.password ? url : null;
}

type SignIn = ReturnType<typeof useProviderSignIn>;

// Remount with every new interaction. Secrets exist only in the active form, and are
// cleared before any asynchronous request or status refresh.
export function ProviderAuthStep({
  signIn,
  interaction,
  flowId,
  disabled,
}: {
  signIn: SignIn;
  interaction: ProviderAuthInteraction;
  flowId: string;
  disabled: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [opening, setOpening] = useState(false);
  const id = interaction.id;
  if (interaction.type === "terminal") {
    return (
      <Suspense fallback={<p role="status">Loading terminal…</p>}>
        <ProviderAuthTerminal
          output={interaction.output}
          outputOffset={interaction.outputOffset}
          send={(packet) => signIn.sendTerminal(flowId, id, packet)}
        />
      </Suspense>
    );
  }

  if (interaction.type === "credentials") {
    const names = interaction.fields.map((field) => field.name);
    if (
      !names.length ||
      new Set(names).size !== names.length ||
      names.some((name) => ["__proto__", "prototype", "constructor"].includes(name))
    )
      return <p role="alert">This provider requested invalid fields. Cancel and try again.</p>;
    return (
      <form
        autoComplete="off"
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled) return;
          const form = event.currentTarget;
          const data = new FormData(form);
          const values = Object.fromEntries(
            names.map((name, i) => [name, String(data.get("value-" + i) ?? "")]),
          );
          form.reset();
          void signIn.respond(flowId, id, { type: "credentials", values });
        }}
      >
        {interaction.fields.map((field, i) => (
          <label key={field.name} className="grid min-w-0 gap-1.5 text-xs font-medium">
            <bdi className="[overflow-wrap:anywhere]">{field.label}</bdi>
            <Input
              disabled={disabled}
              type={field.secret ? "password" : "text"}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              name={"value-" + i}
              maxLength={16384}
            />
          </label>
        ))}
        <Button type="submit" size="sm" disabled={disabled}>
          Connect
        </Button>
      </form>
    );
  }

  const url = signInAddress(interaction.url);
  if (!url) return <p role="alert">Invalid sign-in address. Cancel and try again.</p>;
  const consent = interaction.type === "browser" && interaction.requiresConsent && !accepted;
  const code = interaction.type === "browser" && interaction.callbackKind === "code";
  const follow = async (copy: boolean) => {
    if (opening || disabled || !signIn.waitingFor(flowId)) return;
    setOpening(true);
    setCopied(false);
    signIn.setError(null);
    const tab = consent && !copy && !window.desktopBridge ? window.open("", "_blank") : null;
    if (tab) tab.opener = null;
    try {
      if (consent) {
        if (!(await signIn.respond(flowId, id, { type: "browser", action: "accept" }))) {
          tab?.close();
          return;
        }
        setAccepted(true);
      }
      if (!signIn.current()) {
        tab?.close();
        return;
      }
      if (copy) {
        await navigator.clipboard.writeText(url.href);
        setCopied(true);
      } else if (tab) tab.location.href = url.href;
      else await ensureNativeApi().shell.openExternal(url.href);
    } catch {
      tab?.close();
      signIn.setError(
        copy
          ? "Could not copy the sign-in link. Try opening it instead."
          : "Could not open the browser. Copy the sign-in link and open it yourself.",
      );
    } finally {
      setOpening(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Button size="sm" disabled={disabled || opening} onClick={() => void follow(false)}>
          Open sign-in page <ArrowUpRightIcon aria-hidden />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || opening}
          onClick={() => void follow(true)}
        >
          {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {consent ? "Open or copy to allow this request from " : "Sign-in page on "}
        <bdi className="font-medium text-foreground">{url.host}</bdi>
      </p>
      {interaction.type === "deviceCode" && (
        <div className="space-y-1 rounded-surface border border-border/60 bg-muted/30 p-3">
          <p className="text-xs text-muted-foreground">Enter this code in your browser</p>
          <code dir="ltr" className="select-all text-base tracking-wider [overflow-wrap:anywhere]">
            {interaction.userCode}
          </code>
        </div>
      )}
      {interaction.type === "browser" && interaction.acceptsCallback && !consent && (
        <form
          autoComplete="off"
          className="space-y-2 border-t border-border/60 pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (disabled) return;
            const form = event.currentTarget;
            const value = String(new FormData(form).get("callback") ?? "").trim();
            form.reset();
            if (!value || (code ? /^https?:/iu.test(value) : !signInAddress(value))) {
              signIn.setError(
                code
                  ? "Paste only the code from this sign-in."
                  : "Paste the full redirect URL from this sign-in.",
              );
              return;
            }
            void signIn.complete(flowId, value, id);
          }}
        >
          <label className="grid gap-1.5 text-xs font-medium">
            {code ? "One-time code" : "Redirect URL"}
            <Input
              name="callback"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              maxLength={16384}
              placeholder={code ? "Paste your sign-in code" : "Paste the full redirect URL"}
            />
          </label>
          {!code && (
            <p className="text-xs text-muted-foreground">
              If the final page can’t load, copy its full address here.
            </p>
          )}
          <Button type="submit" size="sm" variant="outline" disabled={disabled}>
            Continue
          </Button>
        </form>
      )}
    </div>
  );
}
