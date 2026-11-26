import type { EnvironmentId, IssueScopeRef, NativeApi } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Failure } from "./IssueControls";

type Candidate = {
  value: string;
  label: string;
  description: string | null;
  color: string | null;
  aliases: readonly string[];
};

const nameKey = (value: string) => value.toLowerCase();

export function IssueCandidatePicker({
  api,
  environmentId,
  scope,
  kind,
  label,
  value,
  mode,
  single = false,
  disabled = false,
  onChange,
}: {
  api: NativeApi["issues"];
  environmentId: EnvironmentId;
  scope: IssueScopeRef;
  kind: "labels" | "assignees";
  label: string;
  value: readonly string[];
  mode: "filter" | "write";
  single?: boolean;
  disabled?: boolean;
  onChange: (values: readonly string[], displayNames: readonly string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const query = useQuery({
    queryKey: [
      "issue-candidates",
      environmentId,
      scope.projectId,
      scope.tracker,
      scope.host,
      scope.scope,
    ],
    queryFn: () =>
      api.candidates({
        projectId: scope.projectId,
        tracker: scope.tracker,
        host: scope.host,
        scope: scope.scope,
      }),
    enabled: open,
    retry: false,
    staleTime: 60_000,
  });
  const isLabels = kind === "labels";
  const searchLabel = isLabels ? "Search labels" : "Search people";
  const options: Candidate[] = isLabels
    ? (query.data?.labels ?? []).map(({ name, description, color }) => ({
        value: name,
        label: name,
        description,
        color: color && /^#?[\da-f]{6}$/i.test(color) ? `#${color.replace(/^#/, "")}` : null,
        aliases: [name],
      }))
    : (query.data?.assignees ?? []).map(({ id, login, name }) => ({
        value: mode === "filter" ? login : id,
        label: login,
        description: name && name !== login ? name : null,
        color: null,
        aliases: [id, login],
      }));
  const candidates = [
    ...new Map(options.map((option) => [nameKey(option.value), option])).values(),
  ];
  const names = new Map(value.map((name) => [nameKey(name), name]));
  const needle = nameKey(search.trim());
  const visible = candidates.filter(
    (candidate) =>
      nameKey(candidate.label).includes(needle) ||
      nameKey(candidate.description ?? "").includes(needle),
  );
  const displayNames = new Map(
    candidates.flatMap((candidate) =>
      candidate.aliases.map((alias) => [nameKey(alias), candidate.label] as const),
    ),
  );

  function toggle(candidate: Candidate, selected: readonly string[]) {
    const removed = new Set(selected.map(nameKey));
    const next =
      removed.size > 0
        ? value.filter((name) => !removed.has(nameKey(name)))
        : single
          ? [candidate.value]
          : [...value, candidate.value];
    onChange(
      next,
      next.map((name) => displayNames.get(nameKey(name)) ?? name),
    );
    if (single) setOpen(false);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSearch("");
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        render={<Button type="button" size="sm" variant="outline" className="max-w-full" />}
      >
        <span className="truncate">{label}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" initialFocus={searchInput} className="w-64">
        <div className="grid gap-2">
          <PopoverTitle>{isLabels ? "Labels" : "Assignees"}</PopoverTitle>
          <Input
            ref={searchInput}
            type="search"
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
          {query.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              {isLabels ? "Loading labels…" : "Loading assignees…"}
            </p>
          )}
          <Failure error={query.error} onRetry={() => void query.refetch()} />
          {query.data && visible.length === 0 && (
            <p role="status" className="text-sm text-muted-foreground">
              {isLabels ? "No matching labels." : "No matching people."}
            </p>
          )}
          {value.length > 0 && mode === "filter" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                onChange([], []);
                setOpen(false);
              }}
            >
              {isLabels ? "Clear labels" : "Anyone"}
            </Button>
          )}
          <ul className="max-h-56 overflow-y-auto">
            {visible.map((candidate) => {
              const selected = candidate.aliases.flatMap(
                (alias) => names.get(nameKey(alias)) ?? [],
              );
              const checked = selected.length > 0;
              return (
                <li key={candidate.value}>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-auto w-full justify-between px-2 py-1.5 text-left whitespace-normal"
                    aria-pressed={checked}
                    disabled={!single && !checked && value.length >= 50}
                    onClick={() => toggle(candidate, selected)}
                  >
                    {candidate.color && (
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: candidate.color }}
                      />
                    )}
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="break-words">{candidate.label}</span>
                      {candidate.description && (
                        <span className="break-words text-xs font-normal text-muted-foreground">
                          {candidate.description}
                        </span>
                      )}
                    </span>
                    {checked && <CheckIcon aria-hidden="true" />}
                  </Button>
                </li>
              );
            })}
          </ul>
          {query.data?.truncated && (
            <p className="text-xs text-muted-foreground">
              {isLabels
                ? "More labels exist than are listed here."
                : "More people exist than are listed here."}
            </p>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
