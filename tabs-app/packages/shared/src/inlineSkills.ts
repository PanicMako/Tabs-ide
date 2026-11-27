import { SKILL_MENTION_PATTERN, matchComposerSkillMentions } from "./composerInlineTokens.ts";

export interface InlineSkill {
  readonly name: string;
  readonly displayName?: string | null | undefined;
}

export function formatProviderSkillDisplayName(skill: InlineSkill): string {
  const displayName = skill.displayName?.trim();
  if (displayName) return displayName;
  return skill.name
    .split(/[\s:_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

interface InlineSkillMatchOptions {
  readonly skipMarkdownCode?: boolean;
}

export function* matchInlineSkills<Skill extends InlineSkill>(
  text: string,
  skills: readonly Skill[],
  { skipMarkdownCode = false }: InlineSkillMatchOptions = {},
) {
  if (skills.length === 0) return;
  const matches = skipMarkdownCode
    ? matchComposerSkillMentions(text)
    : text.matchAll(SKILL_MENTION_PATTERN);
  const byName = new Map<string, Skill | undefined>();
  for (const match of matches) {
    const name = match[2] ?? "";
    if (!byName.has(name))
      byName.set(
        name,
        skills.find((candidate) => candidate.name === name),
      );
    const skill = byName.get(name);
    if (!skill) continue;
    const offset = match.index ?? 0;
    const start = offset + (match[1]?.length ?? 0);
    yield { start, end: offset + match[0].length, skill };
  }
}

export function expandInlineSkills(
  text: string,
  skills: readonly InlineSkill[],
  options?: InlineSkillMatchOptions,
): string {
  let cursor = 0;
  let rendered = "";
  for (const { start, end, skill } of matchInlineSkills(text, skills, options)) {
    rendered += text.slice(cursor, start) + formatProviderSkillDisplayName(skill);
    cursor = end;
  }
  return cursor === 0 ? text : rendered + text.slice(cursor);
}
