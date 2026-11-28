import type { PeerLinkAccess, PeerLinkInvite, PeerLinkSummary } from "@tabs/contracts";
import { useCallback, useEffect, useId, useState } from "react";

import {
  createPeerLinkInvite,
  linkPeerEnvironment,
  listPeerLinks,
  openLinkedThread,
  unlinkPeerEnvironment,
} from "~/connection/peerLinks";
import { useConfirm } from "~/hooks/useConfirm";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { useT } from "~/i18n/I18nProvider";
import { m } from "~/i18n/messages";
import { useServerConfig } from "~/state/settings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

const ACCESS_LABELS: Record<PeerLinkAccess, string> = {
  read: "Read threads",
  operate: "Run and answer threads",
};

const LINK_STATUS: Record<PeerLinkSummary["status"], string> = {
  reachable: "Reachable",
  unreachable: "Unreachable",
  expired: "Expired",
  revoked: "Access revoked",
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : m("Try again.");
}

function AccessPicker({
  value,
  onChange,
  disabled,
}: {
  readonly value: PeerLinkAccess;
  readonly onChange: (value: PeerLinkAccess) => void;
  readonly disabled: boolean;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label className="text-sm font-medium" id={id}>
        {t("Access")}
      </label>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next === "read" || next === "operate") onChange(next);
        }}
      >
        <SelectTrigger aria-labelledby={id}>{t(ACCESS_LABELS[value])}</SelectTrigger>
        <SelectPopup>
          <SelectItem value="read">{t(ACCESS_LABELS.read)}</SelectItem>
          <SelectItem value="operate">{t(ACCESS_LABELS.operate)}</SelectItem>
        </SelectPopup>
      </Select>
    </div>
  );
}

function ClientPairingOption({
  checked,
  disabled,
  onChange,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={id}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        {t("Allow desktop client pairing")}
      </label>
      <p id={id} className="text-xs text-muted-foreground">
        {t(
          "Administrators on the linking environment can request desktop access to the peer, including terminal access.",
        )}
      </p>
    </div>
  );
}

