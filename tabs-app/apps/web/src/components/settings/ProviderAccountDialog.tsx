import type { ProviderInstanceId, ServerConfig, ServerProvider } from "@tabs/contracts";
import { ArrowUpRightIcon, KeyRoundIcon, LoaderCircleIcon, TerminalSquareIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { ensureNativeApi } from "~/nativeApi";
import { setServerConfig } from "~/state/settings";
import { modelAccountBlock } from "../chat/modelPickerCatalog";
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
import { Radio, RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";
import { AccountAddress } from "./CodexSavedSignIns";
import { getDriverOption } from "./providerDriverMeta";
import { ProviderAuthStep, signInAddress } from "./ProviderAuthStep";
import { bindProviderSetup, type ProviderSetupBinding } from "./providerSetupConnection";
import { useProviderAccount, type AccountProps } from "./useProviderAccount";
import { signingIn, useProviderSignIn, type SignInTarget } from "./useProviderSignIn";

export function supportsProviderSignIn(provider: ServerProvider | undefined) {
  return (
    !!provider &&
    provider.enabled &&
    provider.installed &&
    provider.driver !== "codex" &&
    // Local ACP probes briefly clear canAuthenticate on every refresh. The auth
    // subscription independently discovers methods, even during model discovery.
    (provider.setup?.canAuthenticate === true ||
      (provider.driver === "acpRegistry" && provider.setup !== undefined) ||
      provider.auth.canLogout === true)
  );
}

export function ProviderSignInButton({
  config,
  provider,
  name,
  onConfig = setServerConfig,
}: {
  config: ServerConfig | null | undefined;
  provider: ServerProvider;
  name: string;
  onConfig?: (next: ServerConfig) => void;
}) {
  const [connection, setConnection] = useState<ProviderSetupBinding | null>(null);
  const signedIn = provider.auth.status === "authenticated";
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        disabled={!config?.canManageProviders}
        onClick={() => {
          const binding = config && bindProviderSetup(config);
          if (
            !binding?.setup ||
            !binding.current() ||
            (!binding.primary && onConfig === setServerConfig)
          ) {
            toastManager.add({
              type: "error",
              title: "Reconnect to this machine to manage sign-in.",
            });
            return;
          }
          setConnection(binding);
        }}
      >
        {signedIn
          ? "Manage sign-in"
          : provider.driver === "antigravity" && provider.auth.type?.startsWith("oauth")
            ? "Connect Google account"
            : "Sign in"}
      </Button>
      {connection &&
        config?.canManageProviders &&
        config.environment.environmentId === connection.id && (
          <ProviderAccountDialog
            key={provider.instanceId}
            instanceId={provider.instanceId}
            name={name}
            driver={provider.driver}
            machine={connection.primary ? "This machine" : config.environment.label}
            connection={connection}
            onClose={() => setConnection(null)}
            onConfig={onConfig}
          />
        )}
    </>
  );
}

export function ProviderAccountDialog(props: AccountProps & { driver: ServerProvider["driver"] }) {
  const { driver, connection, instanceId, name, machine, onClose } = props;
  const resolve = useCallback(
    (config: ServerConfig, id: ProviderInstanceId) =>
      config.providers.find(
        (p) => p.instanceId === id && p.driver === driver && supportsProviderSignIn(p),
      ),
    [driver],
  );
  const { config, checking, failed, check, key, retry } = useProviderAccount(props, resolve);
  const provider = config && resolve(config, instanceId);
  const setup = connection.current() && connection.setup;
  const Icon = getDriverOption(driver)?.icon ?? TerminalSquareIcon;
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
            <Icon className="size-4 shrink-0" aria-hidden />
            <bdi className="truncate">{name}</bdi>
          </DialogTitle>
          <DialogDescription>
            Account · <bdi className="font-medium text-foreground">{machine}</bdi>
          </DialogDescription>
        </DialogHeader>
        {setup && provider ? (
          <SignInControls
            key={key}
            {...props}
            setup={setup}
            resolve={resolve}
            provider={provider}
            checking={checking}
            failed={failed}
            refresh={check}
            retry={retry}
          />
        ) : (
          <>
            <DialogPanel>
              <p className="text-sm text-muted-foreground" role="status">
                {!setup
                  ? "Reopen sign-in on a connected machine."
                  : checking
                    ? "Checking this provider…"
                    : "This provider is unavailable. Check that it’s enabled and installed."}
              </p>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Finish later
              </Button>
              {setup && (
                <Button disabled={checking} onClick={() => void check()}>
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

function SignInControls(
  props: SignInTarget &
    AccountProps & {
      provider: ServerProvider;
      checking: boolean;
      failed: boolean;
      retry: () => void;
    },
) {
  const signIn = useProviderSignIn(props);
  const { auth, flowId, lost, pending, submitted } = signIn;
  const { provider, checking, failed, connection } = props;
  const [choice, setChoice] = useState("");
  const [changing, setChanging] = useState(false);
  const busy = signingIn(auth);
  const methods = auth?.methods ?? [];
  const method = methods.find((m) => m.id === choice) ?? methods[0];
  const connected = provider.auth.status === "authenticated";
  const available =
    provider.setup?.canAuthenticate === true ||
    (provider.driver === "acpRegistry" && (auth?.methods === undefined || methods.length > 0));
  const selecting = (!connected || changing) && available;
  const loading = selecting && auth?.methods === undefined && !busy && !lost;
  const mayChoose = !!props.onBrowse && !modelAccountBlock(provider) && provider.models.length > 0;
  const disabled = lost || !connection.current() || pending || checking || failed || !auth;
  const failedAttempt = auth?.phase === "failed" && !!flowId;
  const interaction = flowId && auth?.phase === "waiting" && !submitted ? auth.interaction : null;
  const guide = provider.setup?.documentationUrl && signInAddress(provider.setup.documentationUrl);
  const error =
    signIn.error ??
    (failed
      ? "Could not refresh this account. Check again."
      : failedAttempt
        ? auth.message?.includes("expired")
          ? "Sign-in expired. Start again."
          : "Sign-in didn’t finish. Check the account and try again."
        : null);
  const progress = busy
    ? !flowId && !pending
      ? "A sign-in is in progress in another window."
      : submitted || auth?.phase === "verifying"
        ? "Checking your account…"
        : interaction?.type === "terminal"
          ? "Complete sign-in in the terminal."
          : interaction?.type === "credentials"
            ? "Enter the credentials requested by this provider."
            : interaction
              ? "Finish signing in with your browser."
              : auth?.phase === "waiting"
                ? "Update Tabs to complete this sign-in."
                : "Starting sign-in…"
    : checking
      ? "Checking account…"
      : loading
        ? "Finding sign-in methods…"
        : connected && !changing
          ? "Connected"
          : !available || !method
            ? "This provider has no in-app sign-in methods. Check its setup instructions."
            : auth?.phase === "succeeded" && !connected
              ? "The provider hasn’t confirmed this account yet."
              : methods.length > 1
                ? "Choose how to sign in."
                : method.name;
  return (
    <>
      <DialogPanel className="space-y-3 text-sm">
        <p
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium [overflow-wrap:anywhere]"
        >
          {(loading || checking || (busy && !interaction)) && (
            <LoaderCircleIcon
              className="size-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden
            />
          )}
          {progress}
          {connected && !busy && !changing && provider.auth.email && (
            <AccountAddress email={provider.auth.email} />
          )}
        </p>
        {!busy && (
          <>
            {connected && (
              <div className="flex flex-wrap items-center gap-1.5">
                {available && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => setChanging(!changing)}
                  >
                    {changing ? "Keep account" : "Change account"}
                  </Button>
                )}
                {!changing && (provider.auth.canLogout ?? provider.driver === "antigravity") && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => void signIn.logout()}
                  >
                    Disconnect
                  </Button>
                )}
              </div>
            )}
            {selecting && methods.length > 1 && (
              <RadioGroup
                aria-label="Sign-in method"
                className="max-h-60 gap-0 divide-y divide-border/60 overflow-y-auto border-y border-border/60"
                disabled={disabled}
                value={method?.id ?? ""}
                onValueChange={(value) => setChoice(String(value))}
              >
                {methods.map((option) => (
                  <label
                    key={option.id}
                    className="flex min-w-0 cursor-pointer items-center gap-2.5 py-2.5"
                  >
                    <Radio value={option.id} aria-label={option.name} />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <bdi className="block">{option.name}</bdi>
                      {option.description && (
                        <bdi className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                          {option.description}
                        </bdi>
                      )}
                    </span>
                    {option.type === "terminal" ? (
                      <TerminalSquareIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    ) : option.type === "credentials" ? (
                      <KeyRoundIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    ) : null}
                  </label>
                ))}
              </RadioGroup>
            )}
            {selecting && methods.length === 1 && method?.description && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {method.description}
              </p>
            )}
            {selecting && method?.type === "credentials" && provider.driver === "acpRegistry" && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                This agent reads credentials from its environment. Set them in Settings → Providers
                → Variables before checking the connection.
              </p>
            )}
            {guide && !connected && (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  void ensureNativeApi()
                    .shell.openExternal(guide.href)
                    .catch(() => signIn.setError("Could not open setup instructions."))
                }
              >
                Setup instructions <ArrowUpRightIcon aria-hidden />
              </Button>
            )}
          </>
        )}
        {flowId && interaction && (
          <ProviderAuthStep
            key={JSON.stringify([flowId, interaction.type, interaction.id])}
            flowId={flowId}
            interaction={interaction}
            signIn={signIn}
            disabled={disabled}
          />
        )}
        {error && (
          <p role="alert" className="text-xs leading-relaxed text-destructive-foreground">
            {error}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        {busy && flowId ? (
          <Button variant="outline" disabled={lost || pending} onClick={() => void signIn.cancel()}>
            Cancel sign-in
          </Button>
        ) : (
          <Button variant="outline" onClick={props.onClose}>
            {connected || mayChoose ? "Done" : "Finish later"}
          </Button>
        )}
        {lost && connection.current() ? (
          <Button onClick={props.retry}>Try again</Button>
        ) : (
          !busy && (
            <>
              {(failed ||
                (!loading &&
                  (!method ||
                    (auth?.phase === "succeeded" && !connected) ||
                    (connected && props.onBrowse && !mayChoose)))) && (
                <Button
                  variant="outline"
                  disabled={checking || pending}
                  onClick={() => void props.refresh()}
                >
                  Check again
                </Button>
              )}
              {selecting && method && (
                <Button
                  disabled={disabled}
                  onClick={() => {
                    setChanging(false);
                    void signIn.start(
                      method.id,
                      connection.primary && window.desktopBridge ? "server" : "client",
                    );
                  }}
                >
                  {failedAttempt
                    ? "Retry sign-in"
                    : method.type === "credentials" && provider.driver === "acpRegistry"
                      ? "Check connection"
                      : "Sign in"}
                </Button>
              )}
              {mayChoose && !changing && (
                <Button
                  disabled={disabled}
                  onClick={() => {
                    if (signIn.current()) props.onBrowse?.(props.instanceId);
                  }}
                >
                  Choose model
                </Button>
              )}
            </>
          )
        )}
      </DialogFooter>
    </>
  );
}
