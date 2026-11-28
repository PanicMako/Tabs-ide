import { ReadinessProbeGate } from "./readinessProbeGate";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  RadioIcon,
  RefreshCwIcon,
  ServerIcon,
  SquareIcon,
  WifiOffIcon,
} from "lucide-react";
import type {
  DesktopPreviewTunnelTarget,
  DiscoveredLocalServer,
  EnvironmentId,
} from "@tabs/contracts";
import { isLoopbackHost } from "@tabs/shared/preview";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "../ui/toast";
import { showCustomConfirm } from "../../lib/customConfirm";
import { environmentApi } from "../../connection/environmentApiRegistry";
import { isLocalPreviewEnvironment } from "../../browser/browserTargetResolver";
import { useDiscoveredLocalServers } from "./useDiscoveredLocalServers";

export type {
  BrowserReadinessState as ServerReadinessState,
  BrowserReadinessResult as ServerProbeResult,
} from "@tabs/contracts";
import type { BrowserReadinessResult as ServerProbeResult } from "@tabs/contracts";

export async function probeServerReadiness(
  url: string,
  timeoutMs = 2500,
  remoteContext?: {
    readonly remoteEnvironmentId?: EnvironmentId | null | undefined;
    readonly remoteTarget?: DesktopPreviewTunnelTarget | null | undefined;
  },
): Promise<ServerProbeResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { state: "not_local" };
  }
  try {
    if (!isLoopbackHost(parsed.hostname) || !["http:", "https:"].includes(parsed.protocol))
      return { state: "not_local" };
    const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
    if (!bridge?.probeBrowserReadiness)
      return { state: "unknown", error: "Desktop readiness probe is unavailable." };
    return await bridge.probeBrowserReadiness({
      url,
      timeoutMs,
      ...(remoteContext?.remoteEnvironmentId !== undefined
        ? { remoteEnvironmentId: remoteContext.remoteEnvironmentId }
        : {}),
      ...(remoteContext?.remoteTarget !== undefined
        ? { remoteTarget: remoteContext.remoteTarget }
        : {}),
    });
  } catch {
    return { state: "unknown", error: "Could not determine server health." };
  }
}

interface ServerReadinessBadgeProps {
  compact?: boolean;
  environmentId?: EnvironmentId | null | undefined;
  remoteTarget?: DesktopPreviewTunnelTarget | null | undefined;
  currentUrl?: string | undefined;
  onNavigateToUrl?: (url: string) => void;
  onReload?: () => void;
  onOpenChange?: ((open: boolean) => void) | undefined;
}

