import type { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { getPrimaryEnvironmentId } from "../connection/environmentApiRegistry";
import { appAtomRegistry } from "../state/atomRegistry";
import {
  createScopedComposerDraftActions,
  scopedComposerProjectId,
  scopedComposerThreadId,
} from "../state/composerDrafts";
import { projectsAtom, threadsAtom } from "../state/threads";
import { useMessageQueueStore } from "../stores/messageQueueStore";
import type { Project } from "../types";
import { useWorkspaceShellStore } from "../workspaceShellStore";
import {
  activateProjectSurface,
  type ActivateProjectSurfaceOptions,
} from "./projectSurfaceCoordinator";
import { newThreadId } from "./utils";

type TransferProjectRef = { environmentId: EnvironmentId; projectId: ProjectId };

function waitForProject(ref: TransferProjectRef): Promise<Project> {
  const find = () =>
    appAtomRegistry
      .get(projectsAtom)
      .find(
        (project) => project.id === ref.projectId && project.environmentId === ref.environmentId,
      );
  const existing = find();
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const finish = (project: Project | undefined) => {
      unsubscribe();
      clearTimeout(timer);
      if (project) resolve(project);
      else reject(new Error("The destination project has not appeared in the workspace."));
    };
    const unsubscribe = appAtomRegistry.subscribe(projectsAtom, () => {
      const project = find();
      if (project) finish(project);
    });
    const timer = setTimeout(() => finish(find()), 10_000);
  });
}

function readTransferDraft(source: TransferProjectRef, threadId: ThreadId) {
  const store = useComposerDraftStore.getState();
  const projectKey = scopedComposerProjectId(source.environmentId, source.projectId);
  const threadKey = scopedComposerThreadId(source.environmentId, threadId);
  if (store.projectDraftThreadIdByProjectId[projectKey] === threadKey) {
    const metadata = store.draftThreadsByThreadId[threadKey];
    if (metadata?.projectId === projectKey) {
      return { projectKey, threadKey, metadata, content: store.draftsByThreadId[threadKey] };
    }
  }

  // Older unscoped drafts can only be attributed to the established primary environment.
  if (
    source.environmentId === getPrimaryEnvironmentId() &&
    !store.projectDraftThreadIdByProjectId[projectKey] &&
    !store.draftThreadsByThreadId[threadKey] &&
    !store.draftsByThreadId[threadKey] &&
    store.projectDraftThreadIdByProjectId[source.projectId] === threadId
  ) {
    const metadata = store.draftThreadsByThreadId[threadId];
    if (metadata?.projectId === source.projectId) {
      return {
        projectKey: source.projectId,
        threadKey: threadId,
        metadata,
        content: store.draftsByThreadId[threadId],
      };
    }
  }
  return null;
}

