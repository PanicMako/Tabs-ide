import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  PeerLinkAccess,
  PeerLinkInvite,
  PeerLinkSummary,
} from "@tabs/contracts";
import { EllipsisIcon } from "lucide-react";
import { directPeerOrigin } from "@tabs/shared/hostClassification";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import type { SavedManualConnection } from "~/connection/manualConnections";
import {
  ConnectedPeerLinkNeedsCode,
  connectedPeerOrigins,
  linkConnectedPeerEnvironment,
} from "~/connection/peerLinkSettings";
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
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { cn } from "~/lib/utils";

/** One numbered step of the pairing flow. Plain numerals and a hairline, no badges. */
function PairingStep({
  index,
  title,
  children,
}: {
  readonly index: number;
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="space-y-2 border-t border-border/50 pt-3 first:border-t-0 first:pt-0">
      <h3
        className="flex items-baseline gap-2 text-xs text-muted-foreground"
        style={{ fontFamily: "var(--font-ui-meta, var(--font-sans))" }}
      >
        <span className="tabular-nums">{index}</span>
        <span className="font-medium text-foreground">{title}</span>
      </h3>
      <div className="space-y-3 pl-4">{children}</div>
    </section>
  );
}

const STATUS_TONE: Record<PeerLinkSummary["status"], string> = {
  reachable: "bg-success",
  unreachable: "bg-muted-foreground/35",
  expired: "bg-muted-foreground/35",
  revoked: "bg-destructive",
};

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
        <Checkbox
          checked={checked}
          disabled={disabled}
          aria-describedby={id}
          onCheckedChange={(next) => onChange(next === true)}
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

