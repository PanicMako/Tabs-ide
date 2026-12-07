"use client";

import { Toast } from "@base-ui/react/toast";
import { useEffect, type CSSProperties } from "react";
import { useParams } from "@tanstack/react-router";
import { ThreadId } from "@tabs/contracts";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CopyIcon,
  InfoIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { buttonVariants } from "~/components/ui/button";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { buildVisibleToastLayout, shouldHideCollapsedToastContent } from "./toast.logic";
import { useNotificationOverlayAdapter } from "./notificationOverlayAdapter";
import { recordNotification, maybeFireOsNotification } from "~/stores/notificationStore";

type ThreadToastData = {
  threadId?: ThreadId | null;
  tooltipStyle?: boolean;
  dismissAfterVisibleMs?: number;
  onClose?: () => void;
  interactive?: boolean;
};

const toastManager = Toast.createToastManager<ThreadToastData>();
const anchoredToastManager = Toast.createToastManager<ThreadToastData>();
type ToastId = ReturnType<typeof toastManager.add>;
const threadToastVisibleTimeoutRemainingMs = new Map<ToastId, number>();

const RECENT_TOAST_DEDUPE_WINDOW_MS = 2500;
const recentToastTimestamps = new Map<string, { id: ToastId; timestamp: number }>();

const originalToastAdd = toastManager.add.bind(toastManager);
toastManager.add = (options: Parameters<typeof originalToastAdd>[0]): ToastId => {
  // Action-bearing toasts are distinct interactions even when their text is
  // identical. Returning an older toast id would silently discard the newer
  // callback (for example Retry, Approve, or Copy image).
  if (options.actionProps || options.data?.onClose) {
    const id = originalToastAdd(options);
    const title = typeof options.title === "string" ? options.title : "";
    const description = typeof options.description === "string" ? options.description : undefined;
    recordNotification(String(id), options.type ?? "info", title, description);
    maybeFireOsNotification(options.type ?? "info", title, description);
    return id;
  }
  const titleStr = typeof options.title === "string" ? options.title : "";
  const descStr = typeof options.description === "string" ? options.description : "";
  const threadIdStr = options.data?.threadId ?? "";
  const key = `${options.type ?? ""}:${titleStr}:${descStr}:${threadIdStr}`;
  const now = Date.now();
  const recent = recentToastTimestamps.get(key);
  if (recent && now - recent.timestamp < RECENT_TOAST_DEDUPE_WINDOW_MS) {
    return recent.id;
  }

  // Apply default auto-dismiss for success/info toasts (5s) unless explicitly set.
  const type = options.type ?? "info";
  const shouldAutoDismiss = type === "success" || type === "info";
  const hasExplicitTimeout =
    typeof options.timeout === "number" || typeof options.data?.dismissAfterVisibleMs === "number";
  const patchedOptions =
    shouldAutoDismiss && !hasExplicitTimeout
      ? {
          ...options,
          timeout: 5_000,
          data: { ...options.data, dismissAfterVisibleMs: 5_000 },
        }
      : options;

  const id = originalToastAdd(patchedOptions);
  recentToastTimestamps.set(key, { id, timestamp: now });
  if (recentToastTimestamps.size > 50) {
    for (const [k, v] of recentToastTimestamps.entries()) {
      if (now - v.timestamp > 10_000) {
        recentToastTimestamps.delete(k);
      }
    }
  }
  // Record in notification history store.
  recordNotification(String(id), type, titleStr, descStr || undefined);
  maybeFireOsNotification(type, titleStr, descStr || undefined);
  return id;
};

const TOAST_ICONS = {
  error: CircleAlertIcon,
  info: InfoIcon,
  loading: LoaderCircleIcon,
  success: CircleCheckIcon,
  warning: TriangleAlertIcon,
} as const;

const toastActionClassName = cn(
  buttonVariants({ size: "xs" }),
  "h-auto min-h-7 min-w-0 max-w-full whitespace-normal wrap-anywhere py-1 text-center sm:h-auto sm:min-h-6",
);

function CopyErrorButton({ text }: { text: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <button
      className="shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground opacity-60 transition-opacity hover:opacity-100"
      onClick={() => copyToClipboard(text)}
      title="Copy error"
      type="button"
    >
      {isCopied ? (
        <CheckIcon className="size-3.5 text-success" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
    </button>
  );
}

function DismissToastButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      aria-label="Dismiss notification"
      className="absolute end-2.5 top-1/2 size-6 -translate-y-1/2"
      onClick={onClick}
      size="icon-xs"
      variant="ghost"
      type="button"
    >
      <XIcon className="size-3.5" />
    </Button>
  );
}

type ToastPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

interface ToastProviderProps extends Toast.Provider.Props {
  position?: ToastPosition;
}

function shouldRenderForActiveThread(
  data: ThreadToastData | undefined,
  activeThreadId: ThreadId | null,
): boolean {
  const toastThreadId = data?.threadId;
  if (!toastThreadId) return true;
  return toastThreadId === activeThreadId;
}

function useActiveThreadIdFromRoute(): ThreadId | null {
  return useParams({
    strict: false,
    select: (params) =>
      typeof params.threadId === "string" ? ThreadId.makeUnsafe(params.threadId) : null,
  });
}

function ThreadToastVisibleAutoDismiss({
  toastId,
  dismissAfterVisibleMs,
  respectFocus = true,
}: {
  toastId: ToastId;
  dismissAfterVisibleMs: number | undefined;
  /**
   * When true (default), the countdown pauses while the window doesn't have
   * focus or the tab is hidden — correct for in-DOM toasts in a browser tab.
   *
   * Set to false in the Electron desktop-overlay path: the VS Code
   * WebContentsView (Code-OSS) composites above the React renderer and
   * permanently steals window focus, so `document.hasFocus()` is always false
   * and the timer would never start. With respectFocus=false the countdown
   * runs unconditionally.
   */
  respectFocus?: boolean;
}) {
  useEffect(() => {
    if (!dismissAfterVisibleMs || dismissAfterVisibleMs <= 0) return;
    if (typeof window === "undefined" || typeof document === "undefined") return;

    let remainingMs = threadToastVisibleTimeoutRemainingMs.get(toastId) ?? dismissAfterVisibleMs;
    let startedAtMs: number | null = null;
    let timeoutId: number | null = null;
    let closed = false;

    const clearTimer = () => {
      if (timeoutId === null) return;
      window.clearTimeout(timeoutId);
      timeoutId = null;
    };

    const closeToast = () => {
      if (closed) return;
      closed = true;
      threadToastVisibleTimeoutRemainingMs.delete(toastId);
      toastManager.close(toastId);
    };

    const pause = () => {
      if (startedAtMs === null) return;
      remainingMs = Math.max(0, remainingMs - (Date.now() - startedAtMs));
      startedAtMs = null;
      clearTimer();
      threadToastVisibleTimeoutRemainingMs.set(toastId, remainingMs);
    };

    const start = () => {
      if (closed || startedAtMs !== null) return;
      if (remainingMs <= 0) {
        closeToast();
        return;
      }
      startedAtMs = Date.now();
      clearTimer();
      timeoutId = window.setTimeout(() => {
        remainingMs = 0;
        startedAtMs = null;
        closeToast();
      }, remainingMs);
    };

    if (!respectFocus) {
      // In the Electron overlay path, ignore focus/visibility entirely and
      // let the countdown run unconditionally.
      start();
      return () => {
        pause();
        clearTimer();
      };
    }

    const syncTimer = () => {
      const shouldRun = document.visibilityState === "visible" && document.hasFocus();
      if (shouldRun) {
        start();
        return;
      }
      pause();
    };

    syncTimer();
    document.addEventListener("visibilitychange", syncTimer);
    window.addEventListener("focus", syncTimer);
    window.addEventListener("blur", syncTimer);

    return () => {
      document.removeEventListener("visibilitychange", syncTimer);
      window.removeEventListener("focus", syncTimer);
      window.removeEventListener("blur", syncTimer);
      pause();
      clearTimer();
    };
  }, [dismissAfterVisibleMs, respectFocus, toastId]);

  return null;
}

function ToastProvider({ children, position = "top-right", ...props }: ToastProviderProps) {
  return (
    <Toast.Provider toastManager={toastManager} {...props}>
      {children}
      <Toasts position={position} />
    </Toast.Provider>
  );
}

function resolveToastAutoDismissDuration(toast: {
  data?: ThreadToastData | undefined;
  timeout?: number | undefined;
  type?: string | undefined;
}): number | undefined {
  if (toast.type === "loading") return undefined;
  if (typeof toast.data?.dismissAfterVisibleMs === "number") {
    return toast.data.dismissAfterVisibleMs;
  }
  if (typeof toast.timeout === "number" && toast.timeout > 0) {
    return toast.timeout;
  }
  return 5_000;
}

