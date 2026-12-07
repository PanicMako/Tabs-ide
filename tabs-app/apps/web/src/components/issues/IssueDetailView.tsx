import type {
  IssueDetail,
  IssueEvent,
  IssueLink,
  IssueReactionContent,
  IssueRef,
  IssueUpdateInput,
  NativeApi,
  ProjectId,
  ThreadId,
} from "@tabs/contracts";
import { sameThreadIssue, threadIssueLinksOf } from "@tabs/shared/threadIssueLinks";
import { useAtomValue } from "@effect/atom-react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { threadTagVisibilityAtom } from "../../state/threadVisibility";
import type { Thread } from "../../types";
import { useLinkedThreadRefresh } from "../../hooks/useLinkedThreadRefresh";
import { useTextFieldSpeech } from "../../speech/useTextFieldSpeech";
import { openIssueLinkFromEvent } from "../../lib/openIssueLink";
import ChatMarkdown from "../ChatMarkdown";
import { ReactionBar } from "../git/PullRequestReactionBar";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import "./issue-detail-editorial.css";
import { Failure, TrackerSelect } from "./IssueControls";
import { IssueForm, type IssueFields } from "./IssueForm";
import { formatRelativeLong } from "./issueFormat";
import { issueRef, safeIssueUrl, sameNames, trackerName, type IssueQueryKey } from "./issueLogic";

export interface IssueThreadActions {
  readonly threads: readonly Thread[];
  readonly onStartAgent: (issue: IssueDetail) => Promise<void>;
  readonly onOpenThread: (threadId: ThreadId, projectId?: ProjectId) => Promise<void>;
  readonly multipleThreadLinks?: boolean;
  readonly onLinkThread: (threadId: ThreadId, issue: IssueLink) => Promise<void>;
  readonly onUnlinkThread: (threadId: ThreadId, issue: IssueRef) => Promise<void>;
}

function issueEventText(event: IssueEvent): string {
  const { detail } = event;
  switch (event.kind) {
    case "closed":
      return detail ? `closed this issue (${detail})` : "closed this issue";
    case "reopened":
      return detail ? `reopened this issue as ${detail}` : "reopened this issue";
    case "labeled":
      return detail ? `added the ${detail} label` : "added a label";
    case "unlabeled":
      return detail ? `removed the ${detail} label` : "removed a label";
    case "assigned":
      return detail ? `assigned ${detail}` : "assigned someone";
    case "unassigned":
      return detail ? `unassigned ${detail}` : "unassigned someone";
    case "renamed":
      return detail ? `renamed this issue to “${detail}”` : "renamed this issue";
    case "referenced":
      return detail ? `referenced this issue from ${detail}` : "referenced this issue";
    case "state-changed":
      return detail ? `moved this issue to ${detail}` : "changed the issue status";
  }
}

const pullRequestStateLabels = { open: "Open", closed: "Closed", merged: "Merged" } as const;

function safeLinkedPullRequestUrl(issue: IssueRef, url: string): string | null {
  if (issue.tracker !== "linear")
    return safeIssueUrl({ tracker: issue.tracker, host: issue.host, url });
  return safeIssueUrl({ host: "github.com", url }) ?? safeIssueUrl({ host: "gitlab.com", url });
}

const azureDevOpsCommentReactions = [
  "thumbs-up",
  "thumbs-down",
  "laugh",
  "hooray",
  "confused",
  "heart",
] as const satisfies readonly IssueReactionContent[];

export type IssuePresentation = "classic" | "editorial";