export function LinkDialog({
  onLinked,
  enabled,
  targets = [],
  linkBack = null,
  offerClientPairing = false,
}: {
  readonly onLinked: () => void;
  readonly enabled: boolean;
  readonly offerClientPairing?: boolean;
  readonly targets?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly linkBack?: {
    readonly environmentId: EnvironmentId;
    readonly urls: readonly string[];
  } | null;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [alsoLinkBack, setAlsoLinkBack] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [access, setAccess] = useState<PeerLinkAccess>("read");
  const [allowClientPairing, setAllowClientPairing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const submitting = useRef(false);
  const target = targets.find(({ environmentId }) => environmentId === selectedId);
  const manual = selectedId.length === 0;
  const origin = directPeerOrigin(url);
  const ready =
    enabled &&
    (manual ? origin !== null : target !== undefined) &&
    (!(manual || needsCode) || code.trim().length > 0);

  function close() {
    setOpen(false);
    setSelectedId("");
    setAlsoLinkBack(false);
    setNeedsCode(false);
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
        else if (!submitting.current) close();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" disabled={!enabled} />}>
        {t("Link environment")}
      </DialogTrigger>
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{t("Link environment")}</DialogTitle>
          <DialogDescription>
            {targets.length > 0 && !needsCode
              ? t("Choose a connected environment or enter an address and pairing code.")
              : t(
                  "On the other machine, get a code from Settings → Remote Machines → Linked environments. This link gives that machine no access to yours.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="space-y-3"
            aria-busy={pending}
            onSubmit={(event) => {
              event.preventDefault();
              if (submitting.current || !ready) return;
              submitting.current = true;
              setPending(true);
              setError(null);
              const invite = {
                access,
                ...(offerClientPairing && access === "operate" && allowClientPairing
                  ? { allowClientPairing }
                  : {}),
              };
              const link =
                target === undefined
                  ? linkPeerEnvironment({
                      ...invite,
                      url: origin!,
                      pairingCode: code.trim(),
                    }).then((created) => ({ link: created, linkBackFailed: false }))
                  : linkConnectedPeerEnvironment({
                      invite,
                      environmentId: target.environmentId,
                      ...(needsCode ? { pairingCode: code.trim() } : {}),
                      ...(!needsCode && alsoLinkBack && linkBack !== null ? { linkBack } : {}),
                    });
              void link
                .then(({ link: { label }, linkBackFailed }) => {
                  close();
                  onLinked();
                  toastManager.add({
                    type: linkBackFailed ? "warning" : "success",
                    title: t("Linked {label}", { label }),
                    ...(linkBackFailed
                      ? { description: t("The other machine could not link back.") }
                      : {}),
                  });
                })
                .catch((failure: unknown) => {
                  if (failure instanceof ConnectedPeerLinkNeedsCode) setNeedsCode(true);
                  setError(t(errorMessage(failure)));
                })
                .finally(() => {
                  submitting.current = false;
                  setPending(false);
                });
            }}
          >
            <PairingStep index={1} title={t("Choose the environment")}>
              {(targets.length > 0 || !manual) && (
                <div className="space-y-1.5">
                  <label className="text-sm font-medium" id={`${id}-environment`}>
                    {t("Environment")}
                  </label>
                  <Select
                    value={selectedId}
                    disabled={pending}
                    onValueChange={(next) => {
                      setSelectedId(next ?? "");
                      setAlsoLinkBack(false);
                      setNeedsCode(false);
                      setCode("");
                      setError(null);
                    }}
                  >
                    <SelectTrigger aria-labelledby={`${id}-environment`}>
                      {target?.label ??
                        (manual
                          ? t("Enter address and pairing code")
                          : t("Disconnected environment"))}
                    </SelectTrigger>
                    <SelectPopup>
                      {targets.map(({ environmentId, label }) => (
                        <SelectItem key={environmentId} value={environmentId}>
                          {label}
                        </SelectItem>
                      ))}
                      <SelectItem value="">{t("Enter address and pairing code")}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              )}
              {manual && (
                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor={`${id}-url`}>
                    {t("Environment address")}
                  </label>
                  <Input
                    id={`${id}-url`}
                    aria-describedby={`${id}-url-hint`}
                    required
                    placeholder="https://example.ts.net"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    disabled={pending}
                  />
                  <p className="text-xs text-muted-foreground" id={`${id}-url-hint`}>
                    {t(
                      "Use the other machine’s HTTPS address without a path. HTTP works only on loopback.",
                    )}
                  </p>
                </div>
              )}
            </PairingStep>
            {(manual || needsCode) && (
              <PairingStep index={2} title={t("Approve with the pairing code")}>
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
              </PairingStep>
            )}
            <PairingStep index={manual || needsCode ? 3 : 2} title={t("Set access")}>
              <AccessPicker value={access} onChange={setAccess} disabled={pending} />
              <p className="text-xs text-muted-foreground">
                {access === "operate"
                  ? t(
                      "Start and control new threads on the other machine. Existing threads it shares with you are read-only.",
                    )
                  : t("Read only the threads the other machine shares with you.")}
              </p>
              {offerClientPairing && access === "operate" && (
                <ClientPairingOption
                  checked={allowClientPairing}
                  disabled={pending}
                  onChange={setAllowClientPairing}
                />
              )}
              {target && linkBack && !needsCode && (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={alsoLinkBack}
                    disabled={pending}
                    onCheckedChange={(next) => setAlsoLinkBack(next === true)}
                  />
                  {t("Also let {label} link back with this access", { label: target.label })}
                </label>
              )}
            </PairingStep>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter variant="bare">
              <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
                {t("Cancel")}
              </DialogClose>
              <Button type="submit" disabled={pending || !ready}>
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
            <PairingStep index={1} title={t("Choose what it can do")}>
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
            </PairingStep>
            {invite && (
              <PairingStep index={2} title={t("Enter the code on the other environment")}>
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
              </PairingStep>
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

export function LinkedEnvironmentsSettings({
  connections,
}: {
  readonly connections: readonly SavedManualConnection[];
}) {
  const t = useT();
  const config = useServerConfig();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const supported = config?.environment.capabilities.peerLinks === true;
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

  const targets = connections.flatMap(({ environmentId, kind }) => {
    const remote = remotes.get(environmentId);
    if (
      kind === "relay" ||
      remote?.environment.environmentId !== environmentId ||
      !remote.environment.capabilities.peerLinks ||
      !remote.settings.linkedEnvironmentsEnabled ||
      data?.links.some((link) => link.environmentId === environmentId)
    )
      return [];
    return [remote.environment];
  });
  const urls = connectedPeerOrigins(
    (config.directEndpoints ?? []).map(({ httpBaseUrl }) => httpBaseUrl),
  );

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
              offerClientPairing
              targets={targets}
              linkBack={
                urls.length > 0 ? { environmentId: config.environment.environmentId, urls } : null
              }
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
        <p className="px-4 py-4 text-xs text-muted-foreground sm:px-5" role="status">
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
        <div
          key={link.environmentId}
          data-slot="linked-environment-row"
          className="flex items-center gap-3 border-t border-border/50 px-4 py-3 first:border-t-0 sm:px-5"
        >
          <span
            role="img"
            aria-label={t(LINK_STATUS[link.status])}
            className={cn("size-2 shrink-0 rounded-full", STATUS_TONE[link.status])}
          />
          <div className="min-w-0 flex-1">
            <div
              className="truncate text-[13px] font-medium text-foreground"
              style={{ fontFamily: "var(--font-row, var(--font-sans))" }}
            >
              {link.label}
            </div>
            <div
              className="truncate text-[11px] text-muted-foreground/80"
              style={{ fontFamily: "var(--font-supporting, var(--font-sans))" }}
            >
              {[
                t(ACCESS_LABELS[link.access]),
                ...(link.allowClientPairing ? [t("Desktop client pairing")] : []),
                t(LINK_STATUS[link.status]),
                link.urls.join(", "),
              ].join(" · ")}
            </div>
          </div>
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
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busy !== null}
                    aria-label={t("More actions for {label}", { label: link.label })}
                  />
                }
              >
                <EllipsisIcon className="size-3.5" aria-hidden="true" />
              </MenuTrigger>
              <MenuPopup align="end" className="min-w-36">
                <MenuItem
                  variant="destructive"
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
                </MenuItem>
              </MenuPopup>
            </Menu>
          )}
        </div>
      ))}
    </SettingsSection>
  );
}
