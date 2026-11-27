import { resolveProviderInstanceDisplayName } from "@tabs/client-runtime/state/provider-instance-display";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ProviderDriverKind,
  type ServerProvider,
} from "@tabs/contracts";
import { normalizeSearchQuery, scoreQueryMatch } from "@tabs/shared/searchRanking";

const COMPOSER_MODEL_MENTION_LIMIT = 8;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export interface SearchableComposerModelMention {
  readonly name: string;
  readonly shortName?: string;
  readonly subProvider?: string;
  readonly slug?: string;
  readonly instanceId?: string;
  readonly provider: string;
  readonly providerLabel: string;
}

export interface MentionableComposerModelOption {
  readonly instanceId: string;
  readonly driverKind: ProviderDriverKind;
  readonly providerLabel: string;
  readonly accentColor?: string | undefined;
  readonly showInstanceBadge: boolean;
  readonly slug: string;
  readonly name: string;
  readonly shortName?: string | undefined;
  readonly subProvider?: string | undefined;
}

/** Derives mentionable models across all enabled, available, text-capable configured instances. */
export function deriveMentionableModelOptions(
  providers: ReadonlyArray<ServerProvider>,
  supportedDrivers: ReadonlySet<ProviderDriverKind>,
): MentionableComposerModelOption[] {
  const eligible = providers.filter(
    (provider) =>
      provider.enabled &&
      isProviderAvailable(provider) &&
      isProviderTextGenerationCapable(provider) &&
      supportedDrivers.has(provider.driver),
  );
  const driverCounts = new Map<ProviderDriverKind, number>();
  for (const provider of eligible) {
    driverCounts.set(provider.driver, (driverCounts.get(provider.driver) ?? 0) + 1);
  }

  const options: MentionableComposerModelOption[] = [];
  for (const provider of eligible) {
    const providerLabel = resolveProviderInstanceDisplayName(provider);
    const showInstanceBadge =
      Boolean(provider.accentColor?.trim()) || (driverCounts.get(provider.driver) ?? 0) > 1;
    for (const model of provider.models) {
      if (model.isLegacy) continue;
      options.push({
        instanceId: provider.instanceId,
        driverKind: provider.driver,
        providerLabel,
        ...(provider.accentColor ? { accentColor: provider.accentColor } : {}),
        showInstanceBadge,
        slug: model.slug,
        name: model.name,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
      });
    }
  }
  return options;
}

/** Builds chip labels keyed by `model:<instanceId>/<slug>`, disambiguating duplicate models by instance. */
export function buildComposerModelChipLabels(
  options: ReadonlyArray<
    Pick<MentionableComposerModelOption, "instanceId" | "providerLabel" | "slug" | "name">
  >,
): ReadonlyMap<string, string> {
  const slugCounts = new Map<string, number>();
  const nameCounts = new Map<string, number>();
  for (const option of options) {
    slugCounts.set(option.slug, (slugCounts.get(option.slug) ?? 0) + 1);
    nameCounts.set(option.name, (nameCounts.get(option.name) ?? 0) + 1);
  }

  const labels = new Map<string, string>();
  for (const option of options) {
    const isDuplicate =
      (slugCounts.get(option.slug) ?? 0) > 1 || (nameCounts.get(option.name) ?? 0) > 1;
    labels.set(
      formatComposerModelMention(option.instanceId, option.slug),
      isDuplicate ? `${option.name} · ${option.providerLabel}` : option.name,
    );
  }
  return labels;
}

/** Resolves a model chip's display label, falling back to the raw model slug when unknown. */
export function formatComposerModelChipLabel(
  instanceId: string,
  model: string,
  labels?: ReadonlyMap<string, string>,
): string {
  return labels?.get(formatComposerModelMention(instanceId, model)) ?? model;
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
    ...(model.shortName ? [normalizeSearchQuery(model.shortName)] : []),
    ...(model.subProvider ? [normalizeSearchQuery(model.subProvider)] : []),
    normalizeSearchQuery(model.providerLabel),
    normalizeSearchQuery(model.provider),
    ...(model.instanceId && model.instanceId !== model.provider
      ? [normalizeSearchQuery(model.instanceId)]
      : []),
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
      const haystack = [
        model.name,
        model.shortName ?? "",
        model.subProvider ?? "",
        model.slug ?? "",
        model.providerLabel,
        model.provider,
        model.instanceId ?? "",
      ]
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
          tieBreaker: `${searchable.name}\u0000${searchable.providerLabel}\u0000${searchable.instanceId ?? searchable.provider}`,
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

/** Prompt text naming a provider instance and model for the agent. No `@`, which the editor treats as a file chip. */
export function formatComposerModelMention(instanceId: string, model: string): string {
  return `model:${instanceId}/${model}`;
}

export interface ComposerModelMentionOccurrence {
  readonly instanceId: string;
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

/** Finds `model:<instance>/<model>` references written by {@link formatComposerModelMention}. */
export function collectComposerModelMentions(
  text: string,
): ReadonlyArray<ComposerModelMentionOccurrence> {
  if (!text.includes("model:")) return [];
  const occurrences: ComposerModelMentionOccurrence[] = [];
  for (const match of text.matchAll(MODEL_MENTION_PATTERN)) {
    const instanceId = match[1]!;
    const model = trimModelSlug(match[2]!);
    if (model.length === 0) continue;
    const start = match.index;
    const end = start + "model:".length + instanceId.length + 1 + model.length;
    occurrences.push({ instanceId, model, source: text.slice(start, end), start, end });
  }
  return occurrences;
}