function LinkDialog({
  onLinked,
  enabled,
}: {
  readonly onLinked: () => void;
  readonly enabled: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [access, setAccess] = useState<PeerLinkAccess>("read");
  const [allowClientPairing, setAllowClientPairing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  function close() {
    setOpen(false);
    setUrl("");
    setCode("");
    setAccess("read");
    setAllowClientPairing(false);
    setError(null);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else if (!pending) close();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" disabled={!enabled} />}>
        {t("Link environment")}
      </DialogTrigger>
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{t("Link environment")}</DialogTitle>
          <DialogDescription>
            {t("Get a pairing code from Connections on the environment you want to reach.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="space-y-3"
            aria-busy={pending}
            onSubmit={(event) => {
              event.preventDefault();
              if (pending) return;
              setPending(true);
              setError(null);
              void linkPeerEnvironment({
                url: url.trim(),
                pairingCode: code.trim(),
                access,
                ...(access === "operate" && allowClientPairing ? { allowClientPairing } : {}),
              })
                .then(({ label }) => {
                  close();
                  onLinked();
                  toastManager.add({ type: "success", title: t("Linked {label}", { label }) });
                })
                .catch((failure: unknown) => setError(errorMessage(failure)))
                .finally(() => setPending(false));
            }}
          >
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor={`${id}-url`}>
                {t("Environment address")}
              </label>
              <Input
                id={`${id}-url`}
                required
                placeholder="https://example.ts.net"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                disabled={pending}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor={`${id}-code`}>
                {t("Pairing code")}
              </label>
              <Input
                id={`${id}-code`}
                type="password"
                autoComplete="off"
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
                disabled={pending}
              />
            </div>
            <AccessPicker value={access} onChange={setAccess} disabled={pending} />
            {access === "operate" && (
              <ClientPairingOption
                checked={allowClientPairing}
                disabled={pending}
                onChange={setAllowClientPairing}
              />
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter variant="bare">
              <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
                {t("Cancel")}
              </DialogClose>
              <Button type="submit" disabled={pending || !url.trim() || !code.trim()}>
                {pending ? t("Linking…") : t("Link")}
              </Button>
            </DialogFooter>
          </form>
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}

function InviteDialog({ enabled }: { readonly enabled: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<PeerLinkAccess>("read");
  const [allowClientPairing, setAllowClientPairing] = useState(false);
  const [pending, setPending] = useState(false);
  const [invite, setInvite] = useState<PeerLinkInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        if (!next) {
          setInvite(null);
          setAccess("read");
          setAllowClientPairing(false);
          setCopied(false);
          setError(null);
        }
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" disabled={!enabled} />}>
        {t("Create pairing code")}
      </DialogTrigger>
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{t("Create pairing code")}</DialogTitle>
          <DialogDescription>
            {t("Enter this one-time code on the other environment to let it connect here.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="space-y-3"
            aria-busy={pending}
            onSubmit={(event) => {
              event.preventDefault();
              if (pending || invite) return;
              setPending(true);
              setError(null);
              void createPeerLinkInvite({
                access,
                ...(access === "operate" && allowClientPairing ? { allowClientPairing } : {}),
              })
                .then(setInvite)
                .catch((failure: unknown) => setError(errorMessage(failure)))
                .finally(() => setPending(false));
            }}
          >
            <AccessPicker
              value={access}
              onChange={setAccess}
              disabled={pending || invite !== null}
            />
            {access === "operate" && (
              <ClientPairingOption
                checked={allowClientPairing}
                disabled={pending || invite !== null}
                onChange={setAllowClientPairing}
              />
            )}
            {invite && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor={`${id}-invite`}>
                  {t("Pairing code")}
                </label>
                <Input id={`${id}-invite`} readOnly value={invite.credential} />
                <p className="text-xs text-muted-foreground">
                  {t("Expires at {time}", {
                    time: new Date(invite.expiresAt.epochMilliseconds).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    }),
                  })}
                </p>
              </div>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter variant="bare">
              <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
                {invite ? t("Done") : t("Cancel")}
              </DialogClose>
              {invite ? (
                <Button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(invite.credential)
                      .then(() => setCopied(true))
                      .catch((failure: unknown) => setError(errorMessage(failure)));
                  }}
                >
                  {copied ? t("Copied") : t("Copy code")}
                </Button>
              ) : (
                <Button type="submit" disabled={pending}>
                  {pending ? t("Creating…") : t("Create code")}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}

export function LinkedEnvironmentsSettings() {
  const t = useT();
  const supported = useServerConfig()?.environment.capabilities.peerLinks === true;
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const [data, setData] = useState<Awaited<ReturnType<typeof listPeerLinks>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<PeerLinkSummary["environmentId"] | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const refresh = useCallback(async () => {
    try {
      setData(await listPeerLinks());
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch permission and health from the active server when the section opens
  useEffect(() => {
    if (supported) void refresh();
  }, [supported, refresh]);

  if (!supported) return null;

  return (
    <SettingsSection
      title={t("Linked environments")}
      description={t("Pair Tabs servers directly to work across environments.")}
      headerAction={
        data?.canManage && (
          <div className="flex flex-wrap gap-2">
            <InviteDialog enabled={settings.linkedEnvironmentsEnabled} />
            <LinkDialog
              enabled={settings.linkedEnvironmentsEnabled}
              onLinked={() => {
                void refresh();
              }}
            />
          </div>
        )
      }
    >
      <SettingsRow
        title={t("Enable linked environments")}
        description={t(
          "Allow direct peer operations from this machine. Saved links stay here while this is off.",
        )}
        control={
          <Switch
            checked={settings.linkedEnvironmentsEnabled}
            onCheckedChange={(checked) => updateSettings({ linkedEnvironmentsEnabled: checked })}
            aria-label={t("Enable linked environments")}
          />
        }
      />
      {confirmDialog}
      {error && (
        <SettingsRow
          title={t("Could not load linked environments")}
          description={error}
          control={
            <Button size="sm" variant="outline" onClick={() => void refresh()}>
              {t("Retry")}
            </Button>
          }
        />
      )}
      {!error && !data && (
        <p className="px-5 py-4 text-sm text-muted-foreground" role="status">
          {t("Loading linked environments…")}
        </p>
      )}
      {data?.links.length === 0 && (
        <SettingsRow
          title={t("No linked environments")}
          description={t("Add another Tabs environment using its address and pairing code.")}
        />
      )}
      {data?.links.map((link) => (
        <SettingsRow
          key={link.environmentId}
          title={link.label}
          description={[
            t(ACCESS_LABELS[link.access]),
            ...(link.allowClientPairing ? [t("Desktop client pairing")] : []),
            t(LINK_STATUS[link.status]),
            link.urls.join(", "),
          ].join(" · ")}
          control={
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!settings.linkedEnvironmentsEnabled}
                aria-label={t("View threads on {label}", { label: link.label })}
                onClick={() => openLinkedThread({ environmentId: link.environmentId })}
              >
                {t("Threads")}
              </Button>
              {data.canManage && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  aria-label={t("Unlink {label}", { label: link.label })}
                  onClick={() => {
                    void (async () => {
                      if (!(await confirm(t("Unlink {label}?", { label: link.label })))) return;
                      setBusy(link.environmentId);
                      try {
                        const { removed, endedThere } = await unlinkPeerEnvironment(
                          link.environmentId,
                        );
                        if (removed && !endedThere) {
                          toastManager.add({
                            type: "warning",
                            title: t("Link removed from this machine"),
                            description: t(
                              "The peer could not confirm revocation. Revoke its session from Connections there.",
                            ),
                          });
                        }
                        await refresh();
                      } catch (failure) {
                        toastManager.add({
                          type: "error",
                          title: t("Could not unlink environment"),
                          description: errorMessage(failure),
                        });
                      } finally {
                        setBusy(null);
                      }
                    })();
                  }}
                >
                  {busy === link.environmentId ? t("Unlinking…") : t("Unlink")}
                </Button>
              )}
            </div>
          }
        />
      ))}
    </SettingsSection>
  );
}
