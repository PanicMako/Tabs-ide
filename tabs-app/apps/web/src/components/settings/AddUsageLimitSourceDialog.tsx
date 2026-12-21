import {
  type ServerConfig,
  type SettingsSecretValue,
  type UsageLimitSourceId,
} from "@tabs/contracts";
import { useId, useRef, useState } from "react";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { CredentialControl } from "./ProviderAccountEditor";
import type { ProviderSetupBinding } from "./providerSetupConnection";
import {
  saveUsageSource,
  sourceEndpoint,
  sourceIdFromUrl,
  validSourceKey,
  type SourceKind,
} from "./usageSourceSetup";

export type SourceEditor = {
  owner: ProviderSetupBinding;
  config: ServerConfig;
  kind: SourceKind;
  id?: UsageLimitSourceId;
};

const localHub = "http://127.0.0.1:8317";

export function AddUsageLimitSourceDialog({
  owner,
  config,
  kind,
  id,
  onClose,
}: SourceEditor & { onClose: () => void }) {
  const formId = useId();
  const sources = config.settings.usageLimitSources;
  const saved = id ? sources[id] : undefined;
  const http = kind === "http";
  const machine = owner.primary ? "this machine" : config.environment.label;
  const [label, setLabel] = useState(saved?.label ?? "");
  const [url, setUrl] = useState(saved?.url ?? "");
  const [keyDraft, setKeyDraft] = useState<SettingsSecretValue | null>(saved?.managementKey ?? "");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [failed, setFailed] = useState(false);
  const endpoint = sourceEndpoint(kind, url);
  const sourceId = id ?? (endpoint && sourceIdFromUrl(endpoint, sources, kind));
  const duplicate = !id && sourceId && sources[sourceId];
  const key = typeof keyDraft === "string" ? keyDraft.trim() : (keyDraft ?? "");
  const validKey = validSourceKey(key, config.settings.secretProviders);
  const canSave = !busy && !!endpoint && !duplicate && validKey && (http || !!key);
  const keyLabel = http ? "Bearer token (optional)" : "Management key";
  const endpointError = duplicate
    ? "Already connected. Edit the existing connection to change its key or label."
    : url.trim() && !endpoint
      ? "Enter an HTTP or HTTPS address without credentials."
      : null;
  const remoteHttp =
    endpoint?.startsWith("http://") &&
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(endpoint).hostname);

  async function submit() {
    if (!canSave || !endpoint || !sourceId || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await saveUsageSource(owner, config, sourceId, {
        kind,
        ...(label.trim() ? { label: label.trim() } : {}),
        url: saved?.url ?? endpoint,
        managementKey: key,
        enabled: saved?.enabled ?? true,
      });
      setKeyDraft("");
      onClose();
    } catch {
      setFailed(true);
      setBusy(false);
      submitting.current = false;
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {saved
              ? http
                ? "Edit HTTP quota source"
                : "Edit CLIProxyAPI"
              : http
                ? "Add HTTP quota source"
                : "Connect CLIProxyAPI"}
          </DialogTitle>
          <DialogDescription>
            {http ? (
              <>Read a version 1 quota feed from {machine}. Use a token for private endpoints.</>
            ) : (
              <>
                Show Codex, Claude and Grok limits on {machine}. Routing chats through the hub uses
                a separate API key in the agent’s settings.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={formId + "-url"}>{http ? "Endpoint URL" : "Hub URL"}</Label>
                  {!http && !saved && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setUrl(localHub)}
                    >
                      Use local address
                    </Button>
                  )}
                </div>
                <Input
                  id={formId + "-url"}
                  autoFocus={!saved}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={http ? "https://team.example/quotas" : localHub}
                  value={url}
                  readOnly={!!saved}
                  aria-invalid={!!endpointError}
                  aria-describedby={formId + "-url-hint"}
                  onChange={(event) => setUrl(event.target.value)}
                />
                <p
                  id={formId + "-url-hint"}
                  className={
                    endpointError ? "text-xs text-destructive" : "text-xs text-muted-foreground"
                  }
                >
                  {endpointError ??
                    (saved
                      ? "To change the address, add a new connection."
                      : http
                        ? "GET endpoint returning account windows as JSON."
                        : "Paste the server or management panel address. Localhost refers to " +
                          machine +
                          ".")}
                </p>
                {remoteHttp && (
                  <p className="text-xs text-warning">
                    This address is unencrypted. Use HTTPS for a remote server.
                  </p>
                )}
              </div>
              <div className="grid gap-1.5">
                <span className="text-sm font-medium">{keyLabel}</span>
                <CredentialControl
                  field={{ title: keyLabel, references: true }}
                  value={keyDraft}
                  original={saved?.managementKey}
                  vaults={config.settings.secretProviders}
                  update={(value) => setKeyDraft(value as SettingsSecretValue | null)}
                />
                {!validKey && (
                  <p className="text-xs text-destructive">Check the vault and secret reference.</p>
                )}
                <p className="text-xs text-muted-foreground">
                  Credentials stay on {machine} or in its vault.
                </p>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={formId + "-label"}>Label (optional)</Label>
                <Input
                  id={formId + "-label"}
                  autoComplete="off"
                  dir="auto"
                  placeholder={endpoint ? new URL(endpoint).host : "Defaults to the host name"}
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </div>
              {failed && (
                <p role="alert" className="text-xs text-destructive">
                  Couldn’t confirm the save. Check the connection and reopen setup if the machine or
                  its settings changed.
                </p>
              )}
            </fieldset>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={!canSave}>
            {busy ? "Saving…" : saved ? "Save changes" : http ? "Add source" : "Connect"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
