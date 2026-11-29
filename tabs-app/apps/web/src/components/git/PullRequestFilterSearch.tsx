import {
  pullRequestHostOf,
  type NativeApi,
  type ProjectId,
  type PullRequestFilterOptionsInput,
  type PullRequestListFilters,
  type RepositoryIdentity,
  type SourceControlProviderKind,
} from "@tabs/contracts";
import { sourceControlRepositorySelector } from "@tabs/shared/sourceControl";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
  AutocompleteStatus,
} from "../ui/autocomplete";

export type PullRequestFilterScope = Pick<PullRequestFilterOptionsInput, "host" | "repository"> & {
  projectId: ProjectId;
};

export function pullRequestFilterScope(
  projectId: ProjectId | null | undefined,
  identity: RepositoryIdentity | null | undefined,
): PullRequestFilterScope | null {
  if (!projectId) return null;
  const repository = sourceControlRepositorySelector(identity);
  return {
    projectId,
    ...(repository ? { repository } : {}),
    ...(identity?.provider && identity.provider !== "unknown"
      ? { host: pullRequestHostOf(identity, identity.provider as SourceControlProviderKind) }
      : {}),
  };
}

function qualifier(value: string) {
  const match = /^(-?label|author):(.*)$/iu.exec(value.trimStart());
  if (match?.[1] && match[2] !== undefined) {
    const prefix = match[1].toLowerCase();
    return {
      prefix,
      kind: prefix === "author" ? ("authors" as const) : ("labels" as const),
      query: match[2].trim().replace(/^"|"$/gu, ""),
    };
  }
  const reference = /^([#!])(.*)$/u.exec(value.trimStart());
  if (reference?.[1] && reference[2] !== undefined) {
    return {
      prefix: reference[1],
      kind: "references" as const,
      sigil: reference[1] === "!" ? ("!" as const) : ("#" as const),
      query: reference[2].trim(),
    };
  }
  return null;
}

export function parsePullRequestFilterSearch(value: string): {
  filters?: PullRequestListFilters;
  reference?: number;
  text?: string;
} {
  const text = value.trim();
  const parsed = qualifier(text);
  if (parsed?.kind === "references" && /^\d+$/u.test(parsed.query)) {
    const reference = Number(parsed.query);
    if (Number.isSafeInteger(reference) && reference > 0) return { reference };
  }
  if (parsed?.query && parsed.query.length <= 200) {
    if (parsed.kind === "authors" && !/\s/u.test(parsed.query)) {
      return { filters: { author: parsed.query } };
    }
    if (parsed.kind === "labels") {
      return {
        filters:
          parsed.prefix === "-label"
            ? { excludedLabels: [parsed.query] }
            : { labels: [[parsed.query]] },
      };
    }
  }
  return text ? { text: text.slice(0, 200) } : {};
}

type SearchOption = { value: string; description?: string };

export function PullRequestFilterSearch({
  api,
  environmentId,
  scope,
  value,
  onValueChange,
  onSelect,
  placeholder = "Search pull requests",
}: {
  api: NativeApi | null;
  environmentId?: string | undefined;
  scope: PullRequestFilterScope | null;
  value: string;
  onValueChange: (value: string) => void;
  onSelect: (value: string) => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const parsed = qualifier(value);
  const query = parsed?.query.slice(0, 100) ?? "";
  const [debounced] = useDebouncedValue(query, { wait: 250 });
  const input: PullRequestFilterOptionsInput | null =
    scope && parsed
      ? {
          ...scope,
          kind: parsed.kind,
          ...(parsed.kind === "references" ? { sigil: parsed.sigil } : {}),
          ...(debounced ? { query: debounced } : {}),
        }
      : null;
  const enabled = open && input !== null && api !== null;
  const hosted = useQuery({
    queryKey: [
      "environment",
      environmentId ?? "primary",
      "git",
      "pull-request-filter-options",
      input,
    ],
    queryFn: () => api!.pullRequests.filterOptions(input!),
    enabled: enabled && query === debounced,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const data = enabled && query === debounced ? hosted.data : undefined;
  const options: SearchOption[] = [];
  if (parsed?.kind === "authors") {
    for (const actor of data?.authors ?? []) {
      options.push({ value: `author:${actor.login}` });
    }
  } else if (parsed?.kind === "labels") {
    for (const label of data?.labels ?? []) {
      options.push({ value: `${parsed.prefix}:${label.name}` });
    }
  } else if (parsed?.kind === "references") {
    for (const reference of data?.references ?? []) {
      if (reference.kind !== "change-request") continue;
      options.push({ value: `${parsed.sigil}${reference.number}`, description: reference.title });
    }
  }
  const visible = Array.from(
    new Map(options.map((option) => [option.value, option])).values(),
  ).slice(0, 30);
  const searching = enabled && (query !== debounced || hosted.isFetching);

  return (
    <Autocomplete
      items={visible}
      itemToStringValue={(item) => item.value}
      mode="none"
      value={value}
      open={enabled}
      onOpenChange={setOpen}
      openOnInputClick
      onValueChange={(next, details) => {
        onValueChange(next);
        if (details.reason === "item-press") onSelect(next);
        if (details.reason === "input-change") setOpen(true);
      }}
    >
      <AutocompleteInput
        aria-label="Search pull requests"
        type="search"
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
      />
      {enabled ? (
        <AutocompletePopup align="start">
          {visible.length > 0 ? (
            <AutocompleteList className="max-h-60 overflow-auto p-1">
              {(option: SearchOption) => (
                <AutocompleteItem key={option.value} value={option} className="gap-2 text-xs">
                  <span className="shrink-0">{option.value}</span>
                  {option.description ? (
                    <span className="truncate text-muted-foreground">{option.description}</span>
                  ) : null}
                </AutocompleteItem>
              )}
            </AutocompleteList>
          ) : (
            <AutocompleteStatus>
              {searching
                ? "Searching…"
                : hosted.isError
                  ? "Suggestions unavailable"
                  : "No suggestions"}
            </AutocompleteStatus>
          )}
        </AutocompletePopup>
      ) : null}
    </Autocomplete>
  );
}
