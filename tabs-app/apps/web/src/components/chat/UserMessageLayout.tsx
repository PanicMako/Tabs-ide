import { useAtomValue } from "@effect/atom-react";
import { THREAD_TITLE_LOOKUP_LIMIT, ThreadId, type ServerProviderSkill } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { userPromptParagraphs } from "@tabs/shared/userPromptText";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import {
  environmentApi,
  environmentConfig,
  onEnvironmentApiRegistryEvent,
} from "../../connection/environmentApiRegistry";
import { composerThreadReferences } from "../../lib/composerThreadReference";
import { threadsAtom } from "../../state/threads";
import { renderInlineSkillText } from "./SkillInlineText";
import { useScrollRail } from "./useScrollRail";
import "./user-message.css";

/** Metadata never determines the width of a short prompt. */
export function UserMessageLayout({
  actions,
  scrollContainer = null,
  attachments,
  receipt,
  children,
}: {
  actions: ReactNode;
  scrollContainer?: HTMLDivElement | null;
  attachments?: ReactNode;
  /** Read receipt shown inside the prompt when a wallpaper is on. */
  receipt?: ReactNode;
  children?: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const beam = useRef<HTMLDivElement>(null);
  useScrollRail(content, beam, scrollContainer);
  return (
    <div className="user-message-row">
      <div className="user-message-frame group">
        <div className="user-message-actions">{actions}</div>
        {attachments}
        {children && (
          <div ref={content} className="user-message-content" dir="auto">
            <div ref={beam} className="user-message-rail-beam" aria-hidden="true" />
            {children}
            {receipt}
          </div>
        )}
      </div>
    </div>
  );
}

/** Paragraph layout is display-only: the message and copy action retain their source text. */
export function UserPromptText({
  text,
  skills,
  environmentId,
}: {
  text: string;
  skills?: readonly ServerProviderSkill[] | undefined;
  environmentId?: string | undefined;
}) {
  const paragraphs = useMemo(() => parsePromptParagraphs(text), [text]);
  if (
    environmentId &&
    paragraphs.some(({ references }) =>
      references.some((ref) => ref.environmentId === environmentId),
    )
  ) {
    return (
      <UserPromptWithThreadTitles
        paragraphs={paragraphs}
        skills={skills}
        environmentId={environmentId}
      />
    );
  }
  return (
    <UserPromptParagraphs paragraphs={paragraphs} skills={skills} environmentId={environmentId} />
  );
}

function parsePromptParagraphs(text: string) {
  return userPromptParagraphs(text).map((text) => ({
    text,
    references: text.includes("#conversation>") ? [...composerThreadReferences(text)] : [],
  }));
}

type PromptParagraph = ReturnType<typeof parsePromptParagraphs>[number];
const isThreadId = Schema.is(ThreadId);

type PromptParagraphProps = {
  readonly paragraphs: ReadonlyArray<PromptParagraph>;
  readonly skills: readonly ServerProviderSkill[] | undefined;
  readonly environmentId: string | undefined;
};

function UserPromptWithThreadTitles({
  paragraphs,
  skills,
  environmentId,
}: PromptParagraphProps & { readonly environmentId: string }) {
  const threads = useAtomValue(threadsAtom);
  const requested = useMemo(() => {
    const ids = new Set<ThreadId>();
    for (const { references } of paragraphs) {
      for (const ref of references) {
        if (ref.environmentId === environmentId && isThreadId(ref.threadId)) ids.add(ref.threadId);
      }
    }
    return ids;
  }, [environmentId, paragraphs]);
  const shellTitles = useMemo(
    () =>
      new Map<string, string>(
        threads
          .filter((thread) => thread.environmentId === environmentId && requested.has(thread.id))
          .map((thread) => [thread.id, thread.title]),
      ),
    [environmentId, requested, threads],
  );
  const missing = [...requested]
    .filter((id) => !shellTitles.has(id))
    .slice(0, THREAD_TITLE_LOOKUP_LIMIT)
    .sort();
  const connected = useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => environmentConfig(environmentId) !== null,
    () => false,
  );
  const lookup = useQuery({
    queryKey: ["thread-titles", environmentId, missing],
    enabled: connected && missing.length > 0,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      if (environmentConfig(environmentId) === null) return {};
      const api = await environmentApi(environmentId);
      return api.orchestration.getThreadTitles({ threadIds: missing });
    },
  });
  return (
    <UserPromptParagraphs
      paragraphs={paragraphs}
      skills={skills}
      environmentId={environmentId}
      threadTitle={(threadId) => {
        const title = shellTitles.get(threadId);
        if (title !== undefined) return title;
        const titles = connected ? lookup.data : undefined;
        return titles && Object.hasOwn(titles, threadId)
          ? titles[ThreadId.makeUnsafe(threadId)]
          : undefined;
      }}
    />
  );
}

function UserPromptParagraphs({
  paragraphs,
  skills,
  environmentId,
  threadTitle,
}: PromptParagraphProps & { readonly threadTitle?: (threadId: string) => string | undefined }) {
  return (
    <div data-chat-find-text className="user-prompt-prose">
      {paragraphs.map((paragraph, index) => (
        <p key={index}>{renderPromptParagraph(paragraph, skills, environmentId, threadTitle)}</p>
      ))}
    </div>
  );
}

function renderPromptParagraph(
  { text: paragraph, references }: PromptParagraph,
  skills: readonly ServerProviderSkill[] | undefined,
  environmentId: string | undefined,
  threadTitle: ((threadId: string) => string | undefined) | undefined,
): ReactNode {
  const rendering = { skills, environmentId };
  const content: ReactNode[] = [];
  let from = 0;
  for (const reference of references) {
    const title =
      reference.environmentId === environmentId
        ? threadTitle?.(reference.threadId)?.trim()
        : undefined;
    content.push(
      renderInlineSkillText(paragraph.slice(from, reference.start), rendering, true),
      <Link
        key={reference.start}
        to="/$environmentId/$threadId"
        params={{ environmentId: reference.environmentId, threadId: reference.threadId }}
        className="underline underline-offset-2"
        data-chat-find-saved-label={
          title && title !== reference.title ? reference.title : undefined
        }
      >
        {title || reference.title}
      </Link>,
    );
    from = reference.end;
  }
  const trailing = renderInlineSkillText(paragraph.slice(from), rendering, true);
  return from === 0 ? trailing : [...content, trailing];
}
