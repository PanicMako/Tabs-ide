import { EnvironmentId, ThreadId, type ProjectId } from "@tabs/contracts";
import {
  PROMPT_LINK_ORIGIN,
  parseNewThreadLink,
  parseThreadLinkPrompt,
  promptLinkPullRequestUrl,
  type LinkedPrompt,
  type NewThreadLink,
  type PromptLinkRepository,
  type PromptLinkTarget,
} from "@tabs/shared/promptLinks";
import { findThreadsForPullRequest } from "@tabs/shared/threadPullRequests";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  connectedEnvironmentApi,
  environmentConfig,
  getPrimaryEnvironmentId,
} from "../../connection/environmentApiRegistry";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useT } from "../../i18n/I18nProvider";
import { showCustomConfirm } from "../../lib/customConfirm";
import { closeSettingsLayer, useSettingsLayerStore } from "../../lib/settingsLayerStore";
import { newCommandId, newProjectId } from "../../lib/utils";
import { appAtomRegistry } from "../../state/atomRegistry";
import {
  createScopedComposerDraftActions,
  scopedComposerThreadId,
} from "../../state/composerDrafts";
import { projectsAtom, threadsAtom } from "../../state/threads";
import { defaultCloneParent, suggestCloneDestination } from "../cloneRepositoryValidation";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import {
  enqueuePromptLink,
  finishPromptLink,
  listenForDesktopPromptLinks,
  readPendingPromptLink,
  subscribeToPromptLinks,
} from "./promptLinkInbox";
import {
  findPromptLinkProjects,
  resolvePromptLinkModel,
  type PromptLinkProject,
} from "./promptLinkSelection";

type LinkChoice =
  | {
      readonly type: "clone";
      readonly link: NewThreadLink;
      readonly repository: PromptLinkRepository;
    }
  | {
      readonly type: "worktree";
      readonly link: Extract<NewThreadLink, { kind: "pull-request" }>;
      readonly project: PromptLinkProject;
    };

function requireConnection(environmentId: EnvironmentId) {
  const api = connectedEnvironmentApi(environmentId);
  if (!api) throw new Error("The linked environment is unavailable. Connect to it and try again.");
  return api;
}

function primaryEnvironment() {
  const id = getPrimaryEnvironmentId();
  if (!id) throw new Error("The primary environment is unavailable.");
  return EnvironmentId.makeUnsafe(id);
}

function finishNavigation() {
  if (useSettingsLayerStore.getState().open) closeSettingsLayer();
}

