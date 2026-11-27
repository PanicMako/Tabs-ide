import { normalizeSearchQuery, scoreQueryMatch } from "@tabs/shared/searchRanking";

const COMPOSER_MODEL_MENTION_LIMIT = 8;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export interface SearchableComposerModelMention {
  readonly name: string;
  readonly slug?: string;
  readonly provider: string;
  readonly providerLabel: string;
}

/** Mentions cannot contain spaces, so `:`, `/` and `-` split words, as in `@opus:opencode`. */
function mentionSearchQueries(query: string): ReadonlyArray<string> {
  const spaced = query.replace(/[:/]+/gu, " ").trim();
  const unhyphenated = spaced.replace(/-+/gu, " ").trim();
  // A bare `@` or single character would fill the menu with models and push files out.
  if (unhyphenated.replace(/\s+/gu, "").length < 2) return [];
  return unhyphenated === spaced ? [spaced] : [spaced, unhyphenated];
}

function scoreModelMentionCandidate(model: SearchableComposerModelMention, query: string): number {
  const tokens = normalizeSearchQuery(query)
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return 0;

  const fields = [
    normalizeSearchQuery(model.name),
    normalizeSearchQuery(model.providerLabel),
    normalizeSearchQuery(model.provider),
    ...(model.slug ? [normalizeSearchQuery(model.slug)] : []),
  ];

  let score = 0;
  for (const token of tokens) {
    let bestTokenScore: number | null = null;
    for (let index = 0; index < fields.length; index += 1) {
      const candidateScore = scoreQueryMatch({
        value: fields[index]!,
        query: token,
        exactBase: index * 10,
        prefixBase: index * 10 + 2,
        boundaryBase: index * 10 + 4,
        includesBase: index * 10 + 6,
      });
      if (candidateScore !== null && (bestTokenScore === null || candidateScore < bestTokenScore)) {
        bestTokenScore = candidateScore;
      }
    }
    if (bestTokenScore === null) {
      return Number.POSITIVE_INFINITY;
    }
    score += bestTokenScore;
  }
  return score;
}

/** Returns the models matching an `@` mention, best first. A bare `@` or single letter matches none. */
export function rankComposerModelMentions<T>(
  candidates: ReadonlyArray<T>,
  query: string,
  toSearchable: (candidate: T) => SearchableComposerModelMention,
): T[] {
  for (const words of mentionSearchQueries(query)) {
    // Every word must start a word of the model's names so arbitrary substrings do not crowd out files.
    const tokens = words
      .toLowerCase()
      .split(/\s+/u)
      .map((token) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(token)}`, "u"));
    const literal = candidates.filter((candidate) => {
      const model = toSearchable(candidate);
      const haystack = [model.name, model.slug ?? "", model.providerLabel, model.provider]
        .join(" ")
        .toLowerCase();
      return tokens.every((token) => token.test(haystack));
    });
    if (literal.length === 0) continue;

    return literal
      .map((candidate) => {
        const searchable = toSearchable(candidate);
        return {
          candidate,
          score: scoreModelMentionCandidate(searchable, words),
          tieBreaker: `${searchable.name}\u0000${searchable.providerLabel}`,
        };
      })
      .filter((entry) => Number.isFinite(entry.score))
      .sort(
        (left, right) =>
          left.score - right.score || left.tieBreaker.localeCompare(right.tieBreaker),
      )
      .slice(0, COMPOSER_MODEL_MENTION_LIMIT)
      .map((entry) => entry.candidate);
  }
  return [];
}

/** Prompt text naming a provider and model for the agent. No `@`, which the editor treats as a file chip. */
export function formatComposerModelMention(provider: string, model: string): string {
  return `model:${provider}/${model}`;
}

export interface ComposerModelMentionOccurrence {
  readonly provider: string;
  readonly model: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
}

const MODEL_MENTION_PATTERN = /(?<![^\s,(["'])model:([a-zA-Z][a-zA-Z0-9_-]*)\/([^\s,"']+)/gu;
const SENTENCE_PUNCTUATION = ".;:!?";
const CLOSING_BRACKETS: Readonly<Record<string, string>> = { ")": "(", "]": "[" };

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

function trimModelSlug(slug: string): string {
  let end = slug.length;
  const unmatched = new Map<string, number>();
  while (end > 0) {
    const last = slug[end - 1]!;
    if (SENTENCE_PUNCTUATION.includes(last)) {
      end -= 1;
      continue;
    }
    const opening = CLOSING_BRACKETS[last];
    if (opening === undefined) break;
    const excess = unmatched.get(last) ?? countOf(slug, last) - countOf(slug, opening);
    if (excess <= 0) break;
    unmatched.set(last, excess - 1);
    end -= 1;
  }
  return slug.slice(0, end);
}

/** Finds `model:<provider>/<model>` references written by {@link formatComposerModelMention}. */
export function collectComposerModelMentions(
  text: string,
): ReadonlyArray<ComposerModelMentionOccurrence> {
  if (!text.includes("model:")) return [];
  const occurrences: ComposerModelMentionOccurrence[] = [];
  for (const match of text.matchAll(MODEL_MENTION_PATTERN)) {
    const provider = match[1]!;
    const model = trimModelSlug(match[2]!);
    if (model.length === 0) continue;
    const start = match.index;
    const end = start + "model:".length + provider.length + 1 + model.length;
    occurrences.push({ provider, model, source: text.slice(start, end), start, end });
  }
  return occurrences;
}
