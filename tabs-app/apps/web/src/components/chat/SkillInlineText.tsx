import type { ServerProviderSkill } from "@tabs/contracts";
import { formatProviderSkillDisplayName, matchInlineSkills } from "@tabs/shared/inlineSkills";
import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import { environmentApi, isPrimaryEnvironment } from "../../connection/environmentApiRegistry";
import { openInPreferredEditor } from "../../editorPreferences";
import { readNativeApi } from "../../nativeApi";
import { SKILL_CHIP_ICON_SVG } from "../composerInlineChip";
import "./conversation-cards.css";
import { Button } from "../ui/button";
import {
  Popover,
  PopoverClose,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover";

interface InlineSkillRendering {
  readonly skills?: readonly ServerProviderSkill[] | undefined;
  readonly environmentId?: string | undefined;
}

export function renderInlineSkillText(
  text: string,
  { skills, environmentId }: InlineSkillRendering,
  skipMarkdownCode = false,
): ReactNode {
  if (!skills?.length) return text;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end, skill } of matchInlineSkills(text, skills, { skipMarkdownCode })) {
    nodes.push(
      text.slice(cursor, start),
      <InlineSkillChip key={start} skill={skill} environmentId={environmentId} />,
    );
    cursor = end;
  }
  return cursor === 0 ? text : [...nodes, text.slice(cursor)];
}

export function renderMarkdownSkillChildren(
  children: ReactNode,
  rendering: InlineSkillRendering,
): ReactNode {
  if (!rendering.skills?.length) return children;
  return Children.map(children, (child) => {
    if (typeof child === "string") return renderInlineSkillText(child, rendering);
    if (
      !isValidElement<{ children?: ReactNode; className?: string; node?: { tagName: string } }>(
        child,
      )
    ) {
      return child;
    }
    const tag = typeof child.type === "string" ? child.type : child.props.node?.tagName;
    // Paragraphs and list items render their own children, including nested lists.
    if (tag === "a" || tag === "code" || tag === "pre" || tag === "p" || tag === "li") return child;
    if (child.props.className?.split(/\s+/).includes("katex")) return child;
    if (!("children" in child.props)) return child;
    return cloneElement(
      child,
      undefined,
      renderMarkdownSkillChildren(child.props.children, rendering),
    );
  });
}

function InlineSkillChip({
  skill,
  environmentId,
}: {
  skill: ServerProviderSkill;
  environmentId: string | undefined;
}) {
  const label = formatProviderSkillDisplayName(skill);
  const description = skill.description?.trim() || skill.shortDescription?.trim();
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Skill ${label}`}
        className="inline-link-chip select-text"
        data-inline-skill={skill.name}
      >
        <span
          aria-hidden="true"
          className="inline-link-chip-icon"
          dangerouslySetInnerHTML={{ __html: SKILL_CHIP_ICON_SVG }}
        />
        <span>{label}</span>
      </PopoverTrigger>
      <PopoverPopup data-chat-find-ignore className="w-72 max-w-full">
        <PopoverTitle>{label}</PopoverTitle>
        {description && <PopoverDescription className="mt-1">{description}</PopoverDescription>}
        <PopoverClose
          render={<Button variant="outline" size="sm" className="mt-2" />}
          onClick={() => {
            void (async () => {
              const api = isPrimaryEnvironment(environmentId)
                ? (readNativeApi() ?? (await environmentApi(environmentId)))
                : await environmentApi(environmentId);
              await openInPreferredEditor(api, skill.path);
            })().catch((error) => console.warn("Unable to open skill instructions.", error));
          }}
        >
          View instructions
        </PopoverClose>
      </PopoverPopup>
    </Popover>
  );
}
