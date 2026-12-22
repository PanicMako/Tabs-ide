import { directPeerOrigin } from "@tabs/shared/hostClassification";
import { QrCode } from "@tabs/shared/qrCode";
import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  LaptopIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  TabletIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { MotionEnter } from "~/components/ui/motion-enter";
import { SegmentedControl } from "~/components/ui/segmented-control";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { openLinkedThread } from "~/connection/peerLinks";
import { closeSettingsLayer } from "~/lib/settingsLayerStore";
import { LinkDialog } from "../LinkedEnvironmentsSettings";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { formatCountdown, secondsUntil } from "../remoteAccess.logic";
import { metaFont, monoFont, rowFont, supportingFont } from "./fonts";
import { Hint } from "./Hint";
import {
  ACCESS_LEVEL_COPY,
  deviceDisplayName,
  isPhoneLevel,
  phoneAccessLabel,
  type ClientSession,
  type FreshPairing,
  type HostAccess,
  type HostAccessLevel,
  type PairingLink,
} from "./useHostAccess";

/** Seconds left before an ISO expiry, ticking once a second while it is on screen. */
function useSecondsLeft(expiresAt: string | null) {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks the visible countdown while a code is on screen
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return expiresAt ? secondsUntil(expiresAt, now) : 0;
}

function Kicker({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70",
        className,
      )}
      style={metaFont}
    >
      {children}
    </div>
  );
}

export function ToneDot({ tone }: { tone: "ok" | "warn" | "checking" | "off" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        tone === "ok" && "bg-success",
        tone === "warn" && "bg-warning",
        tone === "checking" && "bg-muted-foreground/40",
        tone === "off" && "bg-foreground/25",
      )}
    />
  );
}

export function CopyButton({
  text,
  label,
  variant = "outline",
  size = "sm",
  icon = true,
}: {
  text: string;
  label: string;
  variant?: "outline" | "ghost" | "default";
  size?: "sm" | "xs";
  icon?: boolean;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1_500,
    onError: () =>
      toastManager.add({
        type: "error",
        title: "Could not copy",
        description: "Try copying again.",
      }),
  });
  return (
    <Button variant={variant} size={size} onClick={() => copyToClipboard(text, undefined)}>
      {icon ? (
        isCopied ? (
          <CheckIcon className="size-3.5" aria-hidden="true" />
        ) : (
          <CopyIcon className="size-3.5" aria-hidden="true" />
        )
      ) : null}
      {isCopied ? "Copied" : label}
    </Button>
  );
}

