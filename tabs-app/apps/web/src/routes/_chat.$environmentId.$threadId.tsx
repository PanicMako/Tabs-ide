import { appAtomRegistry } from "../state/atomRegistry";
import { readModelStateAtom } from "../state/readModel";
import {
  bindConnectedRemoteEnvironment,
  connectEnvironmentApi,
  environmentApi,
} from "../connection/environmentApiRegistry";
import { applyThreadProjectionToAtoms } from "../state/readModel";
import { EnvironmentId, ThreadId } from "@tabs/contracts";
import {
  createFileRoute,
  retainSearchParams,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as Schema from "effect/Schema";

import ChatView from "../components/ChatView";
import { isConversationPopout } from "../lib/utils";
import type { AgentsSplitWorkspaceProps } from "../components/agents/AgentsSplitWorkspace";
import { AgentsSplitWorkspace } from "../components/agents/AgentsSplitWorkspace";
import { RightPanelTabs } from "../components/RightPanelTabs";
import { useDraftThread } from "../state/composerDrafts";
import { projectScopeAtom } from "../state/customerProfiles";
import { threadsAtom, threadsHydratedAtom } from "../state/threads";
import { useAtomValue } from "@effect/atom-react";
import {
  type DiffRouteSearch,
  parseDiffRouteSearch,
  stripDiffSearchParams,
} from "../diffRouteSearch";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useThreadEnvironmentConnected } from "../hooks/useThreadTitleLookup";
import { Button } from "../components/ui/button";
import { Sheet, SheetPopup } from "../components/ui/sheet";
import { Sidebar, SidebarProvider, SidebarRail } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";
import { usePanelPresence, useSurfaceMotionSettings } from "~/panelAnimations";

function DetachedConversation({
  environmentId,
  routeThreadId,
  diffOpen,
  routedRightPanelOpen,
  onOpenDiff,
  onToggleRightPanel,
  hideCompanionToggle,
}: AgentsSplitWorkspaceProps) {
  return (
    <ChatView
      environmentId={environmentId}
      threadId={routeThreadId}
      diffOpen={diffOpen}
      routedRightPanelOpen={routedRightPanelOpen}
      onToggleDiff={onOpenDiff}
      onToggleRightPanel={onToggleRightPanel}
      hideCompanionToggle={hideCompanionToggle}
    />
  );
}
const ConversationWorkspace = memo(
  isConversationPopout ? DetachedConversation : AgentsSplitWorkspace,
);

const DIFF_INLINE_SIDEBAR_WIDTH_STORAGE_KEY = "chat_diff_sidebar_width";
const DIFF_INLINE_DEFAULT_WIDTH = "clamp(28rem,48vw,44rem)";
const DIFF_INLINE_SIDEBAR_MIN_WIDTH = 26 * 16;
const MIN_DOCKED_CONVERSATION_WIDTH = 480;
const sidebarWidthSchema = Schema.NullOr(Schema.Finite);
const COMPANION_EXIT_MS = 90;

function companionToggle(workspace: HTMLElement | null) {
  const triggers = workspace?.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="Toggle companion side panel"]',
  );
  return triggers && Array.from(triggers).find((button) => button.getClientRects().length > 0);
}

export const DiffPanelSheet = (props: {
  boundary: HTMLDivElement | null;
  children: ReactNode | ((present: boolean) => ReactNode);
  diffOpen: boolean;
  onCloseDiff: () => void;
  returnFocusTo?: () => HTMLElement | true;
  scopeKey?: string | undefined;
}) => {
  const maximized = useRightPanelStore((state) => state.maximized);
  const { active: motion } = useSurfaceMotionSettings();
  const exit = usePanelPresence(
    props.diffOpen,
    maximized,
    motion,
    props.scopeKey ?? null,
    COMPANION_EXIT_MS,
  );
  return (
    <Sheet
      open={props.diffOpen}
      onOpenChange={(open) => {
        if (!open) {
          if (maximized) {
            useRightPanelStore.getState().setMaximized(false);
            return;
          }
          props.onCloseDiff();
        }
      }}
    >
      <SheetPopup
        side="right"
        boundary={props.boundary}
        aria-label="Agents side panel"
        motion="css"
        showCloseButton={false}
        keepMounted
        finalFocus={props.returnFocusTo}
        style={{ transitionDuration: motion ? `${COMPANION_EXIT_MS}ms` : "0ms" }}
        className={cn(
          "p-0",
          motion ? "data-ending-style:translate-x-3" : "transition-none",
          exit.value ? "w-full max-w-none" : "w-[min(88%,820px)] max-w-[820px]",
        )}
      >
        {typeof props.children === "function" ? props.children(exit.present) : props.children}
      </SheetPopup>
    </Sheet>
  );
};