export function ServerReadinessBadge({
  currentUrl,
  compact = false,
  environmentId = null,
  remoteTarget = null,
  onNavigateToUrl,
  onReload,
  onOpenChange,
}: ServerReadinessBadgeProps) {
  const [probeResult, setProbeResult] = useState<ServerProbeResult>({ state: "probing" });
  const [autoReload, setAutoReload] = useState(true);
  const [probing, setProbing] = useState(false);
  const stopping = useRef(false);
  const effectiveEnvironmentId = environmentId ?? null;
  const remoteEnvironmentId =
    effectiveEnvironmentId && !isLocalPreviewEnvironment(effectiveEnvironmentId)
      ? effectiveEnvironmentId
      : null;

  const stopServer = async (server: DiscoveredLocalServer) => {
    if (stopping.current || server.pid === null || !server.terminal) return;
    stopping.current = true;
    try {
      if (!(await showCustomConfirm(`Stop the local server on port ${server.port}?`))) return;
      const api = await environmentApi(effectiveEnvironmentId);
      await api.preview.stopLocalServer({
        pid: server.pid,
        port: server.port,
        threadId: server.terminal.threadId,
      });
      toastManager.add({ type: "success", title: `Stop requested for port ${server.port}` });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: `Could not stop the server on port ${server.port}`,
        description: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      stopping.current = false;
    }
  };
  const probeGate = useRef(new ReadinessProbeGate()).current;

  const discoveredServers = useDiscoveredLocalServers({
    environmentId: effectiveEnvironmentId,
    configuredUrls: currentUrl ? [currentUrl] : [],
  });

  const parsedUrl = (() => {
    try {
      return currentUrl ? new URL(currentUrl) : null;
    } catch {
      return null;
    }
  })();

  const isLocal = Boolean(parsedUrl && isLoopbackHost(parsedUrl.hostname));
  const currentPort = parsedUrl?.port || (parsedUrl?.protocol === "https:" ? "443" : "80");

  const targetRef = useRef(currentUrl);
  const callbacks = useRef({ onReload, autoReload });
  targetRef.current = currentUrl;
  callbacks.current = { onReload, autoReload };
  const runProbe = useCallback(async () => {
    const url = currentUrl;
    if (!url || !isLocal) return;
    const token = probeGate.start(url);
    if (!token) return;
    setProbing(true);
    const result = await probeServerReadiness(
      url,
      2500,
      remoteEnvironmentId || remoteTarget ? { remoteEnvironmentId, remoteTarget } : undefined,
    );
    if (targetRef.current !== url) return;
    const outcome = probeGate.finish(token, url, result.state);
    if (!outcome.accepted) return;
    setProbeResult(result);
    setProbing(false);
    if (outcome.recovered && callbacks.current.autoReload) callbacks.current.onReload?.();
  }, [currentUrl, isLocal, probeGate, remoteEnvironmentId, remoteTarget]);

  useEffect(() => {
    probeGate.reset(currentUrl);
    setProbing(false);
    setProbeResult({ state: isLocal ? "probing" : "not_local" });
    if (!isLocal) return;
    void runProbe();
    const timer = setInterval(() => void runProbe(), 4000);
    return () => {
      probeGate.reset();
      clearInterval(timer);
    };
  }, [isLocal, currentUrl, runProbe, probeGate]);

  // Don't render badge if not on loopback and no local servers discovered
  if (!isLocal && discoveredServers.length === 0) {
    return null;
  }

  const badgeVariant =
    probeResult.state === "ready"
      ? "outline"
      : probeResult.state === "probing" || probing
        ? "secondary"
        : "destructive";

  return (
    <Menu onOpenChange={onOpenChange}>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-[11px] font-medium"
            aria-label={`Server on port ${currentPort}: ${probeResult.state}`}
            title={`Local dev server on port ${currentPort}: ${probeResult.state}. Click to inspect servers.`}
          >
            {probeResult.state === "ready" ? (
              <span className="flex items-center gap-1 text-emerald-500 dark:text-emerald-400">
                <span className="relative flex size-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
                </span>
                <span className={compact ? "sr-only" : "font-mono"}>{currentPort}</span>
              </span>
            ) : probeResult.state === "probing" || probing ? (
              <span className="flex items-center gap-1 text-amber-500">
                <RadioIcon className="size-3 animate-spin" />
                <span className={compact ? "sr-only" : "font-mono"}>{currentPort}</span>
              </span>
            ) : (
              <span className="flex items-center gap-1 text-red-500">
                <WifiOffIcon className="size-3" />
                <span className={compact ? "sr-only" : "font-mono"}>{currentPort}</span>
              </span>
            )}
          </Button>
        }
      />
      <MenuPopup align="start" className="w-80 p-1 text-xs">
        <div className="flex items-center justify-between border-b px-2 py-1.5 pb-2">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <ServerIcon className="size-3.5 text-foreground" />
            <span>Local Server Status</span>
          </div>
          <Badge variant={badgeVariant} className="text-[10px] capitalize">
            {probing ? "probing..." : probeResult.state}
          </Badge>
        </div>

        <div className="space-y-1.5 p-2 text-[11px] text-muted-foreground">
          <div className="flex justify-between">
            <span>Target Host:</span>
            <span className="font-mono font-medium text-foreground">
              {parsedUrl ? `${parsedUrl.hostname}:${currentPort}` : "none"}
            </span>
          </div>
          {probeResult.latencyMs !== undefined && (
            <div className="flex justify-between">
              <span>Readiness Latency:</span>
              <span className="font-mono text-emerald-500">{probeResult.latencyMs} ms</span>
            </div>
          )}
          {probeResult.httpStatus !== undefined && <div>HTTP {probeResult.httpStatus}</div>}
          {probeResult.error && <div>{probeResult.error}</div>}
          <div className="flex items-center justify-between pt-1">
            <span>Auto-reload on connect:</span>
            <input
              type="checkbox"
              checked={autoReload}
              onChange={(e) => setAutoReload(e.target.checked)}
              className="size-3.5 rounded accent-primary"
            />
          </div>
        </div>

        {discoveredServers.length > 0 && (
          <>
            <MenuSeparator />
            <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Discovered Project Servers
            </div>
            {discoveredServers.map((server) => {
              const isCurrent = server.port === Number(currentPort);
              return (
                <Fragment key={`${server.host}:${server.port}`}>
                  <MenuItem
                    onClick={() => onNavigateToUrl?.(server.requestedUrl || server.url)}
                    className="flex items-center justify-between"
                  >
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2Icon
                        className={`size-3 ${isCurrent ? "text-foreground" : "opacity-0"}`}
                      />
                      <span className="font-mono font-medium">{server.port}</span>
                      <span className="text-[10px] text-muted-foreground">
                        ({server.processName || "server"}
                        {server.pid ? ` · pid ${server.pid}` : ""})
                      </span>
                    </div>
                    <ExternalLinkIcon className="size-3 text-muted-foreground" />
                  </MenuItem>
                  {server.canStop && window.desktopBridge && (
                    <MenuItem onClick={() => void stopServer(server)}>
                      <SquareIcon aria-hidden="true" className="size-3" />
                      Stop server on port {server.port}
                    </MenuItem>
                  )}
                </Fragment>
              );
            })}
          </>
        )}

        <MenuSeparator />
        <div className="flex items-center justify-between gap-1 p-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-6 w-full text-[11px]"
            onClick={() => void runProbe()}
            disabled={probing}
          >
            <RefreshCwIcon className={`mr-1 size-3 ${probing ? "animate-spin" : ""}`} />
            Probe Now
          </Button>
          {onReload && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="h-6 w-full text-[11px]"
              onClick={() => onReload()}
            >
              Reload Tab
            </Button>
          )}
        </div>
      </MenuPopup>
    </Menu>
  );
}
