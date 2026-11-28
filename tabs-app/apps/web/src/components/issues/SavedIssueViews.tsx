import { IssueListState, IssueTrackerKind, type IssueScopeRef } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { BookmarkIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";

const IssueViewFilters = Schema.Struct({
  tracker: IssueTrackerKind,
  host: Schema.String,
  scope: Schema.String,
  allLinearTeams: Schema.optionalKey(Schema.Literal(true)),
  state: IssueListState,
  query: Schema.String,
  labels: Schema.Array(Schema.String),
  assignee: Schema.optionalKey(Schema.String),
  sort: Schema.Literals(["updated", "created"]),
});
export type IssueViewFilters = typeof IssueViewFilters.Type;

const IssueView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  filters: IssueViewFilters,
});
type IssueView = typeof IssueView.Type;
const IssueViews = Schema.Array(IssueView);
const EMPTY_VIEWS: readonly IssueView[] = [];
type ViewEdit = { id: string; filters: IssueViewFilters } | { id: string };

export function SavedIssueViews({
  storageKey,
  filters,
  scopes,
  canBrowseAllLinearTeams,
  onApply,
}: {
  storageKey: string;
  filters: IssueViewFilters | null;
  scopes: readonly IssueScopeRef[];
  canBrowseAllLinearTeams: boolean;
  onApply: (filters: IssueViewFilters) => void;
}) {
  const [views, setViews] = useLocalStorage(storageKey, EMPTY_VIEWS, IssueViews);
  const [editing, setEditing] = useState<ViewEdit | null>(null);
  const [name, setName] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const renaming = editing !== null && !("filters" in editing);
  const trimmedName = name.trim();
  const nameTaken = views.some(
    (view) =>
      view.id !== editing?.id && view.name.toLocaleLowerCase() === trimmedName.toLocaleLowerCase(),
  );

  return (
    <>
      <Menu>
        <MenuTrigger ref={trigger} render={<Button size="sm" variant="outline" />}>
          <BookmarkIcon aria-hidden="true" />
          Saved views
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            disabled={!filters}
            onClick={() => {
              if (!filters) return;
              setEditing({ id: crypto.randomUUID(), filters });
              setName("");
            }}
          >
            Save current view…
          </MenuItem>
          {views.length > 0 && <MenuSeparator />}
          {views.map((view) => {
            const { tracker, host, scope } = view.filters;
            const canApply = view.filters.allLinearTeams
              ? canBrowseAllLinearTeams
              : scopes.some(
                  (candidate) =>
                    candidate.tracker === tracker &&
                    candidate.host === host &&
                    candidate.scope === scope,
                );
            return (
              <MenuSub key={view.id}>
                <MenuSubTrigger>{view.name}</MenuSubTrigger>
                <MenuSubPopup>
                  <MenuItem disabled={!canApply} onClick={() => onApply(view.filters)}>
                    Apply view
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setEditing({ id: view.id });
                      setName(view.name);
                    }}
                  >
                    Rename view…
                  </MenuItem>
                  <MenuItem
                    variant="destructive"
                    onClick={() =>
                      setViews((current) => current.filter(({ id }) => id !== view.id))
                    }
                  >
                    Delete view
                  </MenuItem>
                </MenuSubPopup>
              </MenuSub>
            );
          })}
        </MenuPopup>
      </Menu>
      {editing && (
        <Dialog open onOpenChange={(open) => !open && setEditing(null)}>
          <DialogPopup initialFocus={nameInput} finalFocus={trigger}>
            <DialogHeader>
              <DialogTitle>{renaming ? "Rename issue view" : "Save issue view"}</DialogTitle>
              <DialogDescription>
                Saved views remember search, tracker, filters, and sort order on this device.
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!trimmedName || nameTaken) return;
                setViews((current) =>
                  "filters" in editing
                    ? [...current, { ...editing, name: trimmedName }]
                    : current.map((view) =>
                        view.id === editing.id ? { ...view, name: trimmedName } : view,
                      ),
                );
                setEditing(null);
              }}
            >
              <DialogPanel>
                <label htmlFor={nameId} className="mb-1.5 block text-sm font-medium">
                  View name
                </label>
                <Input
                  id={nameId}
                  ref={nameInput}
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={nameTaken || undefined}
                  aria-describedby={nameTaken ? `${nameId}-error` : undefined}
                />
                {nameTaken && (
                  <p
                    id={`${nameId}-error`}
                    role="alert"
                    className="mt-1.5 text-sm text-destructive"
                  >
                    A saved view already has this name.
                  </p>
                )}
              </DialogPanel>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={!trimmedName || nameTaken}>
                  Save
                </Button>
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
