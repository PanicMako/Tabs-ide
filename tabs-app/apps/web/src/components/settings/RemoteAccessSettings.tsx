import {
  DIRECT_PEER_MANAGEMENT_PAIRING_SCOPES,
  DIRECT_SETTINGS_PAIRING_SCOPES,
} from "~/connection/manualConnections";
import { directPeerOrigin } from "@tabs/shared/hostClassification";
import type { ServerDirectEndpoint } from "@tabs/contracts";
import { QrCode } from "@tabs/shared/qrCode";
import { CheckIcon, CopyIcon, LinkIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useConfirm } from "~/hooks/useConfirm";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useT } from "~/i18n/I18nProvider";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { primaryVoiceConnection } from "../../speech/primaryVoiceConnection";
import { useServerConfig } from "../../state/settings";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { toastManager } from "../ui/toast";
import {
  buildPairingLinkUrl,
  describeAccessClient,
  ENDPOINT_KIND_LABEL,
  formatCountdown,
  secondsUntil,
} from "./remoteAccess.logic";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

interface PairingLink {
  readonly id: string;
  readonly label?: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}
interface ClientSession {
  readonly sessionId: string;
  readonly client: {
    readonly label?: string;
    readonly deviceType?: string;
    readonly os?: string;
    readonly browser?: string;
  };
  readonly lastConnectedAt: string | null;
  readonly issuedAt: string;
  readonly connected: boolean;
  readonly current: boolean;
}
type FreshPairing = (
  | { readonly kind: "link"; readonly url: string }
  | {
      readonly kind: "settings" | "peer-management";
      readonly address: string;
      readonly credential: string;
    }
) & { readonly expiresAt: string };

const REFRESH_MS = 10_000;

class PairingSettingsRequestError extends Error {}

/** Calls this window's own server, on the same connection voice input uses. */
async function accessRequest<T>(
  path: string,
  init?: { method: "POST"; body?: unknown; settingsPairing?: boolean; peerPairing?: boolean },
) {
  const connection = await primaryVoiceConnection();
  const response = await fetch(new URL(path, connection.httpBaseUrl), {
    method: init?.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(connection.httpAuthorization?._tag === "Bearer"
        ? { Authorization: `Bearer ${connection.httpAuthorization.token}` }
        : {}),
    },
    ...(init ? { body: JSON.stringify(init.body ?? {}) } : {}),
    credentials: "include",
    ...(init?.settingsPairing || init?.peerPairing ? { redirect: "error", cache: "no-store" } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    if (init?.settingsPairing && (response.status === 401 || response.status === 403)) {
      throw new PairingSettingsRequestError(
        m(
          "Open Connections on the owning desktop with permission to manage access and edit settings.",
        ),
      );
    }
    if (init?.settingsPairing && [400, 404, 405, 422].includes(response.status)) {
      throw new PairingSettingsRequestError(
        m("Update the owning server to make a code with settings access."),
      );
    }
    throw new Error(m("The server answered {status}.", { status: response.status }));
  }
  return (await response.json()) as T;
}

function fail(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : m("Try again."),
  });
}

function QrImage({ value }: { readonly value: string }) {
  const t = useT();
  const cells = useMemo(() => {
    const qr = QrCode.encodeText(value, QrCode.Ecc.MEDIUM);
    const path: string[] = [];
    for (let y = 0; y < qr.size; y += 1)
      for (let x = 0; x < qr.size; x += 1)
        if (qr.getModule(x, y)) path.push(`M${x + 2},${y + 2}h1v1h-1z`);
    return { size: qr.size + 4, path: path.join("") };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={t("Pairing link QR code")}
      viewBox={`0 0 ${cells.size} ${cells.size}`}
      shapeRendering="crispEdges"
      className="size-36 shrink-0 rounded-control bg-white"
    >
      <path d={cells.path} fill="#111" />
    </svg>
  );
}

function CopyButton({ text, label }: { readonly text: string; readonly label: string }) {
  const t = useT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1_500,
    onError: () => fail(t("Could not copy pairing credential"), new Error(t("Try copying again."))),
  });
  return (
    <Button variant="outline" size="sm" onClick={() => copyToClipboard(text)}>
      {isCopied ? (
        <CheckIcon className="mr-2 size-3.5" aria-hidden="true" />
      ) : (
        <CopyIcon className="mr-2 size-3.5" aria-hidden="true" />
      )}
      {isCopied ? t("Copied") : label}
    </Button>
  );
}