function QrImage({ value, className }: { value: string; className?: string }) {
  const cells = useMemo(() => {
    const qr = QrCode.encodeText(value, QrCode.Ecc.MEDIUM);
    const path: string[] = [];
    for (let y = 0; y < qr.size; y += 1)
      for (let x = 0; x < qr.size; x += 1)
        if (qr.getModule(x, y)) path.push(`M${x + 4},${y + 4}h1v1h-1z`);
    return { size: qr.size + 8, path: path.join("") };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label="Pairing link QR code"
      viewBox={`0 0 ${cells.size} ${cells.size}`}
      shapeRendering="crispEdges"
      className={cn("size-40 shrink-0 rounded-[var(--radius-tile)] bg-white", className)}
    >
      <path d={cells.path} fill="#111" />
    </svg>
  );
}

function deviceIcon(client: ClientSession["client"]) {
  const className = "size-4";
  if (client.deviceType === "mobile") return <SmartphoneIcon className={className} />;
  if (client.deviceType === "tablet") return <TabletIcon className={className} />;
  return <LaptopIcon className={className} />;
}

export function AccessLevelPicker({
  value,
  onChange,
  isDesktop,
  disabled,
}: {
  value: HostAccessLevel;
  onChange: (level: HostAccessLevel) => void;
  isDesktop: boolean;
  disabled?: boolean;
}) {
  if (isPhoneLevel(value)) {
    return (
      <div className="space-y-2">
        <Kicker>Phone access</Kicker>
        <SegmentedControl
          size="sm"
          aria-label="Phone access"
          value={value}
          onValueChange={onChange}
          options={[
            {
              value: "phone-shared",
              label: ACCESS_LEVEL_COPY["phone-shared"].label,
              disabled: Boolean(disabled),
            },
            {
              value: "phone-all",
              label: ACCESS_LEVEL_COPY["phone-all"].label,
              disabled: Boolean(disabled),
            },
          ]}
        />
        <Hint className="max-w-md">{ACCESS_LEVEL_COPY[value].description}</Hint>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Kicker>The new device can</Kicker>
        <SegmentedControl<HostAccessLevel>
          size="sm"
          itemClassName="min-w-0 px-2"
          aria-label="What the new device can do"
          value={value}
          onValueChange={(next) => {
            if (!disabled) onChange(next);
          }}
          options={[
            {
              value: "standard",
              label: ACCESS_LEVEL_COPY.standard.short,
              disabled: Boolean(disabled),
            },
            {
              value: "settings",
              label: ACCESS_LEVEL_COPY.settings.short,
              disabled: !isDesktop || disabled === true,
              ...(isDesktop
                ? {}
                : { title: "Open Tabs on the desktop app to make this kind of code." }),
            },
            {
              value: "peer-management",
              label: ACCESS_LEVEL_COPY["peer-management"].short,
              disabled: !isDesktop || disabled === true,
            },
          ]}
        />
      </div>
      <Hint className="max-w-md">
        {ACCESS_LEVEL_COPY[value].description}
        {!isDesktop ? " Full access codes are made in the desktop app." : ""}
      </Hint>
    </div>
  );
}

function ExpiryLine({ expiresAt }: { expiresAt: string }) {
  const left = useSecondsLeft(expiresAt);
  return (
    <span className="text-[11px] tabular-nums text-muted-foreground" style={metaFont}>
      {left > 0 ? `Works once, for ${formatCountdown(left)} more` : "Expired"}
    </span>
  );
}

function PairingCredential({ fresh }: { fresh: FreshPairing }) {
  const left = useSecondsLeft(fresh.expiresAt);
  return (
    <div className="space-y-2">
      <Kicker>Pairing code</Kicker>
      <div className="flex flex-wrap items-center gap-2">
        <code
          className={cn(
            "break-all rounded-control border bg-secondary px-3 py-1.5 text-foreground",
            "text-[13px]",
            left === 0 && "opacity-40",
          )}
          style={monoFont}
        >
          {fresh.credential}
        </code>
        {left > 0 ? <CopyButton text={fresh.credential} label="Copy code" /> : null}
      </div>
      <ExpiryLine expiresAt={fresh.expiresAt} />
    </div>
  );
}

/** The real one-time code, link and QR for the chosen address, plus the button that makes them. */
export function PairingPanel({ host, level }: { host: HostAccess; level: HostAccessLevel }) {
  const { fresh, creating, chosen } = host;
  const phone = isPhoneLevel(level);
  const duplicateId = useId();
  const [deviceName, setDeviceName] = useState(level === "phone-all" ? "T3 Code Mobile" : "Phone");
  const phoneName = deviceName.trim();
  const matchesName = (label?: string) => label?.trim().toLowerCase() === phoneName.toLowerCase();
  const duplicate =
    phone &&
    (host.others.some((client) => matchesName(client.client.label)) ||
      host.links.some(
        (link) => matchesName(link.label) && Date.parse(link.expiresAt) > Date.now(),
      ));
  const needsSecureAddress =
    chosen !== null &&
    ((level === "peer-management" && directPeerOrigin(chosen) === null) ||
      (phone && !chosen.startsWith("https://")));
  const left = useSecondsLeft(fresh?.expiresAt ?? null);
  const live = fresh && fresh.level === level && !needsSecureAddress ? fresh : null;
  const expired = live ? left === 0 : false;
  const makeLabel = live
    ? expired
      ? "Make a new code"
      : "Make another"
    : phone
      ? "Make phone QR code"
      : "Make a pairing code";

  const make = (
    <Button
      variant={live && !expired ? "outline" : "default"}
      size="sm"
      disabled={
        !chosen ||
        needsSecureAddress ||
        creating !== null ||
        host.serveBusy ||
        (phone && (!phoneName || duplicate || !host.loaded || !!host.loadError))
      }
      aria-busy={creating === level}
      onClick={() => void host.createPairing(level, phone ? phoneName : undefined)}
    >
      {creating === level ? (
        <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
      ) : live ? (
        <RefreshCwIcon className="size-3.5" aria-hidden="true" />
      ) : (
        <KeyRoundIcon className="size-3.5" aria-hidden="true" />
      )}
      {creating === level ? "Making code" : makeLabel}
    </Button>
  );

  return (
    <div className="space-y-4">
      {!chosen ? (
        <Hint>
          There is no address to pair with yet. Start Tabs on your network or Tailscale first.
        </Hint>
      ) : null}
      {needsSecureAddress ? (
        <Hint>
          {phone
            ? "Phone pairing needs HTTPS. Enable private access and choose Tailscale."
            : "Choose an HTTPS or loopback address to make this code."}
        </Hint>
      ) : null}
      {phone && !needsSecureAddress && (!live || expired) ? (
        <div className="space-y-2 text-xs" style={rowFont}>
          <label className="block space-y-2">
            Phone name
            <Input
              nativeInput
              required
              value={deviceName}
              disabled={creating !== null}
              maxLength={60}
              onChange={(event) => setDeviceName(event.currentTarget.value)}
              aria-invalid={duplicate}
              aria-describedby={duplicate ? duplicateId : undefined}
            />
          </label>
          {duplicate ? (
            <span id={duplicateId} className="block text-destructive-foreground" role="alert">
              Use a different name so you can tell the devices apart.
            </span>
          ) : null}
        </div>
      ) : null}
      {live ? (
        <MotionEnter key={live.id} className="space-y-4">
          <div
            className={cn(
              "flex flex-col gap-5",
              live.url && "@[440px]/pair:flex-row @[440px]/pair:items-start",
              expired && "opacity-60",
            )}
          >
            {live.url && !expired ? (
              <div className={cn("transition-opacity", expired && "opacity-30")}>
                <QrImage value={live.url} />
              </div>
            ) : null}
            <div className="min-w-0 flex-1 space-y-4">
              {!expired && <PairingCredential fresh={live} />}
              {live.url && left > 0 ? (
                <div className="space-y-1.5">
                  <Kicker>Pairing link</Kicker>
                  <p
                    className="break-all text-[11px] leading-relaxed text-muted-foreground"
                    style={monoFont}
                  >
                    {live.url}
                  </p>
                  <CopyButton text={live.url} label="Copy link" />
                </div>
              ) : null}
              {left > 0 ? (
                <Hint className="max-w-md">
                  {live.level === "phone-shared"
                    ? "Scan with your phone’s camera and open the link in your browser. Bookmark the shared threads page. In Tabs, open a thread’s menu and choose Share with device."
                    : live.level === "phone-all"
                      ? "In T3 Code Mobile, choose Connect locally instead or open Environments → Add environment. Scan this QR code in the app or enter the address and code. Direct pairing is experimental."
                      : live.url
                        ? "On the other device, scan the QR code or paste the link into Add a machine. If you have the details separately, choose Enter an address and code."
                        : `On the other desktop, choose Add a machine, then Enter an address and code. Enter ${live.address}, paste the code, and choose ${live.level === "peer-management" ? "Request linked-environment access" : "Request settings access"}.`}
                </Hint>
              ) : (
                <Hint>This code expired. Codes work once and last a few minutes.</Hint>
              )}
            </div>
          </div>
        </MotionEnter>
      ) : null}
      {phone && live && !expired ? (
        <Button
          size="sm"
          variant="outline"
          disabled={host.revoking.has(live.id)}
          onClick={() => void host.revokeLink(live.id)}
        >
          Cancel phone code
        </Button>
      ) : (
        make
      )}
    </div>
  );
}

export function WaitingLinks({ host }: { host: HostAccess }) {
  const { links } = host;
  if (links.length === 0) return null;
  return (
    <div className="space-y-1">
      <Kicker>Waiting to be used</Kicker>
      <ul className="divide-y divide-border/60">
        {links.map((link) => (
          <WaitingLink
            key={link.id}
            link={link}
            revoking={host.revoking.has(link.id)}
            onRevoke={() => void host.revokeLink(link.id)}
          />
        ))}
      </ul>
    </div>
  );
}

function WaitingLink({
  link,
  onRevoke,
  revoking,
}: {
  link: PairingLink;
  onRevoke: () => void;
  revoking: boolean;
}) {
  const left = useSecondsLeft(link.expiresAt);
  const access = phoneAccessLabel(link.scopes);
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-[13px] text-foreground" style={rowFont}>
          {link.label ?? "Pairing link"}
        </div>
        <div className="text-[11px] text-muted-foreground" style={supportingFont}>
          {access && `${access} · `}Made {formatRelativeTimeLabel(link.createdAt)}
          {left > 0 ? ` · ${formatCountdown(left)} left` : " · expired"}
        </div>
      </div>
      <Button
        variant="ghost"
        size="xs"
        aria-label="Revoke this link"
        disabled={revoking}
        onClick={onRevoke}
      >
        <XIcon className="size-3.5" aria-hidden="true" />
        Revoke
      </Button>
    </li>
  );
}

function deviceMeta(client: ClientSession) {
  const { detail } = deviceDisplayName(client.client);
  return [
    phoneAccessLabel(client.scopes),
    detail,
    client.connected
      ? "Connected now"
      : client.lastConnectedAt
        ? `Last seen ${formatRelativeTimeLabel(client.lastConnectedAt)}`
        : `Paired ${formatRelativeTimeLabel(client.issuedAt)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function DeviceRow({ client, host }: { client: ClientSession; host: HostAccess }) {
  const { name } = deviceDisplayName(client.client);
  const body = (
    <>
      <span className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-tile)] border bg-secondary text-muted-foreground">
        {deviceIcon(client.client)}
      </span>
      <div className="min-w-0 flex-1 text-left leading-tight">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13.5px] text-foreground" style={rowFont}>
            {name}
          </span>
          {client.current ? (
            <span
              className="shrink-0 rounded-small border px-1.5 text-[10px] text-muted-foreground"
              style={metaFont}
            >
              This device
            </span>
          ) : null}
        </div>
        <div
          className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground"
          style={supportingFont}
        >
          <ToneDot tone={client.connected ? "ok" : "off"} />
          <span className="min-w-0 truncate">{deviceMeta(client)}</span>
        </div>
      </div>
    </>
  );
  return (
    <li className="flex items-center gap-3 py-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">{body}</div>
      {client.current ? null : (
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Sign ${name} out`}
          disabled={host.revoking.has(client.sessionId)}
          onClick={() => void host.revokeClient(client)}
        >
          Sign out
        </Button>
      )}
    </li>
  );
}