function draftPath(environmentId: EnvironmentId, threadId: ThreadId) {
  return `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

export function selectedTransferDraft(source: TransferProjectRef, pathname: string) {
  const { session } = useWorkspaceShellStore.getState();
  const threadId = session.rememberedThreadIdByProjectId[source.projectId];
  if (session.activeProjectId !== source.projectId || !threadId) return null;
  const agentsSelected =
    (session.activeToolIdByProjectId[source.projectId] ?? "agents") === "agents";
  if (
    pathname !== draftPath(source.environmentId, threadId) &&
    !(agentsSelected && (pathname === "/settings" || pathname === "/"))
  ) {
    return null;
  }
  const draft = readTransferDraft(source, threadId);
  return draft ? { threadId, createdAt: draft.metadata.createdAt } : null;
}

function mayMoveDraft(
  source: TransferProjectRef,
  threadId: ThreadId,
  draft: NonNullable<ReturnType<typeof readTransferDraft>>,
) {
  const { content } = draft;
  if (
    content?.terminalContexts.length ||
    content?.previewAnnotations.length ||
    content?.reviewComments.length
  ) {
    return false;
  }
  if (
    appAtomRegistry
      .get(threadsAtom)
      .some(
        (thread) =>
          thread.id === threadId &&
          (!thread.environmentId || thread.environmentId === source.environmentId),
      )
  )
    return false;
  const queued = useMessageQueueStore.getState().queueByThread;
  const scopedThreadId = scopedComposerThreadId(source.environmentId, threadId);
  return (
    !queued[scopedThreadId]?.length &&
    !queued[threadId]?.some(
      (message) => !message.environmentId || message.environmentId === source.environmentId,
    )
  );
}

/** Open the projected destination and retire the source draft only after successful navigation. */
export async function openTransferredProject({
  source,
  destination,
  selected,
  pathname,
  navigate,
}: {
  source: TransferProjectRef;
  destination: TransferProjectRef;
  selected: ReturnType<typeof selectedTransferDraft>;
  pathname: () => string;
  navigate: ActivateProjectSurfaceOptions["navigate"];
}): Promise<{ keptSourceDraft: boolean }> {
  const project = await waitForProject(destination);
  const currentSelection = selectedTransferDraft(source, pathname());
  const draft =
    selected &&
    currentSelection?.threadId === selected.threadId &&
    currentSelection.createdAt === selected.createdAt
      ? readTransferDraft(source, selected.threadId)
      : null;
  const actions = createScopedComposerDraftActions(destination.environmentId);
  let staged: ReturnType<typeof readTransferDraft> = null;
  let destinationThreadId: ThreadId | undefined;
  if (
    selected &&
    draft &&
    mayMoveDraft(source, selected.threadId, draft) &&
    !actions.getDraftThreadByProjectId(destination.projectId)
  ) {
    destinationThreadId = newThreadId();
    const { createdAt, runtimeMode, interactionMode, envMode } = draft.metadata;
    actions.setProjectDraftThreadId(destination.projectId, destinationThreadId, {
      createdAt,
      runtimeMode,
      interactionMode,
      envMode,
    });
    if (draft.content) {
      const threadKey = scopedComposerThreadId(destination.environmentId, destinationThreadId);
      const content = draft.content;
      useComposerDraftStore.setState((state) => ({
        draftsByThreadId: { ...state.draftsByThreadId, [threadKey]: content },
      }));
    }
    staged = readTransferDraft(destination, destinationThreadId);
  }

  const unchangedStagedDraft = () => {
    if (!staged || !destinationThreadId) return null;
    const current = readTransferDraft(destination, destinationThreadId);
    return current?.metadata === staged.metadata && current.content === staged.content
      ? current
      : null;
  };

  try {
    const surface = await activateProjectSurface({
      projectId: project.id,
      targetToolId: "agents",
      targetThreadId: destinationThreadId,
      projects: [project],
      threads: appAtomRegistry.get(threadsAtom),
      navigate,
    });
    const expected = surface.threadId
      ? draftPath(destination.environmentId, surface.threadId)
      : "/";
    if (
      pathname() !== expected ||
      useWorkspaceShellStore.getState().session.activeProjectId !== project.id
    ) {
      throw new Error("The destination project could not be opened.");
    }
  } catch (error) {
    const copy = unchangedStagedDraft();
    if (copy)
      useComposerDraftStore.getState().clearProjectDraftThreadById(copy.projectKey, copy.threadKey);
    throw error;
  }

  if (!selected || !draft || !staged || !destinationThreadId) {
    return { keptSourceDraft: selected !== null };
  }
  const latest = readTransferDraft(source, selected.threadId);
  if (
    latest?.metadata !== draft.metadata ||
    latest.content !== draft.content ||
    !mayMoveDraft(source, selected.threadId, latest) ||
    !readTransferDraft(destination, destinationThreadId) ||
    pathname() !== draftPath(destination.environmentId, destinationThreadId)
  ) {
    const copy = unchangedStagedDraft();
    if (copy) {
      useComposerDraftStore.setState((state) => {
        const draftsByThreadId = { ...state.draftsByThreadId };
        delete draftsByThreadId[copy.threadKey];
        return { draftsByThreadId };
      });
    }
    return { keptSourceDraft: true };
  }
  const store = useComposerDraftStore.getState();
  if (
    source.environmentId === getPrimaryEnvironmentId() &&
    draft.projectKey !== source.projectId &&
    store.draftThreadsByThreadId[selected.threadId]?.createdAt === draft.metadata.createdAt
  ) {
    store.clearProjectDraftThreadById(source.projectId, selected.threadId);
  }
  store.clearProjectDraftThreadById(draft.projectKey, draft.threadKey);
  return { keptSourceDraft: false };
}
