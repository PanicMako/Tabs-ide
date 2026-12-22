import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, type ThreadId } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { MarkdownConversationLink } from "@tabs/shared/threadReference";
import { MessageSquareIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { machineAllowed } from "../../connection/customerProfiles";
import { environmentConfig, isPrimaryEnvironment } from "../../connection/environmentApiRegistry";
import {
  listPeerLinkNames,
  openLinkedThread,
  type LinkedThreadOpenTarget,
} from "../../connection/peerLinks";
import {
  useThreadEnvironmentConnected,
  useThreadLinkLookup,
} from "../../hooks/useThreadTitleLookup";
import { projectsAtom, threadsAtom } from "../../state/threads";
import { projectScopeAtom, useMachineQueryKey } from "../../state/customerProfiles";
import { useT } from "../../i18n/I18nProvider";
import { WorkspaceProjectFavicon } from "../ProjectFavicon";
import "./conversation-cards.css";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";

export function MarkdownThreadLink({
  link,
  sourceEnvironmentId,
  linkedThreadSource,
  lookupIds,
  sourceMarkdown,
  label,
  children,
}: {
  readonly link: MarkdownConversationLink;
  readonly sourceEnvironmentId: string | undefined;
  readonly linkedThreadSource: Pick<LinkedThreadOpenTarget, "viaEnvironmentId"> | undefined;
  readonly lookupIds: ReadonlySet<ThreadId> | undefined;
  readonly sourceMarkdown: string | undefined;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const t = useT();
  const environmentId = link.environmentId ?? sourceEnvironmentId;
  const scope = useAtomValue(projectScopeAtom);
  const sourceAllowed = (id?: string) => !id || isPrimaryEnvironment(id) || machineAllowed(id);
  const routeAllowed =
    sourceAllowed(sourceEnvironmentId) &&
    sourceAllowed(linkedThreadSource?.viaEnvironmentId) &&
    scope.allowsEnvironment(environmentId);
  const connected = useThreadEnvironmentConnected(routeAllowed ? environmentId : undefined);
  const sourceConnected = useThreadEnvironmentConnected(
    routeAllowed ? sourceEnvironmentId : undefined,
  );
  const threads = useAtomValue(threadsAtom);
  const shells = useMemo(
    () =>
      new Map(
        threads
          .filter(
            (thread) =>
              thread.environmentId === environmentId &&
              (lookupIds?.has(thread.id) || link.threadIds.includes(thread.id)),
          )
          .map((thread) => [thread.id, thread]),
      ),
    [environmentId, link.threadIds, lookupIds, threads],
  );
  const missing = lookupIds ? [...lookupIds].filter((id) => !shells.has(id)).toSorted() : [];
  const lookup = useThreadLinkLookup(environmentId, connected, missing);
  const hasTitle = (id: ThreadId) =>
    shells.has(id) || (lookup.data !== undefined && Object.hasOwn(lookup.data, id));
  const confirmedMissing = (id: ThreadId) =>
    lookup.isSuccess && missing.includes(id) && !hasTitle(id);

  // Prefer the ID as written. Try a decoded spelling once the original is confirmed absent.
  const match =
    connected &&
    link.threadIds.find(
      (id, index) => hasTitle(id) && (index === 0 || confirmedMissing(link.threadIds[0])),
    );
  const missingInOwner = connected && link.threadIds.every(confirmedMissing);
  // An unscoped link can fall back only after its source confirms the miss, and only
  // when exactly one visible thread on a connected environment matches.
  const alternatives =
    missingInOwner && link.environmentId === null
      ? threads.filter(
          (thread) =>
            thread.environmentId &&
            thread.environmentId !== environmentId &&
            environmentConfig(thread.environmentId) !== null &&
            link.threadIds.includes(thread.id),
        )
      : [];
  const alternative = alternatives.length === 1 ? alternatives[0] : undefined;

  const viaEnvironmentId = linkedThreadSource
    ? linkedThreadSource.viaEnvironmentId
    : sourceConnected && sourceEnvironmentId
      ? EnvironmentId.makeUnsafe(sourceEnvironmentId)
      : undefined;
  const isViewerEnvironment =
    linkedThreadSource !== undefined && environmentId === sourceEnvironmentId;
  const directoryKey = useMachineQueryKey(["linked-environment-names", viaEnvironmentId]);
  const directory = useQuery({
    queryKey: directoryKey,
    queryFn: () => listPeerLinkNames(viaEnvironmentId),
    enabled: routeAllowed && !connected && link.environmentId !== null && !isViewerEnvironment,
    retry: false,
    staleTime: 30_000,
  });
  const linked =
    isViewerEnvironment || directory.data?.some((peer) => peer.environmentId === environmentId);
  const metadata = alternative ?? (match ? (shells.get(match) ?? lookup.data?.[match]) : undefined);
  const title = metadata?.title.trim();
  const fallback = label ? children : "Conversation";
  const content = title || fallback;
  const threadId = alternative?.id ?? (match || link.threadIds[0]);
  const targetEnvironmentId = alternative?.environmentId ?? environmentId;
  const project = useAtomValue(projectsAtom, (projects) =>
    metadata?.projectId && targetEnvironmentId
      ? projects.find(
          (project) =>
            project.id === metadata.projectId && project.environmentId === targetEnvironmentId,
        )
      : undefined,
  );
  const copy = { "data-markdown-copy": sourceMarkdown, "data-conversation-link": "" };
  const unverifiedLocalProject =
    scope.isLocal(targetEnvironmentId) &&
    scope.profile.localProjectIds !== null &&
    (!metadata?.projectId || !scope.allows(targetEnvironmentId, metadata.projectId));
  if (!routeAllowed || unverifiedLocalProject) {
    return (
      <span {...copy} title="Conversation unavailable">
        {fallback}
      </span>
    );
  }
  if (targetEnvironmentId && (alternative || (connected && !missingInOwner))) {
    const projectName = project?.title ?? project?.name;
    const description = projectName ? t("Project {name}", { name: projectName }) : undefined;
    const anchor = (
      <Link
        {...copy}
        to="/$environmentId/$threadId"
        params={{ environmentId: targetEnvironmentId, threadId }}
        aria-description={description}
        data-chat-find-saved-label={title && label && title !== label ? label : undefined}
      >
        <MessageSquareIcon aria-hidden="true" className="inline-link-chip-icon" />
        {content}
      </Link>
    );
    return (
      <Tooltip disabled={!description}>
        <TooltipTrigger render={anchor} />
        {project && description && (
          <TooltipPopup role="tooltip" side="top">
            <span className="flex min-w-0 items-center gap-1.5">
              <WorkspaceProjectFavicon project={project} className="size-3 shrink-0" />
              {description}
            </span>
          </TooltipPopup>
        )}
      </Tooltip>
    );
  }
  if (targetEnvironmentId && !connected && linked) {
    return (
      <button
        {...copy}
        type="button"
        className="inline-link-chip text-primary"
        onClick={() =>
          openLinkedThread({
            environmentId: EnvironmentId.makeUnsafe(targetEnvironmentId),
            threadId,
            viaEnvironmentId,
          })
        }
      >
        <MessageSquareIcon aria-hidden="true" className="inline-link-chip-icon" />
        {fallback}
      </button>
    );
  }
  return (
    <span {...copy} title="Conversation unavailable">
      {fallback}
    </span>
  );
}
