import { memo, useCallback, useDeferredValue, useEffect, useRef, useState } from "react";
import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { useActiveProjectTarget } from "~/hooks/useActiveProjectTarget";
import {
  EMPTY_COMPANION_WORKSPACE,
  useCompanionSurfaceStore,
} from "~/stores/companionSurfaceStore";
import {
  selectedTerminalSurfaceAttachmentFile,
  surfaceAttachmentFile,
} from "~/lib/threadSurfaceAttachment";
import { showCustomConfirm } from "~/lib/customConfirm";
import { isElectron } from "~/env";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { threadsAtom } from "~/state/threads";
import { appAtomRegistry } from "~/state/atomRegistry";
import { usePromptStashStore } from "~/promptStashStore";
import { useMessageQueueStore, getThreadQueuedMessages } from "~/stores/messageQueueStore";
import { useRightPanelStore, type RightPanelTab } from "~/stores/rightPanelStore";
import { PromptStashPanel } from "./chat/PromptStashPanel";
import { MessageQueuePanel } from "./chat/MessageQueuePanel";
import { CompanionBrowserPanel } from "./agents/companion/CompanionBrowserPanel";
import { CompanionFilesPanel } from "./agents/companion/CompanionFilesPanel";
import { CompanionTerminalPanel } from "./agents/companion/CompanionTerminalPanel";
import { CompanionDevicePanel, closeDeviceTab } from "./device/DevicePanel";
import { DeviceComparisonResultPanel } from "./device/DeviceComparisonPanel";
import type { PullRequestLinkTarget } from "../lib/openPullRequestLink";
import { LinkedPullRequestPanel } from "./git/LinkedPullRequestPanel";
import { CompanionPRPanel } from "./agents/companion/CompanionPRPanel";
import type { DiffPanelMode } from "./DiffPanelShell";
import {
  isNativeBrowserRecordingActive,
  stopNativeBrowserRecording,
} from "./NativePreviewAutomationHost";
import { CompanionDiffPanel } from "./agents/companion/CompanionDiffPanel";
import { CompanionDesignShell } from "./agents/companion/designs/CompanionDesignShell";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import SideChatPane from "./chat/SideChatPane";
import { LinkedCompanionThread } from "./chat/LinkedThreadsHost";
import {
  deleteSideChatThread,
  isUnusedSideChat,
  readSideChatSettings,
  sideChatDisabledReason,
  startSideChat,
} from "./chat/useSideChat";
import { serverConfigAtom } from "~/state/settings";
import { toastManager } from "./ui/toast";

export interface RightPanelTabsProps {
  mode: DiffPanelMode;
  threadId?: ThreadId | null | undefined;
  environmentId?: EnvironmentId | null | undefined;
  onClose: () => void;
  visible?: boolean;
  present?: boolean;
  linkedPullRequest?: PullRequestLinkTarget | null;
  onClearLinkedPullRequest?: () => void;
}

