import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@tabs/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderEnableViewerKeysMessage,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderResult,
  htmlRenderShortcutsMessage,
  htmlRenderTheme,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderContentHeight,
  readHtmlRenderLinkRequest,
  readHtmlRenderShortcutKeydown,
  readHtmlRenderViewerAction,
  type HtmlRenderReference,
  type HtmlRenderViewerAction,
} from "@tabs/shared/htmlRender";
import { T3_CODE_DARK_THEME_COLORS, T3_CODE_LIGHT_THEME_COLORS } from "@tabs/shared/themePalettes";
import { useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { openLinkFromEvent } from "../../browserLinkTarget";
import {
  environmentApi,
  remoteEnvironmentConfigsAtom,
} from "../../connection/environmentApiRegistry";
import { useTheme } from "../../hooks/useTheme";
import { forwardHtmlRenderShortcut, htmlRenderShortcuts } from "../../keybindings";
import { useKeybindings } from "../../state/settings";
import { Button } from "../ui/button";
import "./conversation-cards.css";
import { Dialog, DialogDescription, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";

const MIN_GRANT_LIFETIME_MS = 60_000;

function usePreviewTheme() {
  const { activeThemeId, resolvedTheme, customThemeConfig, fontPreferences } = useTheme();
  return useMemo(() => {
    const palette =
      resolvedTheme === "dark" ? T3_CODE_DARK_THEME_COLORS : T3_CODE_LIGHT_THEME_COLORS;
    const theme = htmlRenderTheme(palette, resolvedTheme);
    const styles = getComputedStyle(document.documentElement);
    const variables = Object.fromEntries(
      Object.entries(theme.variables).map(([name, fallback]) => {
        const token = name === "--accent" || name === "--chart-1" ? "--primary" : name;
        return [name, styles.getPropertyValue(token).trim() || fallback];
      }),
    );
    return { appearance: resolvedTheme, variables };
  }, [activeThemeId, resolvedTheme, customThemeConfig, fontPreferences]);
}

function HtmlRenderFrame({
  environmentId,
  url,
  reference,
  zoom,
  onViewerAction,
}: {
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly reference: HtmlRenderReference;
  readonly zoom?: number | undefined;
  readonly onViewerAction?: ((action: HtmlRenderViewerAction) => void) | undefined;
}) {
  const theme = usePreviewTheme();
  // A signed URL or theme refresh must not reset the artifact's running document.
  const [src] = useState(() => `${url}${htmlRenderThemeFragment(theme)}`);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const [contentHeight, setContentHeight] = useState<number>();
  const frame = useRef<HTMLIFrameElement>(null);
  const keybindings = useKeybindings();
  const ownerKeybindings = useAtomValue(
    remoteEnvironmentConfigsAtom,
    (configs) => configs.get(environmentId)?.keybindings,
  );
  const shortcuts = useMemo(
    () => htmlRenderShortcuts(keybindings, ownerKeybindings),
    [keybindings, ownerKeybindings],
  );

  const handleShortcut = useEffectEvent((iframe: HTMLIFrameElement, data: unknown) => {
    const shortcut = readHtmlRenderShortcutKeydown(data);
    if (shortcut) forwardHtmlRenderShortcut(iframe, shortcut, shortcuts);
  });

  const handleViewerAction = useEffectEvent((action: HtmlRenderViewerAction) => {
    onViewerAction?.(action);
  });

  useLayoutEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.origin !== "null") return;
      const height = readHtmlRenderContentHeight(event.data);
      if (height !== undefined) setContentHeight(height);
      const viewerAction = readHtmlRenderViewerAction(event.data);
      if (viewerAction !== undefined) {
        // Escape does not grant transient activation. The focused frame can only affect its viewer.
        if (document.activeElement === iframe) handleViewerAction(viewerAction);
        return;
      }
      // A sandboxed page can send arbitrary messages. Only honor navigation while the reader
      // is interacting with this frame, and pass the frame's conversation context to routing.
      if (document.activeElement !== iframe || navigator.userActivation?.isActive !== true) return;
      const request = readHtmlRenderLinkRequest(event.data);
      if (request === undefined) {
        handleShortcut(iframe, event.data);
        return;
      }
      openLinkFromEvent(request.url, { ...request, target: iframe });
      iframe.contentWindow?.postMessage(htmlRenderResult(request.id), "*");
    };
    window.addEventListener("message", onMessage);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(iframe);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", onMessage);
    };
  }, []);

  const postTheme = useCallback(() => {
    frame.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);
  useEffect(postTheme, [postTheme]);
  const postShortcuts = useCallback(() => {
    frame.current?.contentWindow?.postMessage(htmlRenderShortcutsMessage(shortcuts), "*");
  }, [shortcuts]);
  useEffect(postShortcuts, [postShortcuts]);

  return (
    <iframe
      ref={frame}
      title={reference.title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      onLoad={() => {
        postTheme();
        postShortcuts();
        if (onViewerAction) {
          frame.current?.contentWindow?.postMessage(htmlRenderEnableViewerKeysMessage(), "*");
        }
      }}
      className="block w-full min-h-0 border-0"
      style={{
        height: htmlRenderFrameHeight(reference, width, contentHeight),
        zoom,
      }}
    />
  );
}

function GrantedHtmlRender({
  environmentId,
  reference,
  zoom,
  onViewerAction,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: HtmlRenderReference;
  readonly zoom?: number | undefined;
  readonly onViewerAction?: ((action: HtmlRenderViewerAction) => void) | undefined;
}) {
  const expanded = zoom !== undefined;
  const placeholder = useRef<HTMLParagraphElement>(null);
  const [requestGrant, setRequestGrant] = useState(expanded);
  useEffect(() => {
    if (requestGrant || !placeholder.current) return;
    // Mint shortly before the frame is loaded, even in long conversations left open for hours.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setRequestGrant(true);
      },
      { rootMargin: "300px" },
    );
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [requestGrant]);

  const asset = useQuery({
    queryKey: ["html-render", environmentId, reference.attachmentId, reference.title],
    enabled: requestGrant,
    queryFn: async () =>
      (await environmentApi(environmentId)).assets.createUrl({
        resource: {
          _tag: "attachment",
          attachmentId: reference.attachmentId,
          fileName: htmlRenderFileName(reference.title),
          mimeType: "text/html",
          disposition: "inline",
        },
      }),
    staleTime: ({ state }) =>
      Math.max(0, (state.data?.expiresAt ?? 0) - state.dataUpdatedAt - MIN_GRANT_LIFETIME_MS),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: 1,
  });
  // Once mounted, keep the loaded frame even when a later grant request fails.
  const [loadedUrl, setLoadedUrl] = useState<string>();
  if (
    requestGrant &&
    loadedUrl === undefined &&
    asset.data &&
    asset.data.expiresAt > Date.now() + (expanded ? MIN_GRANT_LIFETIME_MS : 0)
  ) {
    setLoadedUrl(asset.data.relativeUrl);
  }
  if (loadedUrl !== undefined) {
    return (
      <HtmlRenderFrame
        environmentId={environmentId}
        url={loadedUrl}
        reference={reference}
        zoom={zoom}
        onViewerAction={onViewerAction}
      />
    );
  }

  return (
    <div
      className="inline-frame-state"
      data-tone={asset.isError ? "error" : "loading"}
      style={{
        minHeight: htmlRenderFrameHeight(reference, HTML_RENDER_COLUMN_WIDTH),
      }}
    >
      {!asset.isError && <span aria-hidden="true" className="inline-frame-skeleton" />}
      <p ref={placeholder} role="status">
        {asset.isError ? "HTML preview unavailable." : "Loading HTML preview…"}
      </p>
      {asset.isError && (
        <Button size="xs" variant="outline" onClick={() => void asset.refetch()}>
          Try again
        </Button>
      )}
    </div>
  );
}

