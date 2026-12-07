import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { DiagnosticsSettings } from "../components/settings/DiagnosticsSettings";
import { Button } from "../components/ui/button";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useSettings } from "../hooks/useSettings";
import { environmentApi, environmentConfig } from "../connection/environmentApiRegistry";
import { missingRememberedProjectThread } from "../lib/projectSurfaceCoordinator";
import { isPopoutMode } from "../lib/utils";
import { appAtomRegistry } from "../state/atomRegistry";
import { applyThreadProjectionToAtoms, readModelStateAtom } from "../state/readModel";
import { projectsAtom, threadsAtom, threadsHydratedAtom } from "../state/threads";
import { useWorkspaceActiveProjectId, useRememberedThreadId } from "../state/workspaceShell";
import { composerDraftActions, createScopedComposerDraftActions } from "../state/composerDrafts";
import { useAtomValue } from "@effect/atom-react";
import { useWorkspaceShellStore } from "../workspaceShellStore";

function ChatIndexRouteView() {
  if (isPopoutMode()) {
    return (
      <div className="isolate flex h-screen min-h-0 min-w-0 flex-col overflow-y-auto overscroll-y-none bg-background text-foreground">
        <DiagnosticsSettings />
      </div>
    );
  }

  const activeProjectId = useWorkspaceActiveProjectId();
  const rememberedThreadId = useRememberedThreadId(activeProjectId);
  const projects = useAtomValue(projectsAtom);
  const threads = useAtomValue(threadsAtom);
  const hydrated = useAtomValue(threadsHydratedAtom);
  const settings = useSettings();
  const { handleNewThread } = useHandleNewThread();
  const navigate = useNavigate();
  const location = useLocation();

  const activeProject = activeProjectId
    ? (projects.find((project) => project.id === activeProjectId) ?? null)
    : null;
  const draftActions = activeProject?.environmentId
    ? createScopedComposerDraftActions(activeProject.environmentId)
    : composerDraftActions;
  const projectThreads = activeProject
    ? threads.filter(
        (thread) =>
          thread.projectId === activeProject.id &&
          thread.environmentId === activeProject.environmentId &&
          thread.archivedAt === null,
      )
    : [];

  const rememberedDraft = rememberedThreadId
    ? draftActions.getDraftThread(rememberedThreadId)
    : null;
  const isRememberedDraft = rememberedDraft?.projectId === activeProjectId;
  const isRememberedSaved = Boolean(
    rememberedThreadId && projectThreads.some((t) => t.id === rememberedThreadId),
  );

  const projectDraft = activeProjectId
    ? draftActions.getDraftThreadByProjectId(activeProjectId)
    : null;

  const projectEnvironmentId = activeProject?.environmentId;
  const missingThreadId =
    activeProjectId && hydrated && location.pathname === "/"
      ? missingRememberedProjectThread(
          activeProjectId,
          projectEnvironmentId,
          threads,
          rememberedThreadId,
        )
      : null;
  const rememberedLookup = useQuery({
    queryKey: ["resume-project-thread", projectEnvironmentId, activeProjectId, missingThreadId],
    queryFn:
      projectEnvironmentId && missingThreadId
        ? async () => {
            const api = await environmentApi(projectEnvironmentId);
            const startedAtSequence =
              appAtomRegistry.get(readModelStateAtom).environmentSnapshots?.[projectEnvironmentId]
                ?.snapshotSequence ?? 0;
            try {
              const projection = await api.orchestration.getThreadProjection({
                threadId: missingThreadId,
              });
              const { thread } = projection;
              return thread.projectId === activeProjectId &&
                thread.archivedAt === null &&
                thread.deletedAt === null
                ? { projection, startedAtSequence }
                : null;
            } catch (projectionError) {
              // The projection error can mean either deletion or a temporary
              // failure. Clear the pointer only after a successful lookup.
              const input = { threadIds: [missingThreadId] };
              if (
                environmentConfig(projectEnvironmentId)?.environment.capabilities.threadLinkMetadata
              ) {
                const matches = await api.orchestration.getThreadLinkMetadata(input);
                if (matches[missingThreadId]?.projectId !== activeProjectId) return null;
              } else {
                const titles = await api.orchestration.getThreadTitles(input);
                if (!Object.hasOwn(titles, missingThreadId)) return null;
              }
              throw projectionError;
            }
          }
        : skipToken,
    retry: false,
    gcTime: 0,
    // Confirm an absence with the server before clearing the saved pointer.
    refetchOnMount: "always",
  });

  const {
    data: restoredThread,
    isSuccess,
    isFetchedAfterMount,
    refetch: refetchRemembered,
  } = rememberedLookup;
  useEffect(() => {
    if (
      !activeProjectId ||
      !projectEnvironmentId ||
      !missingThreadId ||
      !isFetchedAfterMount ||
      !isSuccess
    )
      return;
    const store = useWorkspaceShellStore.getState();
    if (
      store.session.activeProjectId !== activeProjectId ||
      store.session.rememberedThreadIdByProjectId[activeProjectId] !== missingThreadId
    )
      return;
    if (restoredThread === null) {
      store.forgetRememberedThread(activeProjectId, missingThreadId);
    } else if (restoredThread) {
      const changedAt =
        appAtomRegistry.get(readModelStateAtom).environmentSnapshots?.[projectEnvironmentId]
          ?.olderSettled?.changes[`thread:${missingThreadId}`] ?? 0;
      if (changedAt > restoredThread.startedAtSequence) {
        void refetchRemembered();
      } else {
        applyThreadProjectionToAtoms(restoredThread.projection, projectEnvironmentId);
      }
    }
  }, [
    activeProjectId,
    projectEnvironmentId,
    missingThreadId,
    isFetchedAfterMount,
    isSuccess,
    restoredThread,
    refetchRemembered,
  ]);

  const targetThreadId =
    isRememberedDraft || isRememberedSaved
      ? rememberedThreadId
      : missingThreadId
        ? null
        : (projectDraft?.threadId ?? projectThreads[0]?.id ?? null);

  useEffect(() => {
    if (
      location.pathname === "/" &&
      activeProject?.environmentId &&
      targetThreadId &&
      useWorkspaceShellStore.getState().session.activeProjectId === activeProject.id
    ) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: activeProject.environmentId, threadId: targetThreadId },
        replace: true,
      });
    }
  }, [location.pathname, activeProject, targetThreadId, navigate]);

  // Agents opens on a new thread: with nothing to resume, start one instead of a dead end.
  const startedDraftForRef = useRef<string | null>(null);
  const shouldStartDraft =
    hydrated &&
    location.pathname === "/" &&
    !!activeProject?.environmentId &&
    !targetThreadId &&
    !missingThreadId;
  useEffect(() => {
    if (!shouldStartDraft || !activeProject) return;
    if (startedDraftForRef.current === activeProject.id) return;
    startedDraftForRef.current = activeProject.id;
    void handleNewThread(activeProject.id, {
      environmentId: activeProject.environmentId,
      ...(settings.defaultThreadEnvMode ? { envMode: settings.defaultThreadEnvMode } : {}),
    });
  }, [shouldStartDraft, activeProject, handleNewThread, settings.defaultThreadEnvMode]);

  if (missingThreadId && activeProjectId && rememberedLookup.isError) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-6 text-center">
        <div role="alert" className="space-y-3">
          <p>Could not restore your last conversation.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button type="button" onClick={() => void rememberedLookup.refetch()}>
              Retry
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                useWorkspaceShellStore
                  .getState()
                  .forgetRememberedThread(activeProjectId, missingThreadId);
              }}
            >
              Continue to Agents
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Until the workspace has hydrated, or while we are on our way to a thread, show nothing
  // rather than a "nothing selected" message that is replaced a moment later.
  if (!hydrated || (activeProject && (targetThreadId || shouldStartDraft || missingThreadId))) {
    return <div className="h-full min-h-0" aria-busy="true" />;
  }

  if (activeProject && projectThreads.length === 0) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center px-6 py-10">
        <div className="max-w-3xl text-center">
          <h1 className="text-balance text-3xl font-semibold tracking-tight text-foreground/90 sm:text-4xl">
            {`What should we build in ${activeProject.name}?`}
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-muted-foreground/60 sm:text-base">
            This project does not have any agent threads yet. Create the first thread when you are
            ready to start working with the project context and workspace tools.
          </p>
          <div className="mt-7 flex justify-center">
            <Button
              size="lg"
              className="rounded-full px-5"
              onClick={() =>
                void handleNewThread(activeProject.id, {
                  environmentId: activeProject.environmentId,
                  ...(settings.defaultThreadEnvMode
                    ? { envMode: settings.defaultThreadEnvMode }
                    : {}),
                })
              }
            >
              Create first thread
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 items-center justify-center p-6">
      <div className="max-w-md text-center">
        <p className="text-sm font-medium text-foreground/70">No agent thread selected</p>
        <p className="mt-2 text-sm text-muted-foreground/50">
          Pick a thread from the current project or create a new one from the Agents panel.
        </p>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