function Toasts({ position = "top-right" }: { position: ToastPosition }) {
  const { toasts } = Toast.useToastManager<ThreadToastData>();
  const activeThreadId = useActiveThreadIdFromRoute();
  const isTop = position.startsWith("top");
  const visibleToasts = toasts.filter(
    (toast) =>
      (toast as { transitionStatus?: string }).transitionStatus !== "ending" &&
      shouldRenderForActiveThread(toast.data, activeThreadId),
  );
  const isDesktopOverlayActive = useNotificationOverlayAdapter(visibleToasts, toastManager);

  useEffect(() => {
    const activeToastIds = new Set(toasts.map((toast) => toast.id));
    for (const toastId of threadToastVisibleTimeoutRemainingMs.keys()) {
      if (!activeToastIds.has(toastId)) {
        threadToastVisibleTimeoutRemainingMs.delete(toastId);
      }
    }
  }, [toasts]);

  if (isDesktopOverlayActive) {
    return (
      <>
        {visibleToasts.map((toast) => (
          <ThreadToastVisibleAutoDismiss
            dismissAfterVisibleMs={resolveToastAutoDismissDuration(toast)}
            key={toast.id}
            toastId={toast.id}
            // The Electron desktop overlay runs in a separate WebContentsView.
            // Code-OSS composites above the main renderer and permanently
            // holds focus → document.hasFocus() is always false → the normal
            // focus-aware timer never starts. Bypass focus checks here.
            respectFocus={false}
          />
        ))}
      </>
    );
  }

  const visibleToastLayout = buildVisibleToastLayout(visibleToasts);

  return (
    <Toast.Portal data-slot="toast-portal">
      <Toast.Viewport
        className={cn(
          "fixed z-50 mx-auto flex w-[calc(100%-var(--toast-inset)*2)] max-w-90 [--toast-header-offset:52px] [--toast-inset:--spacing(4)] sm:[--toast-inset:--spacing(8)]",
          // Vertical positioning
          "data-[position*=top]:top-[calc(var(--toast-inset)+var(--toast-header-offset))]",
          "data-[position*=bottom]:bottom-(--toast-inset)",
          // Horizontal positioning
          "data-[position*=left]:left-(--toast-inset)",
          "data-[position*=right]:right-(--toast-inset)",
          "data-[position*=center]:-translate-x-1/2 data-[position*=center]:left-1/2",
        )}
        data-position={position}
        data-slot="toast-viewport"
        style={
          {
            "--toast-frontmost-height": `${visibleToastLayout.frontmostHeight}px`,
          } as CSSProperties
        }
      >
        {visibleToastLayout.items.map(({ toast, visibleIndex, offsetY }) => {
          const Icon = toast.type ? TOAST_ICONS[toast.type as keyof typeof TOAST_ICONS] : null;
          const hideCollapsedContent = shouldHideCollapsedToastContent(
            visibleIndex,
            visibleToastLayout.items.length,
          );

          const isInteractive = Boolean(
            toast.actionProps ||
            (toast.type === "error" && typeof toast.description === "string") ||
            toast.data?.interactive,
          );

          return (
            <Toast.Root
              data-slot="toast-root"
              data-interactive={isInteractive ? "true" : "false"}
              className={cn(
                "absolute z-[calc(9999-var(--toast-index))] h-(--toast-calc-height) w-full select-none rounded-lg border bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-lg/5 [transition:transform_.5s_cubic-bezier(.22,1,.36,1),opacity_.5s,height_.15s] before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
                // Base positioning using data-position
                "data-[position*=right]:right-0 data-[position*=right]:left-auto",
                "data-[position*=left]:right-auto data-[position*=left]:left-0",
                "data-[position*=center]:right-0 data-[position*=center]:left-0",
                "data-[position*=top]:top-0 data-[position*=top]:bottom-auto data-[position*=top]:origin-top",
                "data-[position*=bottom]:top-auto data-[position*=bottom]:bottom-0 data-[position*=bottom]:origin-bottom",
                // Gap fill for hover
                "after:absolute after:left-0 after:h-[calc(var(--toast-gap)+1px)] after:w-full",
                "data-[position*=top]:after:top-full",
                "data-[position*=bottom]:after:bottom-full",
                // Define some variables
                // Base UI exposes a shared front-most height for the collapsed stack.
                // If that shared measurement is briefly stale, long content can render
                // outside the card until hover expands the toast and swaps to its own height.
                "[--toast-calc-height:max(var(--toast-frontmost-height,var(--toast-height)),var(--toast-height))] [--toast-gap:--spacing(3)] [--toast-peek:--spacing(3)] [--toast-scale:calc(max(0,1-(var(--toast-index)*.1)))] [--toast-shrink:calc(1-var(--toast-scale))]",
                // Define offset-y variable
                "data-[position*=top]:[--toast-calc-offset-y:calc(var(--toast-offset-y)+var(--toast-index)*var(--toast-gap)+var(--toast-swipe-movement-y))]",
                "data-[position*=bottom]:[--toast-calc-offset-y:calc(var(--toast-offset-y)*-1+var(--toast-index)*var(--toast-gap)*-1+var(--toast-swipe-movement-y))]",
                // Default state transform
                "data-[position*=top]:transform-[translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--toast-peek))+(var(--toast-shrink)*var(--toast-calc-height))))_scale(var(--toast-scale))]",
                "data-[position*=bottom]:transform-[translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--toast-peek))-(var(--toast-shrink)*var(--toast-calc-height))))_scale(var(--toast-scale))]",
                // Limited state
                "data-limited:opacity-0",
                // Expanded state
                "data-expanded:h-(--toast-height)",
                "data-position:data-expanded:transform-[translateX(var(--toast-swipe-movement-x))_translateY(var(--toast-calc-offset-y))]",
                // Starting and ending animations
                "data-[position*=top]:data-starting-style:transform-[translateY(calc(-100%-var(--toast-inset)))]",
                "data-[position*=bottom]:data-starting-style:transform-[translateY(calc(100%+var(--toast-inset)))]",
                "data-[position*=top]:data-[position*=right]:data-starting-style:transform-[translateX(calc(100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
                "data-ending-style:opacity-0",
                // Ending animations (direction-aware)
                "data-ending-style:not-data-limited:not-data-swipe-direction:transform-[translateY(calc(100%+var(--toast-inset)))]",
                "data-[position*=top]:data-[position*=right]:data-ending-style:not-data-limited:not-data-swipe-direction:transform-[translateX(calc(100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
                "data-ending-style:data-[swipe-direction=left]:transform-[translateX(calc(var(--toast-swipe-movement-x)-100%-var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
                "data-ending-style:data-[swipe-direction=right]:transform-[translateX(calc(var(--toast-swipe-movement-x)+100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
                "data-ending-style:data-[swipe-direction=up]:transform-[translateY(calc(var(--toast-swipe-movement-y)-100%-var(--toast-inset)))]",
                "data-ending-style:data-[swipe-direction=down]:transform-[translateY(calc(var(--toast-swipe-movement-y)+100%+var(--toast-inset)))]",
                // Ending animations (expanded)
                "data-expanded:data-ending-style:data-[swipe-direction=left]:transform-[translateX(calc(var(--toast-swipe-movement-x)-100%-var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
                "data-expanded:data-ending-style:data-[swipe-direction=right]:transform-[translateX(calc(var(--toast-swipe-movement-x)+100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
                "data-expanded:data-ending-style:data-[swipe-direction=up]:transform-[translateY(calc(var(--toast-swipe-movement-y)-100%-var(--toast-inset)))]",
                "data-expanded:data-ending-style:data-[swipe-direction=down]:transform-[translateY(calc(var(--toast-swipe-movement-y)+100%+var(--toast-inset)))]",
              )}
              data-position={position}
              key={toast.id}
              style={
                {
                  "--toast-index": visibleIndex,
                  "--toast-offset-y": `${offsetY}px`,
                } as CSSProperties
              }
              swipeDirection={
                position.includes("center")
                  ? [isTop ? "up" : "down"]
                  : position.includes("left")
                    ? ["left", isTop ? "up" : "down"]
                    : ["right", isTop ? "up" : "down"]
              }
              toast={toast}
            >
              <ThreadToastVisibleAutoDismiss
                dismissAfterVisibleMs={resolveToastAutoDismissDuration(toast)}
                toastId={toast.id}
              />
              <Toast.Content
                className={cn(
                  "pointer-events-auto relative flex flex-wrap items-center justify-end gap-1.5 overflow-hidden py-3 ps-3.5 pe-11 text-sm transition-opacity duration-250 data-expanded:opacity-100",
                  hideCollapsedContent &&
                    "not-data-expanded:pointer-events-none not-data-expanded:opacity-0",
                )}
              >
                <div className="flex min-w-0 flex-[1_1_10rem] gap-2">
                  {Icon && (
                    <div
                      className="flex items-center justify-center self-center [&>svg]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0"
                      data-slot="toast-icon"
                    >
                      <Icon className="in-data-[type=loading]:animate-spin in-data-[type=error]:text-destructive in-data-[type=info]:text-info in-data-[type=success]:text-success in-data-[type=warning]:text-warning in-data-[type=loading]:opacity-80" />
                    </div>
                  )}

                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-1">
                      <Toast.Title
                        className="min-w-0 wrap-anywhere font-medium"
                        data-slot="toast-title"
                      />
                      {toast.type === "error" && typeof toast.description === "string" && (
                        <CopyErrorButton text={toast.description} />
                      )}
                    </div>
                    <Toast.Description
                      className="min-w-0 select-text wrap-anywhere text-muted-foreground"
                      data-slot="toast-description"
                    />
                  </div>
                </div>
                {toast.actionProps && (
                  <Toast.Action className={toastActionClassName} data-slot="toast-action">
                    {toast.actionProps.children}
                  </Toast.Action>
                )}
                <DismissToastButton
                  onClick={() => {
                    toast.data?.onClose?.();
                    toastManager.close(toast.id);
                  }}
                />
              </Toast.Content>
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

function AnchoredToastProvider({ children, ...props }: Toast.Provider.Props) {
  return (
    <Toast.Provider toastManager={anchoredToastManager} {...props}>
      {children}
      <AnchoredToasts />
    </Toast.Provider>
  );
}

function AnchoredToasts() {
  const { toasts } = Toast.useToastManager<ThreadToastData>();
  const activeThreadId = useActiveThreadIdFromRoute();

  return (
    <Toast.Portal data-slot="toast-portal-anchored">
      <Toast.Viewport className="outline-none" data-slot="toast-viewport-anchored">
        {toasts
          .filter((toast) => shouldRenderForActiveThread(toast.data, activeThreadId))
          .map((toast) => {
            const Icon = toast.type ? TOAST_ICONS[toast.type as keyof typeof TOAST_ICONS] : null;
            const tooltipStyle = toast.data?.tooltipStyle ?? false;
            const positionerProps = toast.positionerProps;

            if (!positionerProps?.anchor) {
              return null;
            }

            return (
              <Toast.Positioner
                className="z-50 max-w-[min(--spacing(64),var(--available-width))]"
                data-slot="toast-positioner"
                key={toast.id}
                sideOffset={positionerProps.sideOffset ?? 4}
                toast={toast}
              >
                <Toast.Root
                  className={cn(
                    "relative text-balance border bg-popover not-dark:bg-clip-padding text-popover-foreground text-xs transition-[scale,opacity] before:pointer-events-none before:absolute before:inset-0 before:shadow-[0_1px_--theme(--color-black/4%)] data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
                    tooltipStyle
                      ? "rounded-md shadow-md/5 before:rounded-[calc(var(--radius-md)-1px)]"
                      : "rounded-lg shadow-lg/5 before:rounded-[calc(var(--radius-lg)-1px)]",
                  )}
                  data-slot="toast-popup"
                  data-interactive={toast.actionProps || toast.data?.interactive ? "true" : "false"}
                  toast={toast}
                >
                  {tooltipStyle ? (
                    <Toast.Content className="pointer-events-auto px-2 py-1">
                      <Toast.Title className="wrap-anywhere" data-slot="toast-title" />
                    </Toast.Content>
                  ) : (
                    <Toast.Content className="pointer-events-auto relative flex flex-wrap items-center justify-end gap-1.5 overflow-hidden py-3 ps-3.5 pe-11 text-sm">
                      <div className="flex min-w-0 flex-[1_1_10rem] gap-2">
                        {Icon && (
                          <div
                            className="flex items-center justify-center self-center [&>svg]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0"
                            data-slot="toast-icon"
                          >
                            <Icon className="in-data-[type=loading]:animate-spin in-data-[type=error]:text-destructive in-data-[type=info]:text-info in-data-[type=success]:text-success in-data-[type=warning]:text-warning in-data-[type=loading]:opacity-80" />
                          </div>
                        )}

                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex items-center gap-1">
                            <Toast.Title
                              className="min-w-0 wrap-anywhere font-medium"
                              data-slot="toast-title"
                            />
                            {toast.type === "error" && typeof toast.description === "string" && (
                              <CopyErrorButton text={toast.description} />
                            )}
                          </div>
                          <Toast.Description
                            className="min-w-0 select-text wrap-anywhere text-muted-foreground"
                            data-slot="toast-description"
                          />
                        </div>
                      </div>
                      {toast.actionProps && (
                        <Toast.Action className={toastActionClassName} data-slot="toast-action">
                          {toast.actionProps.children}
                        </Toast.Action>
                      )}
                      <DismissToastButton
                        onClick={() => {
                          toast.data?.onClose?.();
                          anchoredToastManager.close(toast.id);
                        }}
                      />
                    </Toast.Content>
                  )}
                </Toast.Root>
              </Toast.Positioner>
            );
          })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

export {
  ToastProvider,
  type ToastPosition,
  toastManager,
  AnchoredToastProvider,
  anchoredToastManager,
};
