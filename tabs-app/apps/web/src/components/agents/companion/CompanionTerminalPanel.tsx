import { memo, useCallback, useId, useMemo, useRef, useState } from "react";
import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { CompanionEmpty } from "./CompanionChrome";
import { useSettings } from "~/hooks/useSettings";
import { useThreadTerminalState, terminalActions } from "~/state/terminal";
import { useActiveProjectTarget } from "~/hooks/useActiveProjectTarget";
import { useComposerDraftStore } from "~/composerDraftStore";
import { scopedComposerThreadId } from "~/state/composerDrafts";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { toastManager } from "~/components/ui/toast";
import { projectScriptRuntimeEnv } from "~/projectScripts";
import ThreadTerminalDrawer from "~/components/ThreadTerminalDrawer";
import {
  ActivityIcon,
  RotateCcwIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
} from "lucide-react";
import { AgentCommandsPanel } from "~/components/chat/AgentCommands";
import { useWorkspaceAppearanceStore } from "~/stores/workspaceAppearanceStore";
import { useT } from "~/i18n/I18nProvider";
import { MAX_TERMINALS_PER_GROUP, type TerminalSplitDirection } from "~/types";
import { SurfaceSubTabs, type SubTab } from "./designs/shared";
import { showCustomConfirm } from "~/lib/customConfirm";
import { terminalSurfaceAttachmentFile } from "~/lib/threadSurfaceAttachment";

function createTerminalId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `terminal-${crypto.randomUUID()}`
    : `terminal-${Math.random().toString(36).slice(2, 10)}`;
}

export interface CompanionTerminalPanelProps {
  threadId?: ThreadId | null | undefined;
  environmentId?: EnvironmentId | null | undefined;
  visible?: boolean;
  agentCommandsAvailable?: boolean;
}