function PairingCard({ fresh }: { readonly fresh: FreshPairing }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks the visible countdown while the link is on screen
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const left = secondsUntil(fresh.expiresAt, now);
  if (fresh.kind !== "link") {
    return (
      <div className="space-y-2 border-t border-border px-4 py-4 sm:px-5">
        <p role="status" className="text-[13px] font-medium text-foreground">
          {left > 0
            ? fresh.kind === "peer-management"
              ? t("Desktop code with linked-environment access is ready.")
              : t("Desktop code with settings access is ready.")
            : t("This desktop code expired.")}
        </p>
        {left > 0 && (
          <>
            <p className="text-xs text-muted-foreground">
              {fresh.kind === "peer-management"
                ? t(
                    "Enter {address} under Add environment → Remote link on the other device. Paste the code and select Request linked-environment access.",
                    { address: fresh.address },
                  )
                : t(
                    "Enter {address} under Add environment → Remote link on the other device. Paste the code and select Request settings access.",
                    { address: fresh.address },
                  )}
            </p>
            <div className="flex items-center gap-2">
              <CopyButton text={fresh.credential} label={t("Copy pairing code")} />
              <span className="text-[11px] tabular-nums text-muted-foreground/80">
                {t("Works once, for {countdown} more", { countdown: formatCountdown(left) })}
              </span>
            </div>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 border-t border-border px-4 py-4 sm:flex-row sm:items-center sm:px-5">
      <div className={cn("transition-opacity", left === 0 && "opacity-30")}>
        <QrImage value={fresh.url} />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-[13px] font-medium text-foreground">
          {left > 0
            ? t("Scan with the other device, or open the link there.")
            : t("This link expired.")}
        </p>
        <p className="break-all font-mono text-[11px] leading-relaxed text-muted-foreground">
          {fresh.url}
        </p>
        <div className="flex items-center gap-2">
          {left > 0 ? <CopyButton text={fresh.url} label={t("Copy link")} /> : null}
          <span className="text-[11px] tabular-nums text-muted-foreground/80">
            {left > 0
              ? t("Works once, for {countdown} more", { countdown: formatCountdown(left) })
              : t("Make a new one below.")}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Lets this machine be opened from a phone or another laptop, and shows who has been let in. */
export function RemoteAccessSection({ isDesktop }: { readonly isDesktop: boolean }) {
  const t = useT();
  const config = useServerConfig();
  const endpoints: ReadonlyArray<ServerDirectEndpoint> = config?.directEndpoints ?? [];
  const [endpointUrl, setEndpointUrl] = useState<string | null>(null);
  const chosen = endpointUrl ?? endpoints[0]?.httpBaseUrl ?? null;
  const [fresh, setFresh] = useState<FreshPairing | null>(null);
  const [creating, setCreating] = useState<FreshPairing["kind"] | null>(null);
  const [links, setLinks] = useState<ReadonlyArray<PairingLink>>([]);
  const [clients, setClients] = useState<ReadonlyArray<ClientSession>>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const refresh = useCallback(async () => {
    try {
      const [nextLinks, nextClients] = await Promise.all([
        accessRequest<PairingLink[]>("/api/auth/pairing-links"),
        accessRequest<ClientSession[]>("/api/auth/clients"),
      ]);
      setLinks(nextLinks);
      setClients(nextClients);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t("Could not load access."));
    }
  }, [t]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server for who is paired while this page is open
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const createPairing = async (kind: FreshPairing["kind"]) => {
    if (!chosen || creating || (kind === "peer-management" && directPeerOrigin(chosen) === null)) {
      return;
    }
    setCreating(kind);
    try {
      const result = await accessRequest<{ credential: string; expiresAt: string }>(
        "/api/auth/pairing-token",
        {
          method: "POST",
          body:
            kind === "settings"
              ? { scopes: DIRECT_SETTINGS_PAIRING_SCOPES, label: "Desktop settings access" }
              : kind === "peer-management"
                ? {
                    scopes: DIRECT_PEER_MANAGEMENT_PAIRING_SCOPES,
                    label: "Desktop linked-environment access",
                  }
                : {},
          settingsPairing: kind === "settings",
          peerPairing: kind === "peer-management",
        },
      );
      setFresh(
        kind !== "link"
          ? {
              kind,
              address: chosen,
              credential: result.credential,
              expiresAt: result.expiresAt,
            }
          : {
              kind,
              url: buildPairingLinkUrl(chosen, result.credential),
              expiresAt: result.expiresAt,
            },
      );
      void refresh();
    } catch (error) {
      if (kind === "peer-management") {
        fail(
          t("Could not make a desktop code"),
          new Error(t("Use Connections on the owning desktop with permission to manage access.")),
        );
      } else if (kind === "settings" && !(error instanceof PairingSettingsRequestError)) {
        fail(t("Could not make a desktop code"), new Error(t("Try again on the owning desktop.")));
      } else {
        fail(
          kind === "settings"
            ? t("Could not make a desktop code")
            : t("Could not make a pairing link"),
          error,
        );
      }
    } finally {
      setCreating(null);
    }
  };

  const revokeLink = async (id: string) => {
    try {
      await accessRequest("/api/auth/pairing-links/revoke", { method: "POST", body: { id } });
      setLinks((current) => current.filter((link) => link.id !== id));
    } catch (error) {
      fail(t("Could not revoke the link"), error);
    }
  };

  const revokeClient = async (client: ClientSession) => {
    const { name } = describeAccessClient(client.client);
    const displayName =
      client.client.label?.trim() || client.client.browser || client.client.os ? name : t(name);
    if (
      !(await confirm(
        t("Sign {name} out?\n\nIt will need a new pairing link to come back.", {
          name: displayName,
        }),
      ))
    )
      return;
    try {
      await accessRequest("/api/auth/clients/revoke", {
        method: "POST",
        body: { sessionId: client.sessionId },
      });
      setClients((current) => current.filter((entry) => entry.sessionId !== client.sessionId));
    } catch (error) {
      fail(t("Could not sign that device out"), error);
    }
  };

  const others = clients.filter((client) => !client.current);
  const revokeOthers = async () => {
    if (
      !(await confirm(
        others.length === 1
          ? t("Sign out 1 other device?")
          : t("Sign out {count} other devices?", { count: others.length }),
      ))
    )
      return;
    try {
      await accessRequest("/api/auth/clients/revoke-others", { method: "POST" });
      void refresh();
    } catch (error) {
      fail(t("Could not sign the other devices out"), error);
    }
  };

  return (
    <SettingsSection
      title={t("Let another device in")}
      description={t(
        "Open Tabs from your phone or another laptop. Each pairing link works once and expires quickly.",
      )}
    >
      {confirmDialog}
      <SettingsRow
        title={t("Address")}
        description={
          endpoints.length > 0
            ? t("The address the other device will reach this machine at.")
            : t(
                "This server only listens on this machine. Start it on your network or Tailscale to share it.",
              )
        }
        control={
          endpoints.length > 0 ? (
            <Select
              value={chosen ?? ""}
              disabled={creating !== null}
              onValueChange={(value) => {
                if (value) {
                  setEndpointUrl(value);
                  setFresh(null);
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={t("Address")} className="min-w-52 max-w-72">
                <span className="min-w-0 truncate">
                  {chosen
                    ? `${t(ENDPOINT_KIND_LABEL[endpoints.find((entry) => entry.httpBaseUrl === chosen)?.kind ?? ""] ?? "Address")} · ${new URL(chosen).host}`
                    : t("Choose")}
                </span>
              </SelectTrigger>
              <SelectPopup align="end">
                {endpoints.map((entry) => (
                  <SelectItem key={entry.httpBaseUrl} value={entry.httpBaseUrl}>
                    {t(ENDPOINT_KIND_LABEL[entry.kind] ?? entry.kind)} ·{" "}
                    {new URL(entry.httpBaseUrl).host}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null
        }
      />
      <SettingsRow
        title={t("Pairing link")}
        description={t("Scan it or open it on the new device to sign it in.")}
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={!chosen || creating !== null}
            onClick={() => void createPairing("link")}
          >
            {creating === "link" ? (
              <LoaderCircleIcon className="size-3.5 mr-2 animate-spin" />
            ) : (
              <LinkIcon className="size-3.5 mr-2" />
            )}
            {fresh?.kind === "link" ? t("Make another") : t("Make a link")}
          </Button>
        }
      />
      {fresh?.kind === "link" ? <PairingCard fresh={fresh} /> : null}
      {isDesktop ? (
        <SettingsRow
          title={t("Desktop pairing code")}
          description={t(
            "Allows the paired desktop to edit settings, including Linear accounts and project bindings.",
          )}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={!chosen || creating !== null}
              aria-busy={creating === "settings"}
              onClick={() => void createPairing("settings")}
            >
              {creating === "settings" ? (
                <LoaderCircleIcon className="mr-2 size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {t("Make code with settings access")}
            </Button>
          }
        />
      ) : null}
      {fresh?.kind === "settings" ? <PairingCard fresh={fresh} /> : null}
      {isDesktop ? (
        <SettingsRow
          title={t("Linked-environment access")}
          description={t(
            "Allows the paired desktop to invite, link, and unlink environments. Choose an HTTPS or loopback address.",
          )}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={!chosen || directPeerOrigin(chosen) === null || creating !== null}
              aria-busy={creating === "peer-management"}
              onClick={() => void createPairing("peer-management")}
            >
              {creating === "peer-management" ? (
                <LoaderCircleIcon className="mr-2 size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {t("Make code with linked-environment access")}
            </Button>
          }
        />
      ) : null}
      {fresh?.kind === "peer-management" ? <PairingCard fresh={fresh} /> : null}

      {links.length > 0 ? (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <div className="pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
            {t("Waiting to be used")}
          </div>
          <ul className="divide-y divide-border/60">
            {links.map((link) => (
              <li key={link.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate text-[12.5px] font-medium text-foreground/90">
                    {link.label ?? t("Pairing link")}
                  </div>
                  <div className="text-[11px] text-muted-foreground/80">
                    {t("Made {time}", { time: formatRelativeTimeLabel(link.createdAt) })}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={t("Revoke this link")}
                  onClick={() => void revokeLink(link.id)}
                >
                  <XIcon className="size-3.5 mr-1" />
                  {t("Revoke")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="border-t border-border px-4 py-3 sm:px-5">
        <div className="flex items-center justify-between gap-3 pb-1.5">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
            {t("Paired devices")}
          </span>
          {others.length > 1 ? (
            <Button variant="ghost" size="xs" onClick={() => void revokeOthers()}>
              {t("Sign out all others")}
            </Button>
          ) : null}
        </div>
        {loadError ? (
          <p role="alert" className="py-2 text-[12px] text-destructive">
            {loadError}
          </p>
        ) : clients.length === 0 ? (
          <p className="py-2 text-[12px] text-muted-foreground/80">{t("Nothing is paired yet.")}</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {clients.map((client) => {
              const { name, detail } = describeAccessClient(client.client);
              const displayName =
                client.client.label?.trim() || client.client.browser || client.client.os
                  ? name
                  : t(name);
              return (
                <li key={client.sessionId} className="flex items-center gap-3 py-2.5">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      client.connected ? "bg-foreground/70" : "bg-foreground/20",
                    )}
                  />
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[12.5px] font-medium text-foreground/90">
                        {displayName}
                      </span>
                      {client.current ? (
                        <span className="shrink-0 rounded-small border border-border px-1.5 text-[10px] text-muted-foreground">
                          {t("This device")}
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground/80">
                      {[
                        detail,
                        client.connected
                          ? t("Connected now")
                          : client.lastConnectedAt
                            ? t("Last seen {time}", {
                                time: formatRelativeTimeLabel(client.lastConnectedAt),
                              })
                            : t("Paired {time}", {
                                time: formatRelativeTimeLabel(client.issuedAt),
                              }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  {client.current ? null : (
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={t("Sign {name} out", { name: displayName })}
                      onClick={() => void revokeClient(client)}
                    >
                      {t("Sign out")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </SettingsSection>
  );
}
