import type {
  ProviderInstanceId,
  ServerProvider,
  ServerConfig,
  ProviderInstallState,
} from "@tabs/contracts";
import { codexCallbackUrl } from "@tabs/shared/codexAuthHandoff";
import { CHATGPT_USAGE_URL, usesChatGptSharing } from "@tabs/shared/usageLimits";
import { ArrowUpRightIcon, CheckCircle2Icon, DownloadIcon, LoaderCircleIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { showCustomConfirm } from "~/lib/customConfirm";
import { ensureNativeApi } from "~/nativeApi";
import { modelAccountBlock } from "../chat/modelPickerCatalog";
import { OpenAI } from "../Icons";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Details, Summary } from "../ui/disclosure";
import { Input } from "../ui/input";
import { CodexSavedSignIns, AccountAddress } from "./CodexSavedSignIns";
import {
  codexSignInRequest,
  existingCodexConfiguration,
  installingCodex,
  managedCodexProvider,
  matchingInstall,
} from "./codexSetup.logic";
import type { ProviderSetupBinding } from "./providerSetupConnection";
import { signingIn, useProviderSignIn, type SignInTarget } from "./useProviderSignIn";

interface AccountProps {
  connection: ProviderSetupBinding;
  name: string;
  machine: string;
  instanceId: ProviderInstanceId;
  onConfig: (next: ServerConfig) => void;
  onClose: () => void;
  onBrowse?: (id: ProviderInstanceId) => void;
}