export function SignOutOthers({ host }: { host: HostAccess }) {
  if (host.others.length < 2) return null;
  return (
    <Button variant="ghost" size="xs" onClick={() => void host.revokeOthers()}>
      Sign out all others
    </Button>
  );
}

function DeviceEmpty({ host }: { host: HostAccess }) {
  if (host.loadError) {
    return (
      <div className="flex flex-wrap items-center gap-3 py-3">
        <p role="alert" className="min-w-0 wrap-anywhere text-xs text-destructive">
          {host.loadError}
        </p>
        <Button variant="outline" size="xs" onClick={() => void host.refresh()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!host.loaded) {
    return (
      <div role="status" aria-label="Loading paired devices" className="space-y-3 py-3">
        {[0, 1].map((row) => (
          <div key={row} className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-[var(--radius-tile)]" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3 w-40 max-w-full" />
              <Skeleton className="h-2.5 w-56 max-w-full" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <p className="py-3 text-xs text-muted-foreground" style={supportingFont}>
      Nothing is paired yet. Make a pairing code and enter it on the other device.
    </p>
  );
}

export function DeviceList({ host }: { host: HostAccess }) {
  if (host.clients.length === 0) return <DeviceEmpty host={host} />;
  return (
    <ul className="divide-y divide-border/60">
      {host.clients.map((client) => (
        <DeviceRow key={client.sessionId} client={client} host={host} />
      ))}
    </ul>
  );
}

const LINK_TONE = {
  reachable: "ok",
  unreachable: "off",
  expired: "off",
  revoked: "warn",
} as const;
const LINK_STATUS = {
  reachable: "Reachable",
  unreachable: "Unreachable",
  expired: "Expired",
  revoked: "Access revoked",
} as const;

/** Real linked environments (other Tabs servers paired with this one), their invite and unlink. */
export function LinkedEnvironments({ host }: { host: HostAccess }) {
  if (!host.linkedSupported) {
    return <Hint>This server does not support linking to other environments.</Hint>;
  }
  const { linked, invite } = host;
  const canManage = linked?.canManage === true;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-md space-y-0.5">
          <div className="text-[13.5px] text-foreground" style={rowFont}>
            Allow linked environments
          </div>
          <Hint>
            Links work in one direction. Linking to another machine keeps your threads private. Use
            Share with device on a thread to give a linked machine read access.
          </Hint>
        </div>
        <Switch
          checked={host.linkedEnabled}
          onCheckedChange={host.setLinkedEnabled}
          aria-label="Allow linked environments"
        />
      </div>
      {host.linkedError ? (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-xs text-destructive">
            {host.linkedError}
          </p>
          <Button variant="outline" size="xs" onClick={() => void host.refreshLinked()}>
            Retry
          </Button>
        </div>
      ) : !linked ? (
        <p role="status" className="text-xs text-muted-foreground">
          Loading linked environments…
        </p>
      ) : linked.links.length === 0 ? (
        <Hint>
          No linked environments yet. Enter a code from another machine to access it, or create a
          code here to let a machine access this one.
        </Hint>
      ) : (
        <ul className="divide-y divide-border/60">
          {linked.links.map((link) => (
            <li key={link.environmentId} className="flex items-center gap-3 py-3">
              <ToneDot tone={LINK_TONE[link.status]} />
              <div className="min-w-0 flex-1 leading-tight">
                <div className="truncate text-[13.5px] text-foreground" style={rowFont}>
                  {link.label}
                </div>
                <div className="truncate text-[11px] text-muted-foreground" style={supportingFont}>
                  {[
                    link.access === "operate" ? "Run new threads" : "Read shared threads",
                    ...(link.allowClientPairing ? ["Desktop client pairing"] : []),
                    LINK_STATUS[link.status],
                    link.urls.join(", "),
                  ].join(" · ")}
                </div>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={
                  !host.linkedEnabled || link.status === "expired" || link.status === "revoked"
                }
                aria-label={`View threads on ${link.label}`}
                onClick={() => {
                  closeSettingsLayer();
                  openLinkedThread({ environmentId: link.environmentId });
                }}
              >
                Threads
              </Button>
              {canManage ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={host.linkedBusy !== null}
                  aria-label={`Unlink ${link.label}`}
                  onClick={() => void host.unlink(link)}
                >
                  {host.linkedBusy === link.environmentId ? "Unlinking…" : "Unlink"}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canManage ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <LinkDialog enabled={host.linkedEnabled} onLinked={() => void host.refreshLinked()} />
            <Button
              variant="outline"
              size="sm"
              disabled={!host.linkedEnabled || host.inviting}
              onClick={() => void host.createInvite("read", false)}
            >
              {host.inviting ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <KeyRoundIcon className="size-3.5" aria-hidden="true" />
              )}
              Code to read shared threads
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!host.linkedEnabled || host.inviting}
              onClick={() => void host.createInvite("operate", false)}
            >
              Code to run new threads
            </Button>
          </div>
          {invite ? <LinkedInviteView host={host} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function LinkedInviteView({ host }: { host: HostAccess }) {
  const { invite } = host;
  const left = useSecondsLeft(invite?.expiresAt ?? null);
  if (!invite) return null;
  const address = host.chosen && directPeerOrigin(host.chosen);
  return (
    <MotionEnter key={invite.credential} className="space-y-2">
      <Kicker>
        Code for another Tabs server ·{" "}
        {invite.access === "operate" ? "can run new threads" : "can read shared threads"}
      </Kicker>
      <Hint>
        On the other machine, choose Link environment. Enter{" "}
        {address ?? "this machine’s HTTPS address"} and the code below. Choose{" "}
        {invite.access === "operate" ? "Run and answer threads" : "Read threads"}.
      </Hint>
      <div className="flex flex-wrap items-center gap-2">
        <code
          className={cn(
            "break-all rounded-control border bg-secondary px-3 py-1.5 text-[13px]",
            left === 0 && "opacity-40",
          )}
          style={monoFont}
        >
          {invite.credential}
        </code>
        {left > 0 ? <CopyButton text={invite.credential} label="Copy code" /> : null}
        <Button variant="ghost" size="xs" onClick={host.clearInvite}>
          Done
        </Button>
      </div>
      <span className="text-[11px] tabular-nums text-muted-foreground" style={metaFont}>
        {left > 0 ? `Works once, for ${formatCountdown(left)} more` : "Expired"}
      </span>
    </MotionEnter>
  );
}