export function IssueDetailView({
  selected,
  queryKey,
  api,
  props,
  onBack,
  presentation = "classic",
}: {
  presentation?: IssuePresentation;
  selected: IssueRef;
  queryKey: IssueQueryKey;
  api: NativeApi;
  props: IssueThreadActions;
  onBack: () => void;
}) {
  const editorial = presentation === "editorial";
  const client = useQueryClient();
  const visibility = useAtomValue(threadTagVisibilityAtom);
  const [editing, setEditing] = useState(false);
  const [comment, setComment] = useState("");
  const [linkPicker, setLinkPicker] = useState(false);
  const [threadSearch, setThreadSearch] = useState("");
  const activityHeadingId = useId();
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (backButton.current?.getClientRects().length) backButton.current.focus();
  }, []);
  const detailKey = [...queryKey, "detail", selected] as const;
  const detail = useInfiniteQuery({
    queryKey: detailKey,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      if (pageParam === null) {
        const issue = await api.issues.detail(selected);
        return { issue, comments: issue.comments, nextCursor: issue.nextCommentCursor };
      }
      return { issue: null, ...(await api.issues.comments({ ...selected, cursor: pageParam })) };
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  const linkedKey = [...queryKey, "linked-conversations", selected] as const;
  const linked = useQuery({
    queryKey: linkedKey,
    queryFn: () => api.issues.linkedThreads(selected),
    retry: false,
  });
  useLinkedThreadRefresh(api, true, linked.refetch);
  const refreshLinked = () => client.invalidateQueries({ queryKey: linkedKey, exact: true });
  const refreshIssues = async () => {
    await client.invalidateQueries({
      queryKey,
      predicate: (query) => query.queryKey[3] === "list" || query.queryKey[3] === "detail",
    });
  };
  const action = useMutation({
    mutationFn: (operation: () => Promise<unknown>) => operation(),
  });
  const commentSpeech = useTextFieldSpeech({
    scope: JSON.stringify([
      queryKey[1],
      selected.projectId,
      selected.tracker,
      selected.host,
      selected.scope,
      selected.key,
    ]),
    label: "issue comment",
    text: comment,
    onTextChange: setComment,
    disabled: action.isPending,
    maxLength: 65_536,
  });
  const saveReaction = (subjectId?: string) => (content: IssueReactionContent, reacted: boolean) =>
    api.issues.setReaction({
      ...selected,
      ...(subjectId === undefined ? {} : { subjectId }),
      content,
      reacted,
    });
  const refreshReactions = () => {
    void client.invalidateQueries({ queryKey: detailKey, exact: true });
  };
  const issue = detail.data?.pages[0]?.issue;
  const issueUrl = issue && safeIssueUrl(issue);
  const linkedPullRequests = issue
    ? (issue.linkedPullRequests ?? []).flatMap((link) => {
        const url = safeLinkedPullRequestUrl(issue, link.url);
        return url ? [{ ...link, url }] : [];
      })
    : [];
  const saveEdits = (current: IssueDetail, fields: IssueFields) => {
    const patch: IssueUpdateInput = {
      ...selected,
      ...(current.title === fields.title ? {} : { title: fields.title }),
      ...(current.body === fields.body ? {} : { body: fields.body }),
      ...(sameNames(current.labels, fields.labels) ? {} : { labels: fields.labels }),
      ...(sameNames(current.assignees, fields.assignees) ? {} : { assignees: fields.assignees }),
    };
    if (Object.keys(patch).length === Object.keys(selected).length) {
      setEditing(false);
      return;
    }
    action.mutate(async () => {
      await api.issues.update(patch);
      setEditing(false);
      await refreshIssues();
    });
  };
  const comments = [
    ...new Map(
      detail.data?.pages.flatMap((page) => page.comments).map((item) => [item.id, item]),
    ).values(),
  ];
  const timeline = [
    ...comments.map((item) => ({ kind: "comment" as const, item })),
    ...(issue?.events ?? []).map((item) => ({ kind: "event" as const, item })),
  ].toSorted((left, right) => Date.parse(left.item.createdAt) - Date.parse(right.item.createdAt));
  const visibleThreads = props.threads.filter((thread) => !visibility.isHidden(thread));
  const threads = visibleThreads.filter((thread) => !thread.archivedAt);
  const included =
    linked.data?.threads.filter((thread) => visibility.allowsLinkedRow(thread.id, queryKey[1])) ??
    visibleThreads
      .filter((thread) =>
        threadIssueLinksOf(thread).some((link) => sameThreadIssue(link.ref, selected)),
      )
      .map((thread) => ({
        ...thread,
        settled:
          thread.settledOverride === "settled" ||
          (thread.settledOverride !== "active" && thread.settledAt != null),
      }));
  const candidates = threads.filter(
    (thread) =>
      (props.multipleThreadLinks || !thread.linkedIssue) &&
      !threadIssueLinksOf(thread).some((link) => sameThreadIssue(link.ref, selected)) &&
      !included.some((linkedThread) => linkedThread.id === thread.id) &&
      thread.title.toLocaleLowerCase().includes(threadSearch.trim().toLocaleLowerCase()),
  );

  const statusControl = issue && (
    <TrackerSelect
      label="Issue status"
      disabled={action.isPending || (issue.tracker === "azure-devops" && issue.states.length < 2)}
      value={issue.state.name}
      options={issue.states.map((state) => ({ value: state.name, label: state.name }))}
      onChange={(state) => {
        if (!action.isPending && state !== issue.state.name)
          action.mutate(async () => {
            await api.issues.setState({ ...selected, state });
            await refreshIssues();
          });
      }}
    />
  );
  const editButton = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={editing || action.isPending}
      onClick={() => {
        action.reset();
        setEditing(true);
      }}
    >
      Edit
    </Button>
  );

  return (
    <section
      aria-label="Issue details"
      data-issue-environment={queryKey[1]}
      data-issue-project={selected.projectId}
      data-presentation={editorial ? "editorial" : undefined}
      className="min-w-0 overflow-y-auto p-5"
    >
      <Button
        ref={backButton}
        type="button"
        variant="ghost"
        size="sm"
        className="mb-4 md:hidden"
        data-slot="issue-back"
        onClick={onBack}
      >
        <ArrowLeftIcon aria-hidden="true" /> Issues
      </Button>
      <Failure error={detail.error} onRetry={() => void detail.refetch()} />
      {detail.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading issue…
        </p>
      )}
      {issue && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
          {editorial ? (
            <header data-slot="issue-head">
              <p data-slot="issue-meta">
                <span data-slot="issue-key">{issue.displayKey}</span>
                <span>{issue.state.name}</span>
                <span>opened {formatRelativeLong(issue.createdAt)}</span>
              </p>
              <h3 data-slot="issue-title">{issue.title}</h3>
              <div data-slot="issue-actions">
                {included[0] ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={action.isPending}
                    onClick={() =>
                      action.mutate(() =>
                        props.onOpenThread(included[0]!.id, included[0]!.projectId),
                      )
                    }
                  >
                    Open conversation
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={action.isPending}
                    onClick={() => action.mutate(() => props.onStartAgent(issue))}
                  >
                    Start conversation
                  </Button>
                )}
                {statusControl}
                {editButton}
                {issueUrl && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={action.isPending}
                    onClick={() => action.mutate(() => api.shell.openExternal(issueUrl))}
                  >
                    Open in {trackerName(issue.tracker)} <ExternalLinkIcon aria-hidden="true" />
                  </Button>
                )}
              </div>
              <dl data-slot="issue-facts">
                <div>
                  <dt>Assignees</dt>
                  <dd>{issue.assignees.length > 0 ? issue.assignees.join(", ") : "Unassigned"}</dd>
                </div>
                <div>
                  <dt>Labels</dt>
                  <dd>{issue.labels.length > 0 ? issue.labels.join(", ") : "None"}</dd>
                </div>
                <div>
                  <dt>Updated</dt>
                  <dd>
                    <time dateTime={issue.updatedAt}>{formatRelativeLong(issue.updatedAt)}</time>
                  </dd>
                </div>
              </dl>
            </header>
          ) : (
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="wrap-anywhere font-mono text-xs text-muted-foreground">
                  {issue.displayKey}
                </span>
                {issueUrl && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={action.isPending}
                    onClick={() => action.mutate(() => api.shell.openExternal(issueUrl))}
                  >
                    Open in {trackerName(issue.tracker)} <ExternalLinkIcon aria-hidden="true" />
                  </Button>
                )}
              </div>
              <h3 className="wrap-anywhere text-lg font-semibold">{issue.title}</h3>
              <div className="flex flex-wrap items-center gap-2">
                {statusControl}
                {editButton}
              </div>
              {(issue.assignees.length > 0 || issue.labels.length > 0) && (
                <dl className="grid gap-1 wrap-anywhere text-sm text-muted-foreground">
                  {issue.assignees.length > 0 && (
                    <div>
                      <dt className="inline font-medium text-foreground">Assignees </dt>
                      <dd className="inline">{issue.assignees.join(", ")}</dd>
                    </div>
                  )}
                  {issue.labels.length > 0 && (
                    <div>
                      <dt className="inline font-medium text-foreground">Labels </dt>
                      <dd className="inline">{issue.labels.join(", ")}</dd>
                    </div>
                  )}
                </dl>
              )}
            </div>
          )}
          <Failure error={action.error} />
          {editing ? (
            <IssueForm
              api={api.issues}
              environmentId={queryKey[1]}
              scope={selected}
              initial={issue}
              submitLabel="Save changes"
              pending={action.isPending}
              onCancel={() => {
                action.reset();
                setEditing(false);
              }}
              onSave={(fields) => saveEdits(issue, fields)}
            />
          ) : (
            <div data-slot="issue-body">
              <IssueMarkdown text={issue.body} empty="No description" />
            </div>
          )}
          {issue.reactions && (
            <ReactionBar
              reactions={issue.reactions}
              save={saveReaction()}
              onSaved={refreshReactions}
            />
          )}
          {linkedPullRequests.length > 0 && (
            <section
              aria-label="Linked pull requests"
              data-slot="issue-section"
              className="grid gap-2 border-t border-border pt-4"
            >
              <h4 className="text-sm font-semibold">Linked pull requests</h4>
              <ul role="list" className="divide-y divide-border">
                {linkedPullRequests.map((link) => (
                  <li key={link.url}>
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-start justify-between gap-3 py-2 text-sm hover:underline focus-visible:outline focus-visible:outline-ring"
                    >
                      <span className="grid min-w-0 gap-1">
                        <span className="wrap-anywhere font-medium">{link.title}</span>
                        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                          <span>
                            {link.repository}#{link.number}
                          </span>
                          <span>
                            {link.isDraft && link.state === "open"
                              ? "Draft"
                              : pullRequestStateLabels[link.state]}
                          </span>
                          {link.closesIssue && <span>Closes this issue</span>}
                        </span>
                      </span>
                      <ExternalLinkIcon
                        aria-hidden="true"
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section
            className="grid gap-3 border-t border-border pt-4"
            aria-label="Agent work"
            data-slot="issue-section"
          >
            <h4 className="text-sm font-semibold">Agent work</h4>
            {included.length > 0 && (
              <ul className="divide-y divide-border">
                {included.map((thread) => (
                  <li key={thread.id} className="flex items-center gap-2 py-1">
                    <Button
                      type="button"
                      className="mr-auto min-w-0"
                      size="sm"
                      variant="ghost"
                      disabled={action.isPending}
                      onClick={() =>
                        action.mutate(() => props.onOpenThread(thread.id, thread.projectId))
                      }
                    >
                      <span className="truncate">{thread.title || "Untitled conversation"}</span>
                      {(thread.archivedAt || thread.settled) && (
                        <span className="text-xs text-muted-foreground">
                          {thread.archivedAt ? "Archived" : "Settled"}
                        </span>
                      )}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={action.isPending}
                      aria-label={`Unlink issue from ${thread.title || "untitled conversation"}`}
                      onClick={() =>
                        action.mutate(async () => {
                          await props.onUnlinkThread(thread.id, {
                            ...selected,
                            projectId: thread.projectId,
                          });
                          await refreshLinked();
                        })
                      }
                    >
                      Unlink
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              {!editorial && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={action.isPending}
                  onClick={() => action.mutate(() => props.onStartAgent(issue))}
                >
                  Start agent work
                </Button>
              )}
              {editorial && included.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={action.isPending}
                  onClick={() => action.mutate(() => props.onStartAgent(issue))}
                >
                  Start another
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={linkPicker}
                onClick={() => setLinkPicker(!linkPicker)}
              >
                Link conversation
              </Button>
            </div>
            {linkPicker && (
              <div className="grid gap-2">
                <Input
                  aria-label="Find a conversation to link"
                  placeholder="Find a conversation"
                  value={threadSearch}
                  onChange={(event) => setThreadSearch(event.target.value)}
                />
                {candidates.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No more conversations found.</p>
                ) : (
                  <ul className="max-h-36 overflow-y-auto">
                    {candidates.map((thread) => (
                      <li key={thread.id}>
                        <Button
                          type="button"
                          className="max-w-full"
                          size="sm"
                          variant="ghost"
                          disabled={action.isPending}
                          onClick={() =>
                            action.mutate(async () => {
                              await props.onLinkThread(thread.id, {
                                ref: issueRef(issue),
                                displayKey: issue.displayKey,
                                title: issue.title,
                              });
                              await refreshLinked();
                              setLinkPicker(false);
                            })
                          }
                        >
                          <span className="truncate">
                            {thread.title || "Untitled conversation"}
                          </span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
          <section
            className="grid gap-3 border-t border-border pt-4"
            aria-labelledby={activityHeadingId}
            data-slot="issue-section"
          >
            <h4 id={activityHeadingId} className="text-sm font-semibold">
              Activity
            </h4>
            {issue.events === null ? (
              <p role="status" className="text-sm text-muted-foreground">
                Issue history could not be loaded from {trackerName(issue.tracker)}.
              </p>
            ) : (
              timeline.length === 0 &&
              !detail.hasNextPage && (
                <p className="text-sm text-muted-foreground">No activity yet.</p>
              )
            )}
            {timeline.length > 0 && (
              <ol role="list" className="grid gap-3">
                {timeline.map((entry) => {
                  const { item } = entry;
                  const timestamp = (
                    <time className="text-xs text-muted-foreground" dateTime={item.createdAt}>
                      {new Date(item.createdAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </time>
                  );
                  if (entry.kind === "comment") {
                    const { item } = entry;
                    return (
                      <li key={`comment:${item.id}`}>
                        <article
                          data-slot="issue-comment"
                          className="grid gap-1 border-b border-border pb-3 text-sm"
                        >
                          <div className="flex flex-wrap items-baseline gap-2">
                            <strong className="wrap-anywhere">
                              {item.author || "Unknown author"}
                            </strong>
                            {timestamp}
                          </div>
                          <IssueMarkdown text={item.body} />
                          {item.reactions && (
                            <ReactionBar
                              reactions={item.reactions}
                              save={saveReaction(item.id)}
                              onSaved={refreshReactions}
                              contents={
                                issue.tracker === "azure-devops"
                                  ? azureDevOpsCommentReactions
                                  : undefined
                              }
                            />
                          )}
                        </article>
                      </li>
                    );
                  }
                  const event = entry.item;
                  const eventUrl = event.referenceUrl
                    ? safeIssueUrl({
                        tracker: issue.tracker,
                        host: issue.host,
                        url: event.referenceUrl,
                      })
                    : null;
                  return (
                    <li key={`event:${event.id}`} className="grid gap-1 wrap-anywhere text-sm">
                      <p className="text-muted-foreground">
                        <strong className="text-foreground">
                          {event.actor || "Unknown actor"}
                        </strong>{" "}
                        {eventUrl && event.detail ? (
                          <>
                            referenced this issue from{" "}
                            <Button
                              type="button"
                              size="xs"
                              variant="link"
                              className="inline h-auto whitespace-normal px-0 align-baseline underline"
                              disabled={action.isPending}
                              onClick={(event) => {
                                const navigation = openIssueLinkFromEvent(eventUrl, event);
                                action.mutate(async () => {
                                  if (!(await navigation?.catch(() => false)))
                                    await api.shell.openExternal(eventUrl);
                                });
                              }}
                            >
                              {event.detail}
                            </Button>
                          </>
                        ) : (
                          issueEventText(event)
                        )}
                      </p>
                      {timestamp}
                    </li>
                  );
                })}
              </ol>
            )}
            {detail.hasNextPage && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={detail.isFetching}
                onClick={() => void detail.fetchNextPage()}
              >
                {detail.isFetchingNextPage ? "Loading comments…" : "More comments"}
              </Button>
            )}
            <form
              className="grid justify-items-start gap-2"
              data-slot="issue-composer"
              onSubmit={async (event) => {
                event.preventDefault();
                if (action.isPending) return;
                const body = (await commentSpeech.finish())?.trim();
                if (!body) return;
                action.mutate(async () => {
                  await api.issues.comment({ ...selected, body });
                  setComment("");
                  await refreshIssues();
                });
              }}
            >
              <Textarea
                ref={commentSpeech.fieldRef}
                aria-label="Write a comment"
                placeholder="Write a comment"
                value={comment}
                maxLength={65_536}
                readOnly={commentSpeech.readOnly}
                disabled={action.isPending}
                onChange={(event) => setComment(event.target.value)}
              />
              <div className="flex items-center gap-2">
                {commentSpeech.controls}
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    action.isPending ||
                    commentSpeech.preparing ||
                    (!comment.trim() && !commentSpeech.readOnly)
                  }
                >
                  Post comment
                </Button>
              </div>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}

function IssueMarkdown({ text, empty }: { text: string; empty?: string }) {
  return text ? (
    <ChatMarkdown text={text} cwd={undefined} renderImage={false} />
  ) : empty ? (
    <p className="text-sm text-muted-foreground">{empty}</p>
  ) : null;
}