export function CodexAccountDialog(props: AccountProps) {
  const { connection, instanceId, onClose, onConfig } = props;
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [checking, setChecking] = useState(true);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState(0);
  const sequence = useRef(0);
  const publish = useRef(onConfig);
  publish.current = onConfig;
  const check = useCallback(
    async (probe = true) => {
      const id = ++sequence.current;
      setChecking(true);
      setFailed(false);
      try {
        if (probe) await connection.server().refreshProviders({ instanceId });
        let next = await connection.read();
        // Registry reconciliation follows the settings write. Avoid subscribing to an unknown ID.
        if (!probe)
          for (const delay of [150, 350, 750, 1500]) {
            if (id !== sequence.current || managedCodexProvider(next, instanceId)) break;
            await new Promise<void>((done) => window.setTimeout(done, delay));
            if (id !== sequence.current) return;
            next = await connection.read();
          }
        if (id !== sequence.current) return;
        setConfig(next);
        publish.current(next);
      } catch {
        if (id === sequence.current) setFailed(true);
      } finally {
        if (id === sequence.current) setChecking(false);
      }
    },
    [connection, instanceId],
  );
  useEffect(() => {
    void check(false);
    return () => {
      sequence.current++;
    };
  }, [check]);
  const provider = config && managedCodexProvider(config, instanceId);
  const available = connection.current() && connection.setup;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <OpenAI className="size-4 shrink-0" aria-hidden />
            <bdi className="truncate">{props.name}</bdi>
          </DialogTitle>
          <DialogDescription>
            ChatGPT account · <bdi className="font-medium text-foreground">{props.machine}</bdi>
          </DialogDescription>
        </DialogHeader>
        {provider && available && config ? (
          <AccountControls
            key={key}
            {...props}
            setup={available}
            resolve={managedCodexProvider}
            provider={provider}
            checking={checking}
            failed={failed}
            refresh={check}
            retry={() => {
              setKey(key + 1);
              void check(false);
            }}
            canUseCli={!props.onBrowse && !!existingCodexConfiguration(config, instanceId)}
          />
        ) : (
          <>
            <DialogPanel>
              <p role="status" className="text-sm text-muted-foreground">
                {!available
                  ? "Reopen account setup on a connected machine with permission to manage providers."
                  : checking
                    ? "Preparing Codex…"
                    : "The account isn’t ready. Check again or finish setup in Settings → Providers."}
              </p>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Finish later
              </Button>
              {available && (
                <Button disabled={checking} onClick={() => void check(false)}>
                  Check again
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function runtimeStatus(installation: ProviderInstallState | null) {
  if (!installation) return "Checking Codex…";
  if (installation.phase === "downloading") {
    const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);
    return `Downloading ${mb(installation.downloadedBytes)}${installation.totalBytes ? " of " + mb(installation.totalBytes) : ""} MB`;
  }
  if (installation.phase === "extracting") return "Installing Codex…";
  if (installation.phase === "verifying") return "Checking installation…";
  if (installation.installedVersion)
    return `${installation.source === "local" ? "Installed locally" : "Managed by Tabs"} · v${installation.installedVersion}`;
  return "Install Codex on this machine to connect your account.";
}

function useCodexInstallation(target: SignInTarget, signIn: ReturnType<typeof useProviderSignIn>) {
  const { instanceId, setup, refresh } = target;
  const [stream, setStream] = useState<ProviderInstallState | null>(null);
  const [started, setStarted] = useState<ProviderInstallState | null>(null);
  const [lost, setLost] = useState(false);
  const settled = useRef<ProviderInstallState | null>(null);
  useEffect(
    () =>
      setup.subscribeInstall(
        { instanceId },
        (next) => {
          if (next.driver === "codex") setStream(next);
          else setLost(true);
        },
        () => setLost(true),
      ),
    [setup, instanceId],
  );
  const state = started ? matchingInstall(started, stream) : stream;
  const active = installingCodex(state);
  useEffect(() => {
    if (!started || !state || active || started === settled.current) return;
    settled.current = started;
    if (state.phase === "succeeded" && state.installedVersion) void refresh();
    setStarted(null);
    setStream(state);
  }, [active, state, started, refresh]);
  const start = () =>
    signIn.run(async () => {
      const { provider } = await signIn.check();
      if (!provider.setup?.canInstall) throw new Error("Installation unavailable.");
      const result = await setup.install({ instanceId });
      if (signIn.current() && result.driver === "codex") setStarted(result);
    }, "Could not install Codex. Check the connection and try again.");
  const cancel = () =>
    signIn.run(async () => {
      if (!active || !state?.operationId || state.operationId !== started?.operationId) return;
      if (
        !(await showCustomConfirm(
          "Cancel the Codex installation for all accounts on this machine?",
        )) ||
        !signIn.current()
      )
        return;
      const result = await setup.cancelInstall({ instanceId, operationId: state.operationId });
      if (signIn.current() && result.operationId === state.operationId) setStream(result);
    }, "Could not cancel installation. Refresh to check the runtime.");
  return {
    state,
    active,
    start,
    cancel,
    lost,
    canCancel: active && !!state?.operationId && state.operationId === started?.operationId,
  };
}

type ControlsProps = SignInTarget &
  AccountProps & {
    provider: ServerProvider;
    checking: boolean;
    failed: boolean;
    retry: () => void;
    canUseCli: boolean;
  };

function AccountControls(props: ControlsProps) {
  const { instanceId, provider, connection, checking, failed, refresh, onBrowse, onClose } = props;
  const signIn = useProviderSignIn(props);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const installation = useCodexInstallation(props, signIn);
  const { auth, flowId, pending, submitted, setError } = signIn;
  const [choice, setChoice] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [manual, setManual] = useState(false);
  const connected = usesChatGptSharing(provider);
  const ready = connected && !modelAccountBlock(provider) && provider.models.length > 0;
  const busy = signingIn(auth);
  const waiting = !!flowId && auth?.phase === "waiting" && !submitted;
  const request = waiting ? codexSignInRequest(auth, flowId) : undefined;
  const url = request?.authorizationUrl;
  const interactionId = auth?.interaction?.id;
  const [receiverFailed, setReceiverFailed] = useState(false);
  const desktop = window.desktopBridge?.receiveCodexAuthCallback;
  const latest = useRef(signIn);
  const openedFlow = useRef<string | null>(null);
  latest.current = signIn;
  useEffect(() => {
    if (!url || !flowId || !desktop) return;
    let closed = false;
    const receive = async () => {
      try {
        await latest.current.check();
        if (closed || !latest.current.waitingFor(flowId) || openedFlow.current === flowId) return;
        openedFlow.current = flowId;
        const callbackUrl = await desktop(url);
        if (closed || !latest.current.waitingFor(flowId)) return;
        const request = codexSignInRequest(latest.current.auth, flowId);
        if (request?.authorizationUrl !== url) return;
        const validated = codexCallbackUrl(callbackUrl, request.redirectUri, request.state);
        await latest.current.complete(flowId, validated.toString(), interactionId);
      } catch {
        if (!closed && latest.current.waitingFor(flowId)) {
          setReceiverFailed(true);
          setManual(true);
        }
      }
    };
    void receive();
    return () => {
      closed = true;
      void window.desktopBridge?.cancelCodexAuthCallback?.(url).catch(() => undefined);
    };
  }, [desktop, flowId, interactionId, url]);

  const methods = auth?.methods ?? [];
  const profiles = methods.filter((method) => method.id.startsWith("chatgpt-profile:"));
  const different = methods.find((method) => method.id === "chatgpt-change-account");
  const options = [...profiles, ...(different ? [different] : [])];
  const choose = profiles.length > 0 || (connected && !!different);
  const methodId = choose
    ? (options.find((method) => method.id === choice)?.id ?? options[0]?.id)
    : methods.find((method) => method.id === "chatgpt")?.id;
  const unavailable = signIn.lost || installation.lost || !connection.current();
  const installed = !!installation.state?.installedVersion;
  const blocked = unavailable || pending || checking || failed || !auth || !installation.state;
  const needsAttention = auth?.phase === "failed" && !!flowId;
  const noModels = connected && !ready;
  const signInError = needsAttention
    ? auth?.message?.includes("token sharing")
      ? "Enable token sharing on OpenAI to use this account."
      : "Sign-in didn’t finish. Check the selected account and try again."
    : null;
  const missingMethod = !connected && !busy && installed && auth?.methods?.length === 0;
  const error =
    unavailable || missingMethod
      ? "Could not read setup status. Check the connection and try again."
      : failed
        ? "Could not refresh this account. Check again before continuing."
        : (signIn.error ??
          signInError ??
          (installation.state?.phase === "failed"
            ? "Codex installation failed. Try again."
            : null));
  const useCli = () =>
    signIn.run(async () => {
      if (
        !(await showCustomConfirm(
          "Use the existing Codex CLI instead? Threads keep their history. The CLI uses a separate sign-in.",
        ))
      )
        return;
      const { config, provider: live } = await signIn.check();
      const next = existingCodexConfiguration(config, instanceId);
      if (!next || live.auth.status === "authenticated") throw new Error("Account changed.");
      if (next.kind === "default") {
        await connection
          .server()
          .updateSettings({ providers: { codex: { setupMode: "existing" } } });
      } else {
        await connection
          .server()
          .mutateProviderInstance({ operation: "upsert", instanceId, instance: next.instance });
      }
      // Replacing this driver ends its setup subscriptions before the settings
      // write can return. Check the socket and dialog separately from that stream.
      if (!mounted.current || !connection.current()) return;
      const nextConfig = await connection.read();
      if (mounted.current && connection.current()) {
        props.onConfig(nextConfig);
        onClose();
      }
    }, "Could not switch to the CLI. Check the login folder and provider policy.");
  const open = (target: string) => {
    if (!connection.current()) return;
    void ensureNativeApi()
      .shell.openExternal(target)
      .catch(() => setError("Could not open the browser. Try again."));
  };
  const status = busy
    ? !flowId
      ? pending
        ? "Starting sign-in…"
        : "A sign-in is in progress in another window."
      : auth?.phase === "verifying" || submitted
        ? "Verifying your sign-in…"
        : waiting
          ? request
            ? "Finish signing in with OpenAI in your browser."
            : "The sign-in address is invalid. Cancel and try again."
          : "Starting sign-in…"
    : checking
      ? "Checking account…"
      : connected
        ? noModels
          ? "Connected. No models are available yet."
          : "Connected to ChatGPT"
        : auth?.phase === "succeeded"
          ? "Check token sharing in ChatGPT, then refresh this account."
          : "Use your ChatGPT subscription for Codex.";
  return (
    <>
      <DialogPanel className="space-y-4 text-sm">
        <div className="flex items-center justify-between gap-3 border-y border-border/60 py-3">
          <div className="min-w-0 space-y-0.5">
            <h3 className="font-medium">Codex runtime</h3>
            <p className="text-xs tabular-nums text-muted-foreground">
              {runtimeStatus(installation.state)}
            </p>
          </div>
          {installation.active ? (
            installation.canCancel ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void installation.cancel()}
              >
                Cancel install
              </Button>
            ) : (
              <LoaderCircleIcon
                className="size-4 shrink-0 animate-spin"
                aria-label="Installing Codex"
              />
            )
          ) : !installed && provider.setup?.canInstall ? (
            <Button
              size="sm"
              variant="outline"
              disabled={blocked || busy}
              onClick={() => void installation.start()}
            >
              <DownloadIcon aria-hidden />
              Install Codex
            </Button>
          ) : installed ? (
            <CheckCircle2Icon
              aria-label="Installed"
              className="size-4 shrink-0 text-muted-foreground"
            />
          ) : null}
        </div>
        <div className="space-y-2">
          <p role="status" className="flex flex-wrap items-center gap-1.5 font-medium">
            {(busy || checking) && (
              <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
            )}
            {status}
            {connected && !busy && provider.auth.email && (
              <AccountAddress email={provider.auth.email} />
            )}
          </p>
          {!busy && (
            <>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Allow token sharing when you sign in. Check plan usage in ChatGPT. For quota details
                and speed controls in Tabs, use the Codex CLI.
              </p>
              {!connected && props.canUseCli && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={blocked || installation.active}
                  onClick={() => void useCli()}
                >
                  Use existing CLI
                </Button>
              )}
              {connected && (
                <div className="flex flex-wrap gap-1">
                  <Button size="xs" variant="outline" onClick={() => open(CHATGPT_USAGE_URL)}>
                    Manage usage
                    <ArrowUpRightIcon aria-hidden />
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={blocked || installation.active}
                    onClick={() => setChanging(!changing)}
                  >
                    {changing ? "Keep account" : "Change account"}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={blocked || installation.active}
                    onClick={() => void signIn.logout()}
                  >
                    Disconnect
                  </Button>
                </div>
              )}
              {(!connected || changing) && choose && (
                <CodexSavedSignIns
                  methods={options}
                  selected={methodId ?? ""}
                  onSelect={setChoice}
                  disabled={blocked || installation.active}
                  onRemove={(id) => void signIn.remove(id)}
                />
              )}
              {auth?.phase === "idle" && auth.message?.startsWith("Signed out locally.") && (
                <p role="alert" className="text-xs text-muted-foreground">
                  Signed out locally. Check connected apps in ChatGPT to confirm access was revoked.
                </p>
              )}
            </>
          )}
        </div>
        {waiting && request && flowId && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={blocked}
              onClick={() => open(request.authorizationUrl)}
            >
              Open sign-in page
              <ArrowUpRightIcon aria-hidden />
            </Button>
            {receiverFailed && (
              <p role="status" className="text-xs text-muted-foreground">
                Automatic return is unavailable. Use the redirect URL instead.
              </p>
            )}
            <Details open={manual} onOpenChange={setManual} className="text-xs">
              <Summary className="cursor-pointer font-medium text-muted-foreground">
                Paste a redirect URL
              </Summary>
              <form
                className="mt-2 space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const input = event.currentTarget.elements.namedItem(
                    "redirect",
                  ) as HTMLInputElement;
                  const value = input.value;
                  input.value = "";
                  try {
                    const callback = codexCallbackUrl(value, request.redirectUri, request.state);
                    void signIn.complete(flowId, callback.href, interactionId);
                  } catch {
                    setError("Paste the full redirect URL from this sign-in attempt.");
                  }
                }}
              >
                <p className="leading-relaxed text-muted-foreground">
                  Copy the address of the final local page, even if it can’t load. Keep the address
                  private.
                </p>
                <div className="flex items-center gap-2">
                  <Input
                    key={flowId}
                    type="password"
                    autoComplete="off"
                    name="redirect"
                    maxLength={16384}
                    aria-label="ChatGPT sign-in redirect URL"
                    placeholder="Paste redirect URL"
                    disabled={blocked}
                  />
                  <Button type="submit" size="sm" variant="outline" disabled={blocked}>
                    Connect
                  </Button>
                </div>
              </form>
            </Details>
          </>
        )}
        {error && (
          <p role="alert" className="text-xs leading-relaxed text-destructive-foreground">
            {error}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        {!busy && !connected && auth?.phase === "succeeded" && !failed && (
          <Button size="sm" variant="ghost" disabled={blocked} onClick={() => void refresh()}>
            Check again
          </Button>
        )}
        {busy && flowId ? (
          <Button
            variant="outline"
            disabled={pending || unavailable}
            onClick={() => void signIn.cancel()}
          >
            Cancel sign-in
          </Button>
        ) : (
          <Button variant="outline" onClick={onClose}>
            {connected ? "Done" : "Finish later"}
          </Button>
        )}
        {(unavailable || missingMethod) && connection.current() ? (
          <Button onClick={props.retry}>Try again</Button>
        ) : failed || (!busy && noModels && !changing) ? (
          <Button disabled={checking || pending} onClick={() => void refresh()}>
            Check again
          </Button>
        ) : busy || installation.active || !installed ? null : connected && !changing ? (
          onBrowse &&
          ready && (
            <Button
              disabled={blocked}
              onClick={() => {
                if (signIn.current()) onBrowse(instanceId);
              }}
            >
              Choose model
            </Button>
          )
        ) : (
          <Button
            disabled={blocked || !methodId}
            onClick={() => {
              if (!methodId) return;
              setManual(!desktop);
              setReceiverFailed(false);
              setChanging(false);
              void signIn.start(methodId);
            }}
          >
            {choose && methodId !== "chatgpt-change-account"
              ? "Reconnect account"
              : "Continue with ChatGPT"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
