import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { Button } from "~/components/ui/button";
import { Details, Summary } from "~/components/ui/disclosure";
import { MotionEnter } from "~/components/ui/motion-enter";
import { SegmentedControl } from "~/components/ui/segmented-control";
import { cn } from "~/lib/utils";
import { metaFont, monoFont, rowFont, sectionFont } from "./fonts";
import { Hint } from "./Hint";
import {
  AccessLevelPicker,
  CopyButton,
  DeviceList,
  PairingPanel,
  SignOutOthers,
  ToneDot,
  WaitingLinks,
  LinkedEnvironments,
} from "./hostParts";
import {
  endpointHost,
  endpointLabel,
  isPhoneLevel,
  useHostAccess,
  type HostAccess,
  type HostAccessLevel,
} from "./useHostAccess";

type RingId = "lan" | "tailnet" | "internet";
type RingState = "on" | "off" | "checking";

const RINGS: ReadonlyArray<{ id: RingId; label: string; r: number }> = [
  { id: "lan", label: "This network", r: 82 },
  { id: "tailnet", label: "Your Tailscale network", r: 116 },
  { id: "internet", label: "The internet", r: 150 },
];
const RING_WORD: Record<RingState, string> = { on: "On", off: "Off", checking: "Checking" };

interface RingInfo {
  readonly state: RingState;
  readonly address: string | null;
  readonly note: string;
}

/** What each ring means right now, read straight from the real addresses and Tailscale status. */
function ringInfo(host: HostAccess, id: RingId): RingInfo {
  if (id === "internet") {
    return {
      state: "off",
      address: null,
      note: "Tabs never opens this Mac to the open internet. To reach it from anywhere, use Tailscale.",
    };
  }
  const endpoint = host.endpoints.find((entry) => entry.kind === id);
  if (endpoint) {
    return {
      state: "on",
      address: endpoint.httpBaseUrl,
      note:
        id === "lan"
          ? "Devices on the same Wi-Fi or cable can connect."
          : "Works from anywhere you are signed in to Tailscale. Private and encrypted.",
    };
  }
  if (id === "lan") {
    return {
      state: "off",
      address: null,
      note: "This Mac is not sharing on your network. Start Tabs on your network to use this ring.",
    };
  }
  const t = host.tailscale;
  if (!host.isDesktop) {
    return {
      state: "off",
      address: null,
      note: "This server has no Tailscale address. Tailscale status is shown in the desktop app.",
    };
  }
  if (!t) return { state: "checking", address: null, note: "Checking Tailscale." };
  return {
    state: "off",
    address: null,
    note: !t.available
      ? "Tailscale is not installed on this Mac. It adds a private address that works anywhere."
      : !t.running
        ? "Tailscale is installed but turned off. Turn it on, then check again."
        : "Tailscale is running. Enable private access to give Tabs a secure address for this session.",
  };
}

function ringSummary(host: HostAccess) {
  return RINGS.map((ring) => {
    const info = ringInfo(host, ring.id);
    return `${ring.label}: ${info.state === "on" ? "on" : info.state === "checking" ? "checking" : "off"}`;
  }).join(". ");
}