export const RightPanelTabs = memo(function RightPanelTabs({
  mode,
  threadId,
  environmentId,
  onClose,
  visible = true,
  present = visible,
  linkedPullRequest,
  onClearLinkedPullRequest,
}: RightPanelTabsProps) {
  const navigate = useNavigate();
  const maximized = useRightPanelStore((state) => state.maximized);
  const setMaximized = useRightPanelStore((state) => state.setMaximized);
  const choosing = useRightPanelStore((state) => state.choosingSurface);
  const setChoosing = useRightPanelStore((state) => state.setChoosingSurface);
  const activeTab = useRightPanelStore((state) => state.activeTab);
  const setActiveTab = useRightPanelStore((state) => state.setActiveTab);

  const stashes = usePromptStashStore((state) => state.entries);
  const queuedMessages = useMessageQueueStore((state) =>
    getThreadQueuedMessages(state.queueByThread, threadId),
  );
  const serverThread = useAtomValue(threadsAtom, (threads) =>
    threads.find(
      (thread) =>
        thread.id === threadId && (environmentId == null || thread.environmentId === environmentId),
    ),
  );
  const serverQueuedCount = serverThread?.queuedRuns?.length ?? 0;
  const serverMessageIds = new Set(serverThread?.queuedRuns?.map((r) => r.userMessageId));
  const pendingLocalCount = queuedMessages.filter((m) => !serverMessageIds.has(m.id as any)).length;
  const totalQueuedCount = serverQueuedCount + pendingLocalCount;

  const shouldUseDragRegion = isElectron && mode !== "sheet";
  // Read only: ChatView already keeps the config fresh, and a bare panel must not fetch it.
  const serverConfig = useAtomValue(serverConfigAtom);
  // T3's rule: a side chat forks an existing thread, so a draft, a side chat and a subagent get none.
  const sideChatReason = sideChatDisabledReason({
    parent: serverThread,
    capable:
      serverConfig === null ? undefined : serverConfig.environment.capabilities.sideChats === true,
  });
  const disabledSurfaces = sideChatReason === null ? undefined : { sidechat: sideChatReason };

  const target = useActiveProjectTarget(threadId, environmentId);
  const scope = `${environmentId ?? target?.environmentId ?? "local"}:${threadId ?? target?.projectId ?? "projectless"}`;
  const workspace = useCompanionSurfaceStore(
    (state) => state.workspaces[scope] ?? EMPTY_COMPANION_WORKSPACE,
  );
  const active = workspace.tabs.find((tab) => tab.id === workspace.activeId);
  // Paint the panel controls before mounting the active tool. Hide native views on the
  // urgent close path so they never cover the conversation while the panel exits.
  const deferredScope = useDeferredValue(visible ? scope : null, null);
  const showLiveSurface = visible && deferredScope === scope;
  const [shownScope, setShownScope] = useState<string | null>(null);
  useEffect(() => {
    if (showLiveSurface) setShownScope(scope);
  }, [scope, showLiveSurface]);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (!visible) return;
    if (previousScope.current !== scope) {
      previousScope.current = scope;
      if (active) {
        setActiveTab(active.kind);
        return;
      }
    }
    if (choosing || active?.kind === activeTab) return;
    const store = useCompanionSurfaceStore.getState();
    const existing = workspace.tabs.find((tab) => tab.kind === activeTab);
    if (existing) store.activate(scope, existing.id);
    // A side chat tab exists only for a thread that was forked; there is nothing to open blank.
    else if (activeTab === "sidechat" || activeTab === "linked") setChoosing(true);
    else store.open(scope, activeTab);
  }, [
    active?.kind,
    activeTab,
    choosing,
    scope,
    workspace.tabs,
    setActiveTab,
    setChoosing,
    visible,
  ]);

  const handleSelectTab = useCallback(
    (tab: RightPanelTab) => {
      if (tab === "linked") return;
      if (tab === "sidechat") {
        if (sideChatReason !== null) {
          toastManager.add({
            type: "info",
            title: "Side chat unavailable",
            description: sideChatReason,
          });
          return;
        }
        // Open the new conversation once the fork reaches this client.
        const parentThreadId = threadId ?? null;
        const resolvedEnvironmentId = environmentId ?? target?.environmentId ?? undefined;
        void startSideChat({
          environmentId: resolvedEnvironmentId,
          parentThreadId,
          settings: readSideChatSettings(scope),
          navigate: (childId) => {
            if (resolvedEnvironmentId)
              void navigate({
                to: "/$environmentId/$threadId",
                params: { environmentId: resolvedEnvironmentId, threadId: childId },
              });
          },
          onError: (description) =>
            toastManager.add({ type: "error", title: "Could not start a side chat", description }),
        });
        return;
      }
      useCompanionSurfaceStore.getState().open(scope, tab);
      setActiveTab(tab);
      setChoosing(false);
    },
    [
      navigate,
      scope,
      setActiveTab,
      setChoosing,
      threadId,
      environmentId,
      target?.environmentId,
      sideChatReason,
    ],
  );
  const handleSelectInstance = (id: string) => {
    const tab = workspace.tabs.find((item) => item.id === id);
    if (!tab) return;
    useCompanionSurfaceStore.getState().activate(scope, id);
    setActiveTab(tab.kind);
    setChoosing(false);
  };
  const handleCloseInstance = async (id: string) => {
    const tab = workspace.tabs.find((item) => item.id === id);
    if (
      tab?.draftContents !== undefined &&
      !(await showCustomConfirm("Discard this file's unsaved changes?"))
    )
      return;
    if (tab?.kind === "browser" && target && window.desktopBridge) {
      const sessionId = `agents-surface-${id}`;
      if (isNativeBrowserRecordingActive(target.projectId, sessionId)) {
        if (
          !(await showCustomConfirm("Stop and save the recording before closing this browser tab?"))
        )
          return;
        try {
          await stopNativeBrowserRecording(window.desktopBridge, target.projectId, sessionId);
        } catch {
          return;
        }
      }
      void window.desktopBridge
        .destroyBrowserSession?.({ projectId: target.projectId, sessionId })
        .catch(() => undefined);
    }
    if (tab?.kind === "sidechat" && tab.sideChatThreadId) {
      // Closing a side chat nobody wrote in deletes it; a used one stays, listed in thread details.
      const owner = environmentId ?? target?.environmentId;
      const sideChat = appAtomRegistry
        .get(threadsAtom)
        .find((item) => item.id === tab.sideChatThreadId && item.environmentId === owner);
      if (owner && sideChat?.isSideChat && isUnusedSideChat(sideChat)) {
        void deleteSideChatThread(owner, sideChat.id).catch(() => undefined);
      }
    }
    if (tab?.kind === "device")
      void closeDeviceTab(environmentId ?? target?.environmentId, tab, threadId);
    if (tab?.kind === "pr") onClearLinkedPullRequest?.();
    useCompanionSurfaceStore.getState().close(scope, id);
    if (useRightPanelStore.getState().choosingSurface) return;
    // Closing a tab stays with its kind: the next browser page, the next terminal. When the last
    // one of that kind closes, the panel goes home rather than jumping to an unrelated surface.
    const next = useCompanionSurfaceStore.getState().workspaces[scope];
    const sibling =
      tab && tab.id === workspace.activeId
        ? next?.tabs.find((item) => item.kind === tab.kind)
        : next?.tabs.find((item) => item.id === next.activeId);
    if (sibling) {
      useCompanionSurfaceStore.getState().activate(scope, sibling.id);
      setActiveTab(sibling.kind);
      setChoosing(false);
    } else setChoosing(true);
  };

  const handleFocusKind = (kind: RightPanelTab) => {
    const existing =
      workspace.tabs.find((tab) => tab.kind === kind && tab.id === workspace.activeId) ??
      workspace.tabs.find((tab) => tab.kind === kind);
    if (existing) handleSelectInstance(existing.id);
    else handleSelectTab(kind);
  };
  const counts = { stash: stashes.length, queue: totalQueuedCount };
  const panelEnvironmentId = environmentId ?? target?.environmentId;

  if (!present) return null;
  const showBody = showLiveSurface || (!visible && shownScope === scope);
  const body =
    !active || !showBody ? null : active.kind === "diff" ? (
      <CompanionDiffPanel threadId={threadId} />
    ) : active.kind === "browser" ? (
      showLiveSurface ? (
        <CompanionBrowserPanel
          key={active.id}
          surface={active}
          scope={scope}
          threadId={threadId}
          environmentId={panelEnvironmentId}
        />
      ) : null
    ) : active.kind === "device" ? (
      active.deviceComparisonResult ? (
        threadId && panelEnvironmentId ? (
          <DeviceComparisonResultPanel
            key={active.id}
            environmentId={panelEnvironmentId}
            projectId={target?.projectId}
            threadId={threadId}
            reference={active.deviceComparisonResult}
            visible={visible}
          />
        ) : null
      ) : (
        <CompanionDevicePanel
          key={active.id}
          surface={active}
          scope={scope}
          threadId={threadId}
          environmentId={panelEnvironmentId}
          visible={visible}
        />
      )
    ) : active.kind === "files" ? (
      <CompanionFilesPanel key={active.id} surface={active} scope={scope} threadId={threadId} />
    ) : active.kind === "terminal" ? (
      <CompanionTerminalPanel
        threadId={threadId}
        environmentId={panelEnvironmentId}
        visible={visible}
        agentCommandsAvailable={
          serverThread !== undefined && serverThread.environmentId === panelEnvironmentId
        }
      />
    ) : active.kind === "pr" ? (
      linkedPullRequest ? (
        <div className="companion-workspace overflow-auto">
          <LinkedPullRequestPanel target={linkedPullRequest} onBack={onClearLinkedPullRequest} />
        </div>
      ) : (
        <CompanionPRPanel key={threadId} threadId={threadId} />
      )
    ) : active.kind === "linked" ? (
      showLiveSurface && active.linkedThread ? (
        <LinkedCompanionThread key={active.id} target={active.linkedThread} />
      ) : null
    ) : active.kind === "sidechat" ? (
      threadId && (environmentId ?? target?.environmentId) && active.sideChatThreadId ? (
        <SideChatPane
          key={active.id}
          environmentId={(environmentId ?? target?.environmentId)!}
          parentThreadId={threadId}
          threadId={active.sideChatThreadId as ThreadId}
          onDeleted={() => {
            void handleCloseInstance(active.id);
          }}
        />
      ) : null
    ) : active.kind === "stash" ? (
      <div className="companion-workspace">
        <PromptStashPanel
          variant="ledger"
          activeThreadId={threadId}
          currentEnvironmentId={environmentId}
          onLoadedIntoComposer={onClose}
        />
      </div>
    ) : (
      <div className="companion-workspace">
        <CompanionQueueSurface threadId={threadId} environmentId={environmentId} />
      </div>
    );

  return (
    <div
      data-companion-design="grouped"
      data-companion-scope={scope}
      className="companion-frame flex h-full min-w-0 flex-col bg-background text-foreground"
    >
      <CompanionDesignShell
        instances={workspace.tabs}
        attachmentFor={
          target && threadId
            ? (id) => {
                const tab = workspace.tabs.find((item) => item.id === id);
                const location = {
                  environmentId: environmentId ?? target.environmentId,
                  projectId: target.projectId,
                  threadId,
                };
                if (tab?.kind === "terminal")
                  return selectedTerminalSurfaceAttachmentFile(location);
                return tab ? surfaceAttachmentFile(location, tab) : null;
              }
            : undefined
        }
        activeId={workspace.activeId}
        choosing={choosing}
        counts={counts}
        disabledSurfaces={disabledSurfaces}
        dragRegion={shouldUseDragRegion}
        maximized={maximized}
        projectName={target?.projectName}
        onToggleMaximized={() => setMaximized(!maximized)}
        onClosePanel={onClose}
        onOpen={handleSelectTab}
        onFocusKind={handleFocusKind}
        onSelectInstance={handleSelectInstance}
        onRenameInstance={(id, title) =>
          useCompanionSurfaceStore.getState().update(scope, id, { title })
        }
        onCloseInstance={(id) => {
          void handleCloseInstance(id);
        }}
        onChooserChange={setChoosing}
        body={body}
      />
    </div>
  );
});

/** The queue surface. Removing the only message of a thread that never started returns to a
 * fresh new thread, so this is the one surface that needs the router. */
function CompanionQueueSurface({
  threadId,
  environmentId,
}: {
  threadId?: ThreadId | null | undefined;
  environmentId?: EnvironmentId | null | undefined;
}) {
  const { handleNewThread } = useHandleNewThread();
  return (
    <MessageQueuePanel
      variant="ledger"
      activeThreadId={threadId}
      environmentId={environmentId}
      onThreadDiscarded={({ projectId, environmentId: owner }) => {
        void handleNewThread(projectId, owner ? { environmentId: owner } : undefined);
      }}
    />
  );
}