function ExpandedHtmlRender({
  reference,
  environmentId,
  onClose,
}: {
  readonly reference: HtmlRenderReference;
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);

  function handleViewerAction(action: HtmlRenderViewerAction) {
    switch (action) {
      case "zoom-in":
        setZoom((value) => Math.min(2, value + 0.25));
        break;
      case "zoom-out":
        setZoom((value) => Math.max(0.5, value - 0.25));
        break;
      case "zoom-reset":
        setZoom(1);
        break;
      case "close":
        onClose();
        break;
    }
  }

  return (
    <>
      <div className="min-h-0 overflow-auto overscroll-contain">
        <GrantedHtmlRender
          environmentId={environmentId}
          reference={reference}
          zoom={zoom}
          onViewerAction={handleViewerAction}
        />
      </div>
      <div
        className="flex shrink-0 items-center justify-center gap-1 border-t border-border/60 px-3 py-1.5"
        role="group"
        aria-label="Preview zoom"
      >
        <Button
          size="xs"
          variant="ghost"
          aria-label="Zoom out"
          disabled={zoom <= 0.5}
          onClick={() => handleViewerAction("zoom-out")}
        >
          −
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Reset zoom, currently ${zoom * 100}%`}
          onClick={() => handleViewerAction("zoom-reset")}
        >
          {zoom * 100}%
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label="Zoom in"
          disabled={zoom >= 2}
          onClick={() => handleViewerAction("zoom-in")}
        >
          +
        </Button>
      </div>
    </>
  );
}

export function HtmlRenderPreview({
  environmentId,
  reference,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: HtmlRenderReference;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div className="inline-frame">
        <GrantedHtmlRender environmentId={environmentId} reference={reference} />
        <div className="inline-frame-foot">
          <span className="truncate">{reference.title}</span>
          <DialogTrigger
            render={<Button size="xs" variant="ghost" />}
            aria-label={`Expand ${reference.title}`}
          >
            Expand
          </DialogTrigger>
        </div>
      </div>
      <DialogPopup bottomStickOnMobile={false} className="w-full max-w-6xl overflow-hidden">
        <DialogTitle className="min-h-14 truncate px-4 py-4 pe-14">{reference.title}</DialogTitle>
        <DialogDescription className="sr-only">
          With the preview focused outside a form field, press Control or Command with plus, minus,
          or zero to change or reset zoom. Press Escape to close the preview.
        </DialogDescription>
        <ExpandedHtmlRender
          environmentId={environmentId}
          reference={reference}
          onClose={() => setOpen(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}