import { useRightPanelStore } from "~/stores/rightPanelStore";
import { consumeDesktopBrowserMaximize } from "~/components/desktop/desktopBrowserLinks";
import { registerLinkedCompanionHost } from "~/lib/openLinkedThreadInCompanion";
import { useCompanionSurfaceStore } from "~/stores/companionSurfaceStore";
import {
  registerCompanionPullRequestLinkHost,
  type PullRequestLinkTarget,
} from "../lib/openPullRequestLink";

export const DiffPanelInlineSidebar = (props: {
  panelOpen: boolean;
  onClose: () => void;
  onOpen: () => void;
  renderPanelContent: boolean;
  threadId?: ThreadId;
  environmentId?: EnvironmentId;
  linkedPullRequest: PullRequestLinkTarget | null;
  onClearLinkedPullRequest: () => void;
  width?: number | null;
  onResize?: (width: number) => void;
}) => {
  const maximized = useRightPanelStore((state) => state.maximized);
  const { panelOpen, onClose, onOpen, renderPanelContent, threadId, environmentId } = props;
  const { active: motion } = useSurfaceMotionSettings();
  const panelRef = useRef<HTMLDivElement>(null);
  const exit = usePanelPresence(
    panelOpen,
    maximized,
    motion,
    `${environmentId}:${threadId}`,
    COMPANION_EXIT_MS,
    panelRef,
  );
  const onOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        onOpen();
        return;
      }
      onClose();
    },
    [onClose, onOpen],
  );

  useEffect(() => {
    if (!panelOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (useRightPanelStore.getState().maximized) {
          e.preventDefault();
          useRightPanelStore.getState().setMaximized(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [panelOpen, onClose]);

  const resizable = useMemo(
    () => ({
      minWidth: DIFF_INLINE_SIDEBAR_MIN_WIDTH,
      ...(props.onResize ? { onResize: props.onResize } : {}),
      shouldAcceptWidth: ({ nextWidth, wrapper }: { nextWidth: number; wrapper: HTMLElement }) =>
        (wrapper.parentElement?.clientWidth ?? 0) - nextWidth >= MIN_DOCKED_CONVERSATION_WIDTH,
    }),
    [props.onResize],
  );

  return (
    <SidebarProvider
      defaultOpen={true}
      open={panelOpen}
      onOpenChange={onOpenChange}
      className={cn(
        "agents-inline-companion min-h-0 min-w-0 bg-transparent",
        exit.value
          ? cn("companion-expanded flex-1", panelOpen ? "relative" : "absolute inset-0")
          : "relative w-auto flex-none",
      )}
      data-companion-motion={motion ? "on" : "off"}
      style={
        {
          "--sidebar-width": props.width == null ? DIFF_INLINE_DEFAULT_WIDTH : `${props.width}px`,
          "--companion-exit-duration": `${COMPANION_EXIT_MS}ms`,
        } as React.CSSProperties
      }
    >
      <Sidebar
        ref={panelRef}
        side="right"
        collapsible="offcanvas"
        inert={!panelOpen}
        className={cn(
          "absolute h-full border-l border-border bg-card text-foreground z-30 shadow-2xl",
          !exit.value && "rounded-l-2xl border-y border-border overflow-hidden",
        )}
        resizable={!maximized && resizable}
      >
        {renderPanelContent ? (
          <RightPanelTabs
            visible={panelOpen}
            present={exit.present}
            mode="sidebar"
            threadId={threadId}
            environmentId={environmentId}
            linkedPullRequest={props.linkedPullRequest}
            onClearLinkedPullRequest={props.onClearLinkedPullRequest}
            onClose={onClose}
          />
        ) : null}
        {!maximized && <SidebarRail />}
      </Sidebar>
    </SidebarProvider>
  );
};

function ChatThreadRouteView() {
  const threadsHydrated = useAtomValue(threadsHydratedAtom);
  const navigate = useNavigate();
  const threadId = Route.useParams({
    select: (params) => ThreadId.makeUnsafe(params.threadId),
  });
  const environmentId = Route.useParams({
    select: (params) => EnvironmentId.makeUnsafe(params.environmentId),
  });
  const routeDiffOpen = Route.useSearch({ select: (search) => search.diff === "1" });
  const locationKey = useLocation({
    select: (location) => location.state.__TSR_key ?? location.href,
  });
  const [dismissedDiffLocation, setDismissedDiffLocation] = useState<string | null>(null);
  const threadExists = useAtomValue(threadsAtom, (threads) =>
    threads.some((thread) => thread.id === threadId && thread.environmentId === environmentId),
  );
  const scope = useAtomValue(projectScopeAtom);
  const draft = useDraftThread(threadId, environmentId);
  const knownProjectId = useAtomValue(readModelStateAtom, (state) =>
    scope.profile.machineIds === null || threadExists
      ? undefined
      : state.threads.find(
          (thread) => thread.id === threadId && thread.environmentId === environmentId,
        )?.projectId,
  );
  const denied =
    !scope.allowsEnvironment(environmentId) ||
    (knownProjectId !== undefined && !scope.allows(environmentId, knownProjectId)) ||
    (!threadExists && !!draft && !scope.allows(environmentId, draft.projectId));
  const routeThreadExists = !denied && (threadExists || !!draft);
  const diffOpen = routeDiffOpen && locationKey !== dismissedDiffLocation;
  const maximized = useRightPanelStore((state) => state.maximized);
  const [workspace, setWorkspace] = useState<HTMLDivElement | null>(null);
  const [shouldUseDiffSheet, setShouldUseDiffSheet] = useState(true);
  const [savedPanelWidth, setSavedPanelWidth] = useLocalStorage(
    DIFF_INLINE_SIDEBAR_WIDTH_STORAGE_KEY,
    null,
    sidebarWidthSchema,
  );
  const preferredPanelWidth =
    savedPanelWidth === null ? null : Math.max(DIFF_INLINE_SIDEBAR_MIN_WIDTH, savedPanelWidth);
  useLayoutEffect(() => {
    if (!workspace) return;
    const updateLayout = () => {
      // The conversation workspace already excludes the docked thread list.
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const panelWidth =
        preferredPanelWidth ?? Math.max(28 * rem, Math.min(window.innerWidth * 0.48, 44 * rem));
      setShouldUseDiffSheet(workspace.clientWidth - panelWidth < MIN_DOCKED_CONVERSATION_WIDTH);
    };
    updateLayout();
    const observer = new ResizeObserver(updateLayout);
    observer.observe(workspace);
    window.addEventListener("resize", updateLayout);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateLayout);
    };
  }, [workspace, preferredPanelWidth]);
  const previousPanelScope = useRef<string | null>(null);
  useEffect(() => {
    const scope = JSON.stringify([environmentId, threadId]);
    if (previousPanelScope.current === scope) return;
    previousPanelScope.current = scope;
    useRightPanelStore
      .getState()
      .setMaximized(consumeDesktopBrowserMaximize(environmentId, threadId));
  }, [environmentId, threadId]);
  const rightPanelStoreIsOpen = useRightPanelStore((s) => s.isOpen);
  const isRightPanelOpen = diffOpen || rightPanelStoreIsOpen;
  // TanStack Router keeps active route components mounted across param-only navigations
  // unless remountDeps are configured, so this stays warm across thread switches.
  const [hasOpenedPanel, setHasOpenedPanel] = useState(isRightPanelOpen);
  const [diffTargetThreadId, setDiffTargetThreadId] = useState<ThreadId | null>(null);
  const activeDiffThreadId = diffTargetThreadId ?? threadId;
  const companionScope = `${environmentId}:${activeDiffThreadId}`;
  const [linkedPullRequest, setLinkedPullRequest] = useState<{
    scope: string;
    target: PullRequestLinkTarget;
  } | null>(null);
  const clearLinkedPullRequest = useCallback(() => setLinkedPullRequest(null), []);
  const currentLinkedPullRequest =
    linkedPullRequest?.scope === companionScope ? linkedPullRequest.target : null;
  useEffect(() => {
    if (!routeThreadExists) return;
    return registerCompanionPullRequestLinkHost((target) => {
      setLinkedPullRequest({ scope: companionScope, target });
      useCompanionSurfaceStore.getState().open(companionScope, "pr");
      useRightPanelStore.getState().openPanel("pr");
      return true;
    });
  }, [companionScope, routeThreadExists]);

  useEffect(() => {
    if (!routeThreadExists) return;
    return registerLinkedCompanionHost((target) => {
      useCompanionSurfaceStore.getState().openLinkedThread(companionScope, target);
      useRightPanelStore.getState().openPanel("linked");
    });
  }, [companionScope, routeThreadExists]);

  const closePanel = useCallback(() => {
    const focusedInPanel = document.activeElement?.closest(".agents-inline-companion");
    if (diffOpen) setDismissedDiffLocation(locationKey);
    useRightPanelStore.getState().closePanel();
    if (workspace?.contains(focusedInPanel ?? null)) {
      requestAnimationFrame(() => {
        if (
          document.activeElement !== document.body &&
          !focusedInPanel?.contains(document.activeElement)
        )
          return;
        companionToggle(workspace)?.focus({ preventScroll: true });
      });
    }
    if (diffOpen) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
        replace: true,
        search: (previous) => ({ ...stripDiffSearchParams(previous), diff: undefined }),
      });
    }
  }, [diffOpen, environmentId, locationKey, navigate, threadId, workspace]);
  const returnSheetFocus = useCallback(() => companionToggle(workspace) ?? true, [workspace]);

  const openDiff = useCallback(() => {
    useRightPanelStore.getState().setActiveTab("diff");
    useRightPanelStore.getState().setIsOpen(true);
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return { ...rest, diff: "1" };
      },
    });
  }, [environmentId, navigate, threadId]);

  const toggleRightPanel = useCallback(() => {
    if (diffOpen || useRightPanelStore.getState().isOpen) {
      closePanel();
    } else {
      const moveFocus =
        !shouldUseDiffSheet &&
        document.activeElement?.matches('button[aria-label="Toggle companion side panel"]');
      useRightPanelStore.getState().openPanel();
      if (moveFocus) {
        requestAnimationFrame(() => {
          if (document.activeElement !== document.body) return;
          workspace
            ?.querySelector<HTMLElement>(
              '.agents-inline-companion [data-state="expanded"] .cd-grouped-bar :is([aria-selected="true"], [aria-label="All surfaces"])',
            )
            ?.focus({ preventScroll: true });
        });
      }
    }
  }, [closePanel, diffOpen, shouldUseDiffSheet, workspace]);

  useEffect(() => {
    if (isRightPanelOpen) {
      setHasOpenedPanel(true);
    }
  }, [isRightPanelOpen]);

  const [hydrationAttempt, setHydrationAttempt] = useState(0);
  const [hydrationError, setHydrationError] = useState<{ key: string; message: string } | null>(
    null,
  );
  const hydrationKey = JSON.stringify([environmentId, threadId, scope.profile.id]);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const ownerConnected = useThreadEnvironmentConnected(environmentId);
  useEffect(() => {
    if (!threadsHydrated || routeThreadExists || denied) return;
    let cancelled = false;
    const startedAtSequence =
      appAtomRegistry.get(readModelStateAtom).environmentSnapshots?.[environmentId]
        ?.snapshotSequence ?? 0;
    setHydrationError(null);
    setUnavailable(null);
    void environmentApi(environmentId)
      .then(async (api) => {
        // Opening a saved link can establish the connection. The registry then reruns this
        // effect, even if the new shell omits this older conversation.
        if (cancelled || !ownerConnected) return;
        const binding = bindConnectedRemoteEnvironment(environmentId);
        const projection = await api.orchestration.getThreadProjection({ threadId });
        if (cancelled || (binding && !binding.isCurrent())) return;
        if (!scope.allows(environmentId, projection.thread.projectId)) {
          setUnavailable(hydrationKey);
          return;
        }
        const changedAt =
          appAtomRegistry.get(readModelStateAtom).environmentSnapshots?.[environmentId]
            ?.olderSettled?.changes[`thread:${threadId}`] ?? 0;
        if (changedAt > startedAtSequence) {
          setHydrationAttempt((value) => value + 1);
          return;
        }
        applyThreadProjectionToAtoms(projection, environmentId);
      })
      .catch((cause) => {
        if (!cancelled)
          setHydrationError({
            key: hydrationKey,
            message: cause instanceof Error ? cause.message : String(cause),
          });
      });
    return () => {
      cancelled = true;
    };
  }, [
    environmentId,
    threadId,
    threadsHydrated,
    routeThreadExists,
    ownerConnected,
    hydrationAttempt,
    hydrationKey,
    denied,
    scope,
  ]);

  if (denied || (!routeThreadExists && unavailable === hydrationKey)) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm">
        <p role="status">This conversation is outside the current profile.</p>
        {!isConversationPopout && (
          <Button variant="outline" onClick={() => void navigate({ to: "/", replace: true })}>
            Back to workspace
          </Button>
        )}
      </div>
    );
  }

  if (!threadsHydrated || !routeThreadExists) {
    const error = hydrationError?.key === hydrationKey ? hydrationError.message : null;
    const retry = () => {
      if (ownerConnected) {
        setHydrationAttempt((value) => value + 1);
        return;
      }
      setHydrationError(null);
      void connectEnvironmentApi(environmentId).catch((cause: unknown) => {
        setHydrationError({
          key: hydrationKey,
          message: cause instanceof Error ? cause.message : String(cause),
        });
      });
    };
    return (
      <div
        className="flex flex-1 items-center justify-center p-6 text-sm"
        role={error ? "alert" : "status"}
      >
        {error ? (
          <div className="max-w-sm space-y-3 text-center">
            <p className="wrap-anywhere">{error}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={retry}>{ownerConnected ? "Retry" : "Reconnect"}</Button>
              <Button variant="outline" onClick={() => void navigate({ to: "/" })}>
                Back to tasks
              </Button>
            </div>
          </div>
        ) : (
          "Loading conversation…"
        )}
      </div>
    );
  }

  const shouldRenderPanelContent = isRightPanelOpen || hasOpenedPanel;

  return (
    <div ref={setWorkspace} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div
        className={
          !shouldUseDiffSheet && maximized && isRightPanelOpen
            ? "hidden"
            : "flex min-h-0 min-w-0 flex-1"
        }
      >
        <ConversationWorkspace
          environmentId={environmentId}
          routeThreadId={threadId}
          diffOpen={diffOpen}
          routedRightPanelOpen={diffOpen}
          onOpenDiff={openDiff}
          onCloseDiff={closePanel}
          onToggleRightPanel={toggleRightPanel}
          hideCompanionToggle={!shouldUseDiffSheet && isRightPanelOpen}
          onDiffThreadChange={setDiffTargetThreadId}
        />
      </div>
      {shouldUseDiffSheet ? (
        <DiffPanelSheet
          boundary={workspace?.closest<HTMLDivElement>("[data-agents-workspace]") ?? workspace}
          scopeKey={companionScope}
          diffOpen={isRightPanelOpen}
          onCloseDiff={closePanel}
          returnFocusTo={returnSheetFocus}
        >
          {(present) =>
            shouldRenderPanelContent ? (
              <RightPanelTabs
                visible={isRightPanelOpen}
                present={present}
                mode="sheet"
                threadId={activeDiffThreadId}
                environmentId={environmentId}
                linkedPullRequest={currentLinkedPullRequest}
                onClearLinkedPullRequest={clearLinkedPullRequest}
                onClose={closePanel}
              />
            ) : null
          }
        </DiffPanelSheet>
      ) : (
        <DiffPanelInlineSidebar
          panelOpen={isRightPanelOpen}
          onClose={closePanel}
          onOpen={toggleRightPanel}
          renderPanelContent={shouldRenderPanelContent}
          threadId={activeDiffThreadId}
          environmentId={environmentId}
          linkedPullRequest={currentLinkedPullRequest}
          onClearLinkedPullRequest={clearLinkedPullRequest}
          width={preferredPanelWidth}
          onResize={setSavedPanelWidth}
        />
      )}
    </div>
  );
}

export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  validateSearch: (search) => parseDiffRouteSearch(search),
  search: {
    middlewares: [retainSearchParams<DiffRouteSearch>(["diff"])],
  },
  component: ChatThreadRouteView,
});