export function PromptLinkReceiver({ ready }: { readonly ready: boolean }) {
  const t = useT();
  const { handleNewThread } = useHandleNewThread();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams({ from: "/_chat/$environmentId/$threadId", shouldThrow: false });
  const lastLocation = useRef<string | undefined>(undefined);
  const started = useRef<PromptLinkTarget | null>(null);
  const target = useSyncExternalStore(subscribeToPromptLinks, readPendingPromptLink, () => null);
  const [choice, setChoice] = useState<LinkChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Install the listener before the first drain. Desktop keeps publications made before hydration.
  useEffect(() => {
    if (!ready || !window.desktopBridge) return;
    return listenForDesktopPromptLinks(window.desktopBridge);
  }, [ready]);

  // A prompt URL opened in an already connected browser is consumed before replacing its history entry.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes URL data into the draft inbox
  useEffect(() => {
    // oxlint-disable-next-line eslint/no-underscore-dangle -- TanStack Router's history entry identifier
    const locationKey = location.state?.__TSR_key ?? location.href;
    if (!ready || lastLocation.current === locationKey) return;
    if (location.pathname === "/new" || location.pathname === "/new/") {
      lastLocation.current = locationKey;
      const url = `${PROMPT_LINK_ORIGIN}/new${location.searchStr}${location.hash ? `#${location.hash}` : ""}`;
      if (!enqueuePromptLink(url)) {
        toastManager.add({ type: "error", title: t("Could not open the prompt link") });
      }
      void navigate({ to: "/", replace: true });
      return;
    }
    if (!params) return;
    const { environmentId, threadId } = params;
    const scope = `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
    if (location.pathname !== scope && location.pathname !== `${scope}/`) return;
    const search = new URLSearchParams(location.searchStr);
    const prompt = search.get("prompt");
    if (prompt === null) return;
    lastLocation.current = locationKey;
    const href = new URL(`/threads${scope}`, PROMPT_LINK_ORIGIN);
    href.search = new URLSearchParams({ prompt }).toString();
    if (!enqueuePromptLink(href.href)) {
      toastManager.add({ type: "error", title: t("Could not open the prompt link") });
    }
    search.delete("prompt");
    const remaining = search.toString();
    void navigate({
      href: `${location.pathname}${remaining ? `?${remaining}` : ""}${location.hash ? `#${location.hash}` : ""}`,
      replace: true,
    });
  }, [ready, location, navigate, params, t]);

  const warnHidden = (prompt: LinkedPrompt | null) => {
    if (!prompt?.hiddenCharacters) return;
    toastManager.add({
      type: "warning",
      title: t("Hidden characters were removed from the linked prompt"),
      description: t(
        "Hidden text can conceal malicious instructions. Review the draft before sending.",
      ),
    });
  };

  const openThread = async (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    prompt: LinkedPrompt | null,
  ) => {
    const api = requireConnection(environmentId);
    const { thread } = await api.orchestration.getThreadProjection({ threadId });
    if (thread.deletedAt !== null || connectedEnvironmentApi(environmentId) !== api) {
      throw new Error(t("This conversation is no longer available."));
    }
    await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    finishNavigation();
    if (!prompt) return;
    warnHidden(prompt);
    const readPrompt = () => {
      const drafts = useComposerDraftStore.getState().draftsByThreadId;
      return (
        (drafts[scopedComposerThreadId(environmentId, threadId)] ?? drafts[threadId])?.prompt ?? ""
      );
    };
    const current = readPrompt();
    if (current === prompt.text) return;
    if (
      current.trim() &&
      !(await showCustomConfirm(t("Replace your current draft with the linked prompt?")))
    )
      return;
    if (current !== readPrompt() || connectedEnvironmentApi(environmentId) !== api) {
      throw new Error(
        t("Your draft or connection changed while opening the link. Open the link again to retry."),
      );
    }
    createScopedComposerDraftActions(environmentId).setPrompt(threadId, prompt.text);
  };

  const openDraft = async (
    link: NewThreadLink,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    options?: { readonly branch: string; readonly worktreePath: string | null },
  ) => {
    requireConnection(environmentId);
    const initialPrompt =
      link.kind === "pull-request"
        ? [link.prompt?.text, promptLinkPullRequestUrl(link.pullRequest)]
            .filter(Boolean)
            .join("\n\n")
        : link.prompt.text;
    const newThread = await handleNewThread(projectId, {
      environmentId,
      initialPrompt,
      ...(options ? { ...options, envMode: options.worktreePath ? "worktree" : "local" } : {}),
    });
    if (!newThread) throw new Error(t("Tabs could not open a draft."));
    finishNavigation();
    if (link.kind === "new" && link.provider) {
      const resolved = resolvePromptLinkModel(
        environmentConfig(environmentId)?.providers ?? [],
        link.provider,
        link.model,
      );
      if (resolved) {
        createScopedComposerDraftActions(environmentId).setModelSelection(
          newThread,
          resolved.selection,
        );
      }
      if (!resolved || !resolved.exact) {
        toastManager.add({
          type: "warning",
          title: t("The linked model is unavailable"),
          description: resolved
            ? t("This provider’s default model was selected for the draft.")
            : t("The draft uses your default model."),
        });
      }
    }
    warnHidden(link.prompt);
  };

  const openScratch = async (link: NewThreadLink) => {
    const environmentId = primaryEnvironment();
    const api = requireConnection(environmentId);
    const { projectId } = await api.projects.ensureScratch();
    if (connectedEnvironmentApi(environmentId) !== api)
      throw new Error(t("The primary connection changed. Try again."));
    await openDraft(link, environmentId, projectId);
  };

  const openNew = async (link: NewThreadLink): Promise<LinkChoice | null> => {
    const repository = link.kind === "pull-request" ? link.pullRequest : link.repository;
    if (!repository) {
      await openScratch(link);
      return null;
    }
    const threads = appAtomRegistry.get(threadsAtom);
    if (link.kind === "pull-request") {
      const linked = findThreadsForPullRequest(threads, {
        number: link.pullRequest.number,
        url: promptLinkPullRequestUrl(link.pullRequest),
      })
        .filter((thread) => !thread.isSideChat && !thread.isSubagent && thread.archivedAt === null)
        .toSorted((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
        .find((thread) => thread.environmentId && connectedEnvironmentApi(thread.environmentId));
      if (linked?.environmentId) {
        await openThread(linked.environmentId, linked.id, link.prompt);
        return null;
      }
    }
    const projects = findPromptLinkProjects(
      appAtomRegistry.get(projectsAtom),
      threads,
      repository,
      (environmentId) => connectedEnvironmentApi(environmentId) !== null,
      link.kind === "new" ? "checkout" : "pull-request",
    );
    const project = projects[0];
    if (!project) return { type: "clone", link, repository };
    if (link.kind === "new") {
      await openDraft(link, project.environmentId, project.id);
      return null;
    }
    const linkedThreads = await Promise.allSettled(
      projects.map(async (candidate) => {
        const api = requireConnection(candidate.environmentId);
        const found = await api.pullRequests.linkedThreads({
          projectId: candidate.id,
          host: "github.com",
          repository: `${repository.owner}/${repository.name}`,
          number: link.pullRequest.number,
        });
        return { found, environmentId: candidate.environmentId };
      }),
    );
    for (const candidate of linkedThreads) {
      if (candidate.status !== "fulfilled") continue;
      const thread = candidate.value.found.threads.find((thread) => thread.archivedAt === null);
      if (thread) {
        await openThread(candidate.value.environmentId, thread.id, link.prompt);
        return null;
      }
    }
    return { type: "worktree", link, project };
  };

  const receive = useEffectEvent(async (incoming: PromptLinkTarget) => {
    try {
      if (incoming.kind === "thread") {
        const result = parseThreadLinkPrompt(incoming.search);
        if (!result.ok) throw new Error(result.error);
        if (result.value !== null) {
          await openThread(
            EnvironmentId.makeUnsafe(incoming.environmentId),
            ThreadId.makeUnsafe(incoming.threadId),
            result.value,
          );
        }
      } else {
        const result = parseNewThreadLink(incoming.search);
        if (!result.ok) throw new Error(result.error);
        const next = await openNew(result.value);
        if (next) {
          setChoice(next);
          return;
        }
      }
    } catch (failure) {
      toastManager.add({
        type: "error",
        title: t("Could not open the prompt link"),
        description: failure instanceof Error ? failure.message : undefined,
      });
    }
    finishPromptLink(incoming);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drains one inbox entry at a time
  useEffect(() => {
    if (!ready || target === null || started.current === target) return;
    started.current = target;
    void receive(target);
  }, [ready, target]);

  function dismiss() {
    setChoice(null);
    setError(null);
    if (target) finishPromptLink(target);
  }

  async function useChoice(next: LinkChoice, scratch: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (scratch) {
        await openScratch(next.link);
      } else if (next.type === "clone") {
        const environmentId = primaryEnvironment();
        const api = requireConnection(environmentId);
        const config = environmentConfig(environmentId);
        if (!config?.newProjectsRoot)
          throw new Error(t("This environment cannot clone from a prompt link."));
        const repository = `${next.repository.owner}/${next.repository.name}`;
        const remoteUrl = `https://github.com/${repository}.git`;
        const ghq = config.settings.ghqCloneLayout === true;
        const destinationPath = suggestCloneDestination(
          ghq
            ? defaultCloneParent(config.settings.addProjectBaseDirectory)
            : config.newProjectsRoot,
          remoteUrl,
          ghq,
          repository,
        );
        const { cwd } = await api.server.cloneRepository({
          provider: "github",
          repository,
          remoteUrl,
          destinationPath,
        });
        if (connectedEnvironmentApi(environmentId) !== api)
          throw new Error(t("The primary connection changed. Try again."));
        const existing = appAtomRegistry
          .get(projectsAtom)
          .find((project) => project.environmentId === environmentId && project.cwd === cwd);
        const id = existing?.id ?? newProjectId();
        if (!existing)
          await api.orchestration.dispatchCommand({
            type: "project.create",
            commandId: newCommandId(),
            projectId: id,
            title: next.repository.name,
            workspaceRoot: cwd,
            createdAt: new Date().toISOString(),
          });
        if (next.link.kind === "pull-request") {
          setChoice({
            type: "worktree",
            link: next.link,
            project: {
              id,
              cwd,
              environmentId,
              name: next.repository.name,
              defaultModelSelection: null,
              expanded: false,
              scripts: [],
            },
          });
          return;
        }
        await openDraft(next.link, environmentId, id);
      } else {
        const { environmentId, id, cwd } = next.project;
        const api = requireConnection(environmentId);
        const checkout = await api.git.preparePullRequestThread({
          cwd,
          reference: promptLinkPullRequestUrl(next.link.pullRequest),
          mode: "worktree",
        });
        if (connectedEnvironmentApi(environmentId) !== api)
          throw new Error(t("The project connection changed. Try again."));
        if (checkout.worktreePath === null) {
          throw new Error(t("Tabs could not prepare a pull request worktree."));
        }
        await openDraft(next.link, environmentId, id, {
          branch: checkout.branch,
          worktreePath: checkout.worktreePath,
        });
        if (!checkout.isOnPullRequestHead) {
          toastManager.add({
            type: "warning",
            title: t(
              "The worktree has local changes and could not switch to the pull request head",
            ),
          });
        }
      }
      dismiss();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Could not open the draft."));
    } finally {
      setBusy(false);
    }
  }

  return (
    choice && (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) dismiss();
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {choice.type === "clone"
                ? t("Repository needed for this prompt")
                : t("Open pull request in a new worktree")}
            </DialogTitle>
            <DialogDescription>
              {choice.type === "clone"
                ? t(
                    "Clone {repository} on your primary environment or open a draft without the repository.",
                    { repository: `${choice.repository.owner}/${choice.repository.name}` },
                  )
                : t(
                    "Checking out a pull request can run this project’s setup scripts on its code. Continue only if you trust the pull request.",
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel aria-busy={busy}>
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-surface border border-border/60 px-4 py-3 text-sm">
              <dt className="text-muted-foreground">{t("Repository")}</dt>
              <dd className="m-0 min-w-0 truncate font-mono text-xs leading-5 text-foreground">
                {choice.type === "clone"
                  ? `${choice.repository.owner}/${choice.repository.name}`
                  : choice.project.name}
              </dd>
              {choice.link.kind === "pull-request" && (
                <>
                  <dt className="text-muted-foreground">{t("Pull request")}</dt>
                  <dd className="m-0 font-mono text-xs leading-5 text-foreground">
                    #{choice.link.pullRequest.number}
                  </dd>
                </>
              )}
            </dl>
            {busy && (
              <p role="status" className="mt-3 text-sm text-muted-foreground">
                {t("Preparing draft…")}
              </p>
            )}
            {error && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={dismiss}>
              {t("Cancel")}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void useChoice(choice, true)}>
              {t("Open without project")}
            </Button>
            <Button disabled={busy} onClick={() => void useChoice(choice, false)}>
              {choice.type === "clone" ? t("Clone repository") : t("Create worktree")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    )
  );
}