/** Settings, Remote Machines, This Mac: how far this Mac reaches, who may pair, who is paired. */
export function ThisMacAccess({ initialPhone = false }: { initialPhone?: boolean }) {
  const [selected, setSelected] = useState<RingId | null>(null);
  const [requestedLevel, setLevel] = useState<HostAccessLevel>(
    initialPhone ? "phone-shared" : "standard",
  );
  const scope = useId();
  const host = useHostAccess();
  const level = host.isDesktop ? requestedLevel : "standard";
  const phone = isPhoneLevel(level);
  const chosenEndpoint = host.endpoints.find((e) => e.httpBaseUrl === host.chosen);
  const chosenKind = chosenEndpoint?.kind;
  const focus: RingId =
    selected ??
    (chosenKind === "tailnet"
      ? "tailnet"
      : chosenKind === "lan"
        ? "lan"
        : host.endpoints.length
          ? "lan"
          : "tailnet");
  const states = Object.fromEntries(
    RINGS.map((ring) => [ring.id, ringInfo(host, ring.id)]),
  ) as Record<RingId, RingInfo>;
  const info = states[focus];
  const focusRing = RINGS.find((r) => r.id === focus)!;
  const focusEndpoint = host.endpoints.find((e) => e.kind === focus);
  const usedForPairing = focusEndpoint?.httpBaseUrl === host.chosen;
  const tailscaleAction = focus === "tailnet" ? host.reach.action : null;
  const canRecheck =
    focus === "tailnet" && host.isDesktop && !info.address && info.state !== "checking";

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const index = RINGS.findIndex((r) => r.id === focus);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? RINGS.length - 1
          : (index + step + RINGS.length) % RINGS.length;
    const target = RINGS[next]!;
    setSelected(target.id);
    document.getElementById(`${scope}-tab-${target.id}`)?.focus();
  };

  return (
    <div className="flex flex-col gap-8" data-slot="host-access-page">
      {host.confirmDialog}
      <div className="@container">
        <div className="grid gap-10 @[760px]:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <div className="space-y-5">
            <svg
              viewBox="0 0 320 320"
              role="img"
              aria-label={`How far this Mac reaches. ${ringSummary(host)}.`}
              className="w-full max-w-[340px] text-foreground"
              fill="none"
              strokeLinecap="round"
            >
              {RINGS.map((ring) => {
                const state = states[ring.id].state;
                const lit = state === "on";
                const isFocus = focus === ring.id;
                return (
                  <g key={ring.id} className="cursor-pointer" onClick={() => setSelected(ring.id)}>
                    <circle
                      cx="160"
                      cy="160"
                      r={ring.r}
                      stroke="currentColor"
                      strokeWidth={isFocus ? 1.75 : 1.25}
                      strokeOpacity={lit ? 0.9 : state === "checking" ? 0.4 : 0.25}
                      strokeDasharray={lit ? undefined : "3 5"}
                      className="transition-[stroke-opacity,stroke-width] duration-200 motion-reduce:transition-none"
                    />
                    <circle cx="160" cy="160" r={ring.r} stroke="transparent" strokeWidth="26" />
                    <text
                      x="160"
                      y={160 - ring.r + 4}
                      textAnchor="middle"
                      fontSize="9.5"
                      fill="currentColor"
                      fillOpacity={isFocus || lit ? 0.9 : 0.5}
                      stroke="none"
                      style={{ fontFamily: "var(--font-ui-meta, var(--font-sans))" }}
                    >
                      <tspan stroke="var(--background)" strokeWidth="6" paintOrder="stroke">
                        {ring.label}
                      </tspan>
                    </text>
                  </g>
                );
              })}
              <circle
                cx="160"
                cy="160"
                r="42"
                stroke="currentColor"
                strokeWidth="1.5"
                className="fill-card"
              />
              <rect
                x="140"
                y="144"
                width="40"
                height="26"
                rx="2"
                stroke="currentColor"
                strokeWidth="1.25"
              />
              <path d="M134 176h52" stroke="currentColor" strokeWidth="1.25" />
              <text
                x="160"
                y="196"
                textAnchor="middle"
                fontSize="9"
                fill="currentColor"
                stroke="none"
                style={{ fontFamily: "var(--font-ui-meta, var(--font-sans))" }}
              >
                This Mac
              </text>
            </svg>

            <div
              className="flex flex-wrap gap-x-5 gap-y-1 border-b"
              role="tablist"
              aria-label="Where this Mac can be reached"
            >
              {RINGS.map((ring) => {
                const active = focus === ring.id;
                const state = states[ring.id].state;
                return (
                  <button
                    key={ring.id}
                    id={`${scope}-tab-${ring.id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={`${scope}-panel`}
                    tabIndex={active ? 0 : -1}
                    onClick={() => setSelected(ring.id)}
                    onKeyDown={onTabKey}
                    className={cn(
                      "relative -mb-px flex items-center gap-1.5 pb-2 text-xs outline-none transition-colors focus-visible:text-foreground focus-visible:underline focus-visible:underline-offset-4",
                      active
                        ? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-current"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    style={metaFont}
                  >
                    <ToneDot tone={state === "on" ? "ok" : state} />
                    {ring.label}
                  </button>
                );
              })}
            </div>

            <MotionEnter
              key={focus}
              id={`${scope}-panel`}
              role="tabpanel"
              aria-labelledby={`${scope}-tab-${focus}`}
              className="space-y-3"
            >
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-[17px]" style={sectionFont}>
                  {focusRing.label}
                </h2>
                <span className="text-[11px] text-muted-foreground" style={metaFont} role="status">
                  {RING_WORD[info.state]}
                </span>
              </div>
              <Hint>{info.note}</Hint>
              {info.address ? (
                <div className="space-y-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <code
                      className="min-w-0 flex-1 truncate rounded-control border bg-secondary px-3 py-1 text-xs tabular-nums"
                      style={monoFont}
                      title={info.address}
                    >
                      {info.address}
                    </code>
                    <CopyButton text={info.address} label="Copy address" />
                  </div>
                  {usedForPairing ? (
                    <p
                      className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
                      style={metaFont}
                    >
                      <CheckIcon className="size-3.5" aria-hidden="true" />
                      Pairing codes use this address
                    </p>
                  ) : focusEndpoint ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={host.creating !== null}
                      onClick={() => host.chooseAddress(focusEndpoint.httpBaseUrl)}
                    >
                      Pair over this
                    </Button>
                  ) : null}
                </div>
              ) : tailscaleAction || canRecheck ? (
                <div className="flex flex-wrap items-center gap-2">
                  {tailscaleAction ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={host.tailscaleChecking && tailscaleAction.label === "Check again"}
                      onClick={tailscaleAction.run}
                    >
                      {host.tailscaleChecking && tailscaleAction.label === "Check again" ? (
                        <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : null}
                      {tailscaleAction.label}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={host.tailscaleChecking}
                      onClick={host.recheckTailscale}
                    >
                      {host.tailscaleChecking ? (
                        <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : null}
                      Check again
                    </Button>
                  )}
                </div>
              ) : null}
              {focus === "tailnet" && host.tailscale?.running && host.tailscale.magicDnsName ? (
                <Hint>
                  This Mac on your Tailscale network:{" "}
                  <span style={monoFont}>{host.tailscale.magicDnsName}</span>
                </Hint>
              ) : null}
            </MotionEnter>
          </div>

          <div className="space-y-10">
            <section className="@container/pair space-y-4" aria-labelledby={`${scope}-pair`}>
              <div className="space-y-1">
                <h2 id={`${scope}-pair`} className="text-[17px]" style={sectionFont}>
                  {phone ? "Pair a phone" : "Pair a device"}
                </h2>
                <Hint>
                  Pairing grants access to this machine only. Other computers stay separate.
                </Hint>
              </div>
              {host.isDesktop ? (
                <SegmentedControl
                  aria-label="Device to pair"
                  value={phone ? "phone" : "computer"}
                  onValueChange={(device) => {
                    if ((device === "phone") !== phone) {
                      setLevel(device === "phone" ? "phone-shared" : "standard");
                    }
                  }}
                  options={[
                    { value: "computer", label: "Computer", disabled: host.creating !== null },
                    { value: "phone", label: "Phone", disabled: host.creating !== null },
                  ]}
                />
              ) : null}
              {phone || host.chosen ? (
                <AccessLevelPicker
                  value={level}
                  onChange={setLevel}
                  isDesktop={host.isDesktop}
                  disabled={host.creating !== null}
                />
              ) : null}
              {host.canManageServe || host.tailscale?.serve?.enabled ? (
                <div className="space-y-2 border-t pt-3">
                  <Hint>
                    Private access uses Tailscale HTTPS on port 13773 until you quit Tabs. Devices
                    allowed by your tailnet can see the sign-in page and basic machine information.
                    Each device still needs its own pairing code.
                  </Hint>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={host.serveBusy || host.creating !== null}
                    aria-busy={host.serveBusy}
                    onClick={() => host.setServeEnabled(!host.tailscale?.serve?.enabled)}
                  >
                    {host.serveBusy ? (
                      <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : null}
                    {host.tailscale?.serve?.enabled
                      ? "Turn off private access"
                      : "Enable private access"}
                  </Button>
                  {host.serveError ? (
                    <Hint role="alert" tone="error">
                      {host.serveError}
                    </Hint>
                  ) : null}
                </div>
              ) : null}
              {host.chosen ? (
                <>
                  <PairAddress host={host} />
                  <PairingPanel key={level} host={host} level={level} />
                </>
              ) : !host.canManageServe ? (
                <div className="space-y-2 border-t pt-3">
                  <div className="text-[14px] text-foreground" style={rowFont}>
                    {host.reach.title}
                  </div>
                  <Hint className="max-w-md">{host.reach.detail}</Hint>
                  {host.reach.action ? (
                    <Button size="sm" variant="outline" onClick={host.reach.action.run}>
                      {host.reach.action.label}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <WaitingLinks host={host} />
            </section>

            <section className="space-y-1" aria-labelledby={`${scope}-devices`}>
              <div className="flex min-h-8 items-center justify-between gap-3 border-b pb-2">
                <h2 id={`${scope}-devices`} className="text-[15px]" style={rowFont}>
                  Paired devices
                  {host.clients.length > 0 ? (
                    <span className="ml-2 text-xs tabular-nums text-muted-foreground">
                      {host.clients.length}
                    </span>
                  ) : null}
                </h2>
                <SignOutOthers host={host} />
              </div>
              <DeviceList host={host} />
            </section>
          </div>
        </div>
      </div>
      <LinkedFooter host={host} />
    </div>
  );
}

/** Says which address the next pairing code is for, and lets you switch when there are several. */
function PairAddress({ host }: { host: HostAccess }) {
  const current = host.endpoints.find((e) => e.httpBaseUrl === host.chosen);
  if (!current) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs text-muted-foreground" style={metaFont}>
          Pair over
        </span>
        {host.endpoints.length > 1 ? (
          <SegmentedControl<string>
            size="sm"
            aria-label="Address the pairing code uses"
            value={current.httpBaseUrl}
            onValueChange={(value) => {
              if (host.creating === null) host.chooseAddress(value);
            }}
            options={host.endpoints.map((entry) => ({
              value: entry.httpBaseUrl,
              label: endpointLabel(entry),
            }))}
          />
        ) : (
          <span className="text-xs text-foreground" style={rowFont}>
            {endpointLabel(current)}
          </span>
        )}
      </div>
      <p
        className="truncate text-[11px] tabular-nums text-muted-foreground"
        style={monoFont}
        title={current.httpBaseUrl}
      >
        {endpointHost(current.httpBaseUrl)}
      </p>
    </div>
  );
}

/** Linked environments, tucked under a quiet disclosure. */
function LinkedFooter({ host }: { host: HostAccess }) {
  return (
    <Details className="border-t">
      <Summary className="flex min-h-12 items-center justify-between text-sm" style={rowFont}>
        <span style={sectionFont} className="text-[15px]">
          Linked environments
        </span>
        <span className="text-xs text-muted-foreground">
          {host.linkedSupported
            ? host.linked
              ? `${host.linked.links.length} linked`
              : ""
            : "Not supported here"}
        </span>
      </Summary>
      <div className="pb-5 pt-2">
        <LinkedEnvironments host={host} />
      </div>
    </Details>
  );
}
