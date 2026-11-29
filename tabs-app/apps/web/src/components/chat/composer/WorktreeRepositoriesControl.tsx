import { TASK_FOLDER_DEFAULT_REPOSITORIES_MAX, type WorkspaceFolder } from "@tabs/contracts";
import { ChevronDownIcon, FolderGitIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../../ui/popover";
import "../composer-menu.css";

export function WorktreeRepositoriesControl(props: {
  readonly choices: ReadonlyArray<WorkspaceFolder>;
  readonly selected: ReadonlyArray<string>;
  readonly needsChoice: boolean;
  readonly projectIsRepository: boolean;
  readonly baseRef: string;
  readonly onChange: (paths: ReadonlyArray<string>) => void;
  readonly onBaseRefChange: (ref: string) => void;
}) {
  const { choices, selected } = props;
  const [filter, setFilter] = useState("");
  const normalizedFilter = filter.trim().toLowerCase();
  const visible =
    normalizedFilter === ""
      ? choices
      : choices.filter(
          ({ name, path }) =>
            name.toLowerCase().includes(normalizedFilter) ||
            path.toLowerCase().includes(normalizedFilter),
        );
  const count = selected.length;
  const selectionLabel = props.needsChoice
    ? "Choose repositories"
    : count === 0
      ? "No repositories selected"
      : count === 1
        ? "1 repository"
        : `${count} repositories`;

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) setFilter("");
      }}
    >
      <PopoverTrigger
        render={<Button type="button" variant="ghost" size="xs" />}
        className="min-w-0 justify-start text-muted-foreground"
        aria-label={`Repositories in the new worktree: ${selectionLabel}`}
      >
        <FolderGitIcon aria-hidden="true" />
        <span className="truncate">{selectionLabel}</span>
        <ChevronDownIcon aria-hidden="true" className="opacity-60" />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start">
        <div className="grid w-72 max-w-full gap-3">
          <div className="grid gap-1">
            <PopoverTitle className="[font-family:var(--font-section,var(--font-display))]">Repositories in the new worktree</PopoverTitle>
            <PopoverDescription>
              {props.projectIsRepository
                ? "The project repository is always included. Choose any additional repositories to isolate."
                : "Choose at least one repository. Each selected repository gets its own worktree."}
            </PopoverDescription>
          </div>
          {choices.length > TASK_FOLDER_DEFAULT_REPOSITORIES_MAX && (
            <Input
              size="sm"
              type="search"
              aria-label="Filter repositories"
              placeholder="Filter repositories"
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
          )}
          <fieldset className="grid min-w-0 gap-1">
            <legend className="sr-only">Included repositories</legend>
            <div className="cm-list max-h-52 overflow-y-auto p-0">
              {visible.length === 0 && (
                <p role="status" className="cm-empty">
                  No repositories match.
                </p>
              )}
              {visible.map(({ name, path }) => (
                <label
                  key={path}
                  className="cm-item cursor-pointer"
                >
                  <Checkbox
                    checked={selected.includes(path)}
                    onCheckedChange={(checked) =>
                      props.onChange(
                        checked ? [...selected, path] : selected.filter((value) => value !== path),
                      )
                    }
                  />
                  <span className="cm-item-text">
                    <span className="cm-item-name">{name}</span>
                    <span
                      className="cm-item-support cm-item-support-clip [font-family:var(--font-mono)]"
                      title={path}
                    >
                      {path}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {choices.length > 1 && (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={count === choices.length}
                onClick={() => props.onChange(choices.map(({ path }) => path))}
              >
                Select all
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={count === 0 && !props.needsChoice}
                onClick={() => props.onChange([])}
              >
                Select none
              </Button>
            </div>
          )}
          {!props.projectIsRepository && (
            <label className="grid gap-1 font-[family-name:var(--font-ui-meta)] text-xs text-muted-foreground">
              Base branch
              <Input
                size="sm"
                value={props.baseRef}
                onChange={(event) => props.onBaseRefChange(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                }}
                placeholder="Each repository’s default branch"
              />
            </label>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
