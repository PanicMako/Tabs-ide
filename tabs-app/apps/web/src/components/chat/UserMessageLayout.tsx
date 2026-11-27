import type { ServerProviderSkill } from "@tabs/contracts";
import { userPromptParagraphs } from "@tabs/shared/userPromptText";
import { Link } from "@tanstack/react-router";
import { useRef, type ReactNode } from "react";
import { composerThreadReferences } from "../../lib/composerThreadReference";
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
  return (
    <div data-chat-find-text className="user-prompt-prose">
      {userPromptParagraphs(text).map((paragraph, index) => (
        <p key={index}>{renderPromptParagraph(paragraph, skills, environmentId)}</p>
      ))}
    </div>
  );
}

function renderPromptParagraph(
  paragraph: string,
  skills: readonly ServerProviderSkill[] | undefined,
  environmentId: string | undefined,
): ReactNode {
  const rendering = { skills, environmentId };
  const content: ReactNode[] = [];
  let from = 0;
  for (const reference of composerThreadReferences(paragraph)) {
    content.push(
      renderInlineSkillText(paragraph.slice(from, reference.start), rendering, true),
      <Link
        key={reference.start}
        to="/$environmentId/$threadId"
        params={{ environmentId: reference.environmentId, threadId: reference.threadId }}
        className="underline underline-offset-2"
      >
        {reference.title}
      </Link>,
    );
    from = reference.end;
  }
  const trailing = renderInlineSkillText(paragraph.slice(from), rendering, true);
  return from === 0 ? trailing : [...content, trailing];
}
