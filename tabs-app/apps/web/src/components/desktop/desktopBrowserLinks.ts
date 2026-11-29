import type {
  AssetCreateUrlResult,
  DesktopBrowserLink,
  EnvironmentId,
  NativeApi,
  ThreadId,
} from "@tabs/contracts";
import {
  connectedEnvironmentApi,
  getPrimaryEnvironmentId,
} from "../../connection/environmentApiRegistry";

export interface DesktopHtmlSource {
  readonly environmentId: EnvironmentId;
  readonly filePath: string;
}

interface DesktopHtmlGrant {
  readonly url: string;
  readonly expiresAt: number;
}

interface DesktopHtmlGrants {
  current?: DesktopHtmlGrant;
  connection?: NativeApi;
  readonly history: Map<string, DesktopHtmlGrant>;
}

const htmlGrants = new WeakMap<DesktopHtmlSource, DesktopHtmlGrants>();

export function desktopWebAddress(raw: string): string | null {
  const url = URL.parse(raw);
  return url &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username &&
    !url.password
    ? url.href
    : null;
}

export function desktopHtmlFilePath(filePath: string): string | null {
  if (
    typeof filePath !== "string" ||
    !filePath.startsWith("/") ||
    filePath.startsWith("//") ||
    filePath.length > 1024 ||
    filePath.trim() !== filePath ||
    /\p{Cc}/u.test(filePath) ||
    filePath.split("/").some((segment) => segment === "." || segment === "..") ||
    !/\.(?:html?|xhtml)$/i.test(filePath)
  ) {
    return null;
  }
  return filePath;
}

function assetUrlKey(value: string): string {
  const url = URL.parse(value);
  return url ? url.origin + url.pathname : value;
}

export function desktopHtmlGrantAt(
  source: DesktopHtmlSource | undefined,
  url: string | null,
): DesktopHtmlGrant | undefined {
  return source && url ? htmlGrants.get(source)?.history.get(assetUrlKey(url)) : undefined;
}

export function desktopHtmlGrantUrl(grant: DesktopHtmlGrant, previousUrl?: string): string {
  if (!previousUrl) return grant.url;
  const url = new URL(grant.url);
  url.hash = new URL(previousUrl).hash;
  return url.href;
}

export async function getDesktopHtmlGrant(
  source: DesktopHtmlSource,
  targetEnvironmentId: EnvironmentId | null,
): Promise<DesktopHtmlGrant> {
  const filePath = desktopHtmlFilePath(source.filePath);
  const { environmentId } = source;
  const api =
    environmentId === targetEnvironmentId && environmentId === getPrimaryEnvironmentId()
      ? connectedEnvironmentApi(environmentId)
      : null;
  if (!filePath || !api) throw new Error("The local environment cannot open this HTML file.");

  const cached = htmlGrants.get(source);
  if (cached?.connection === api && cached.current && cached.current.expiresAt > Date.now()) {
    return cached.current;
  }

  const { relativeUrl, expiresAt }: AssetCreateUrlResult = await api.assets.createUrl({
    resource: {
      _tag: "draft-workspace-file",
      cwd: filePath.slice(0, filePath.lastIndexOf("/")) || "/",
      path: filePath,
    },
  });
  const url = desktopWebAddress(relativeUrl);
  if (
    environmentId !== getPrimaryEnvironmentId() ||
    connectedEnvironmentApi(environmentId) !== api ||
    !url ||
    !new URL(url).pathname.startsWith("/api/assets/") ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now()
  ) {
    throw new Error("The local environment could not authorize this HTML file.");
  }
  const grant = { url, expiresAt };
  const record = htmlGrants.get(source) ?? { history: new Map<string, DesktopHtmlGrant>() };
  record.current = grant;
  record.connection = api;
  record.history.set(assetUrlKey(url), grant);
  htmlGrants.set(source, record);
  return grant;
}

let maximizeTarget: string | null = null;

export function requestDesktopBrowserMaximize(environmentId: EnvironmentId, threadId: ThreadId) {
  maximizeTarget = `${environmentId}:${threadId}`;
}

export function consumeDesktopBrowserMaximize(environmentId: EnvironmentId, threadId: ThreadId) {
  if (maximizeTarget !== `${environmentId}:${threadId}`) return false;
  maximizeTarget = null;
  return true;
}

export function listenForDesktopBrowserLinks(input: {
  take: () => Promise<DesktopBrowserLink[]>;
  subscribe: (notify: () => void) => () => void;
  connected: (notify: () => void) => () => void;
  canDrain: () => boolean;
  receive: (link: DesktopBrowserLink) => Promise<void>;
  reportFailure: (error: unknown) => void;
}): () => void {
  let stopped = false;
  let draining = false;
  let notified = false;

  const drain = async () => {
    if (stopped || draining || !input.canDrain()) return;
    draining = true;
    try {
      while (notified && !stopped && input.canDrain()) {
        notified = false;
        const links = await input.take();
        for (const link of links) {
          if (stopped) break;
          try {
            await input.receive(link);
          } catch (error) {
            input.reportFailure(error);
          }
        }
      }
    } catch (error) {
      if (!stopped) input.reportFailure(error);
    } finally {
      draining = false;
      if (notified && !stopped) void drain();
    }
  };

  const notify = () => {
    notified = true;
    queueMicrotask(() => void drain());
  };
  const unsubscribe = input.subscribe(notify);
  const disconnect = input.connected(notify);
  notify();
  return () => {
    stopped = true;
    disconnect();
    unsubscribe();
  };
}