export const CompanionTerminalPanel = memo(function CompanionTerminalPanel({
  threadId,
  environmentId,
  visible = true,
  agentCommandsAvailable = false,
}: CompanionTerminalPanelProps) {
  const t = useT();
  const [showCommands, setShowCommands] = useState(false);
  const commandsRegionId = useId();
  const commandsTrigger = useRef<HTMLButtonElement>(null);
  const commandLocation = useWorkspaceAppearanceStore((state) => state.agentCommandLocation);
  const hasCommands = agentCommandsAvailable && commandLocation !== "dock";
  const commandsOpen = hasCommands && showCommands;
  const target = useActiveProjectTarget(threadId, environmentId);
  const confirmTerminalClose = useSettings((settings) => settings.confirmTerminalClose);
  const effectiveThreadId = threadId ?? target?.threadId ?? null;
  const runtimeEnv = useMemo(
    () =>
      target
        ? projectScriptRuntimeEnv({ project: { cwd: target.projectCwd }, worktreePath: target.cwd })
        : {},
    [target?.cwd, target?.projectCwd],
  );
  const terminalState = useThreadTerminalState(effectiveThreadId);
  const [focusRequestId, setFocusRequestId] = useState(0);
  const hasReachedSplitLimit =
    (terminalState?.terminalGroups.find((group) => group.id === terminalState.activeTerminalGroupId)
      ?.terminalIds.length ?? 0) >= MAX_TERMINALS_PER_GROUP;

  const handleSplit = useCallback(
    (direction: TerminalSplitDirection) => {
      if (!effectiveThreadId || !terminalState || hasReachedSplitLimit) return;
      const terminalId = createTerminalId();
      terminalActions.split(effectiveThreadId, terminalId, direction);
      setShowCommands(false);
      setFocusRequestId((n) => n + 1);
    },
    [effectiveThreadId, hasReachedSplitLimit, terminalState],
  );

  const handleNew = useCallback(() => {
    if (!effectiveThreadId || !terminalState) return;
    const terminalId = createTerminalId();
    terminalActions.new(effectiveThreadId, terminalId);
    setShowCommands(false);
    setFocusRequestId((n) => n + 1);
  }, [effectiveThreadId, terminalState]);

  const handleActiveChange = useCallback(
    (terminalId: string) => {
      if (!effectiveThreadId) return;
      terminalActions.setActive(effectiveThreadId, terminalId);
      setShowCommands(false);
    },
    [effectiveThreadId],
  );

  const handleClose = useCallback(
    (terminalId: string) => {
      if (!effectiveThreadId || !target) return;
      void environmentApi(target.environmentId)
        .then(async (api) => {
          await api.terminal.close({
            threadId: effectiveThreadId,
            terminalId,
            deleteHistory: true,
          });
          terminalActions.close(effectiveThreadId, terminalId);
        })
        .catch((error: unknown) =>
          toastManager.add({
            type: "error",
            title: "Could not close terminal",
            description: error instanceof Error ? error.message : String(error),
          }),
        );
    },
    [effectiveThreadId, target],
  );

  const handleKill = useCallback(
    (terminalId: string) => {
      if (!effectiveThreadId || !target) return;
      void environmentApi(target.environmentId)
        .then(async (api) => {
          await api.terminal.close({
            threadId: effectiveThreadId,
            terminalId,
            deleteHistory: true,
          });
          terminalActions.close(effectiveThreadId, terminalId);
          terminalActions.new(effectiveThreadId, createTerminalId());
          setShowCommands(false);
          setFocusRequestId((n) => n + 1);
        })
        .catch((error: unknown) =>
          toastManager.add({
            type: "error",
            title: "Could not restart terminal",
            description: error instanceof Error ? error.message : String(error),
          }),
        );
    },
    [effectiveThreadId, target],
  );

  if (!effectiveThreadId || !target || !terminalState) {
    return (
      <CompanionEmpty kind="terminal" title="A shell for this thread">
        Start a thread in a project to open its terminal.
      </CompanionEmpty>
    );
  }

  // Sessions are page-style tabs, like browser tabs, instead of the drawer's own floating
  // controls and side list.
  const sessionTabs: SubTab[] = terminalGroups(terminalState).map((group, index) => {
    const labels = group.map(
      (id) =>
        terminalState.terminalLabels?.[id] ??
        `Terminal ${terminalState.terminalIds.indexOf(id) + 1}`,
    );
    return {
      id: group.includes(terminalState.activeTerminalId)
        ? terminalState.activeTerminalId
        : group[0]!,
      label: group.length > 1 ? labels.join(" | ") : (labels[0] ?? `Terminal ${index + 1}`),
      title: `${labels.join(" | ")} · ${target.cwd}`,
      busy: group.some((id) => terminalState.runningTerminalIds?.includes(id)),
    };
  });
  return (
    <div
      className="companion-workspace"
      data-terminal-thread-id={effectiveThreadId}
      data-terminal-environment-id={target.environmentId ?? ""}
    >
      <SurfaceSubTabs
        label="Terminal sessions"
        tabs={sessionTabs}
        activeId={terminalState.activeTerminalId}
        attachmentFor={
          environmentId === undefined || environmentId === target.environmentId
            ? (id) =>
                terminalSurfaceAttachmentFile(
                  {
                    environmentId: target.environmentId,
                    projectId: target.projectId,
                    threadId: effectiveThreadId,
                  },
                  id,
                )
            : undefined
        }
        onSelect={handleActiveChange}
        onClose={async (id) => {
          const group = terminalGroups(terminalState).find((item) => item.includes(id)) ?? [id];
          const running = group.some((terminalId) =>
            terminalState.runningTerminalIds?.includes(terminalId),
          );
          if (
            confirmTerminalClose &&
            !(await showCustomConfirm(
              running
                ? "Close this terminal? Its running process will stop."
                : "Close this terminal?",
            ))
          )
            return;
          for (const terminalId of group) handleClose(terminalId);
        }}
        onNew={handleNew}
        newLabel="New terminal"
        actions={
          <>
            {hasCommands && (
              <button
                type="button"
                ref={commandsTrigger}
                className="cd-icon aria-pressed:bg-muted"
                aria-label={t("Agent commands")}
                title={t("Agent commands")}
                aria-pressed={commandsOpen}
                aria-controls={commandsOpen && visible ? commandsRegionId : undefined}
                onClick={() => setShowCommands((open) => !open)}
              >
                <ActivityIcon aria-hidden="true" size={14} />
              </button>
            )}
            <button
              type="button"
              className="cd-icon"
              aria-label="Split terminal horizontally"
              title="Split terminal horizontally"
              disabled={hasReachedSplitLimit}
              onClick={() => handleSplit("horizontal")}
            >
              <SquareSplitHorizontalIcon aria-hidden="true" size={14} />
            </button>
            <button
              type="button"
              className="cd-icon"
              aria-label="Split terminal vertically"
              title="Split terminal vertically"
              disabled={hasReachedSplitLimit}
              onClick={() => handleSplit("vertical")}
            >
              <SquareSplitVerticalIcon aria-hidden="true" size={14} />
            </button>
            <button
              type="button"
              className="cd-icon"
              aria-label="Restart terminal"
              title="Restart terminal (kill process and start again)"
              onClick={() => handleKill(terminalState.activeTerminalId)}
            >
              <RotateCcwIcon aria-hidden="true" size={14} />
            </button>
          </>
        }
      />
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div
          className={
            commandsOpen ? "invisible flex min-h-0 min-w-0 flex-1" : "flex min-h-0 min-w-0 flex-1"
          }
          inert={commandsOpen}
        >
          <ThreadTerminalDrawer
            environmentId={target.environmentId}
            runtimeEnv={runtimeEnv}
            threadId={effectiveThreadId}
            cwd={target.cwd}
            variant="embedded"
            height={400}
            showControls={false}
            terminalIds={terminalState.terminalIds}
            activeTerminalId={terminalState.activeTerminalId}
            terminalGroups={terminalState.terminalGroups}
            activeTerminalGroupId={terminalState.activeTerminalGroupId}
            focusRequestId={focusRequestId}
            onSplitTerminal={handleSplit}
            onNewTerminal={handleNew}
            onActiveTerminalChange={handleActiveChange}
            onCloseTerminal={handleClose}
            onKillTerminal={handleKill}
            onHeightChange={() => {}}
            onAddTerminalContext={(selection) => {
              const composerId = target.environmentId
                ? scopedComposerThreadId(target.environmentId, effectiveThreadId)
                : effectiveThreadId;
              useComposerDraftStore.getState().addTerminalContext(composerId, {
                id: crypto.randomUUID(),
                threadId: composerId,
                createdAt: new Date().toISOString(),
                ...selection,
              });
            }}
          />
        </div>
        {commandsOpen && visible && (
          <div
            id={commandsRegionId}
            className="absolute inset-0 flex min-h-0 min-w-0 flex-col"
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              event.stopPropagation();
              setShowCommands(false);
              commandsTrigger.current?.focus();
            }}
          >
            <AgentCommandsPanel
              threadId={effectiveThreadId}
              environmentId={target.environmentId ?? undefined}
            />
          </div>
        )}
      </div>
    </div>
  );
});

/** Terminal ids grouped the way they render: split panes share a group, every other id stands alone. */
function terminalGroups(state: {
  terminalIds: string[];
  terminalGroups?: ReadonlyArray<{ terminalIds: string[] }> | undefined;
}): string[][] {
  const known = new Set(state.terminalIds);
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const group of state.terminalGroups ?? []) {
    const ids = group.terminalIds.filter((id) => known.has(id) && !seen.has(id));
    ids.forEach((id) => seen.add(id));
    if (ids.length) groups.push(ids);
  }
  for (const id of state.terminalIds) if (!seen.has(id)) groups.push([id]);
  return groups;
}
