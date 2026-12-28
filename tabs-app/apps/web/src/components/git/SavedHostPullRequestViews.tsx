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
import {
  EMPTY_HOST_PULL_REQUEST_VIEWS,
  HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH,
  HostPullRequestViewFilters,
  HostPullRequestViews,
  hostPullRequestViewMatches,
  hostPullRequestViewNameError,
  normalizeHostPullRequestViewFilters,
  selectHostPullRequestView,
} from "./hostPullRequestSavedViews";

type ViewEdit = { id?: string; name: string };

/**
 * Saves the host panel's state, search, and sort as named views on this device. The storage key
 * names one project, so views never cross a project boundary; the marker shows when the chosen
 * view no longer describes what is on screen.
 */
export function SavedHostPullRequestViews({
  storageKey,
  filters,
  onApply,
}: {
  storageKey: string;
  /** Null while the panel has no list to describe, which leaves nothing to save. */
  filters: HostPullRequestViewFilters | null;
  onApply: (filters: HostPullRequestViewFilters) => void;
}) {
  const [views, setViews] = useLocalStorage(
    storageKey,
    EMPTY_HOST_PULL_REQUEST_VIEWS,
    HostPullRequestViews,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ViewEdit | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const { view: selectedView, modified } = selectHostPullRequestView(
    views,
    selectedId,
    (view) => filters !== null && hostPullRequestViewMatches(view, filters),
  );
  if ((selectedView?.id ?? null) !== selectedId) setSelectedId(selectedView?.id ?? null);
  const trimmedName = (editing?.name ?? "").trim();
  const nameError = editing ? hostPullRequestViewNameError(editing.name, views, editing.id) : null;

  return (
    <>
      <Menu>
        <MenuTrigger ref={trigger} render={<Button size="sm" variant="outline" />}>
          <BookmarkIcon aria-hidden="true" />
          Saved views
          {modified ? <span aria-label="Modified view">*</span> : null}
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            disabled={!filters}
            onClick={() => {
              if (!filters) return;
              setEditing({ name: "" });
            }}
          >
            Save current view…
          </MenuItem>
          {views.length > 0 && <MenuSeparator />}
          {views.map((view) => (
            <MenuSub key={view.id}>
              <MenuSubTrigger>
                {view.name}
                {selectedView?.id === view.id && modified ? "*" : null}
              </MenuSubTrigger>
              <MenuSubPopup>
                <MenuItem
                  onClick={() => onApply(normalizeHostPullRequestViewFilters(view.filters))}
                >
                  Apply view
                </MenuItem>
                {selectedView?.id === view.id && modified && filters ? (
                  <MenuItem
                    onClick={() => {
                      const next = normalizeHostPullRequestViewFilters(filters);
                      setViews((current) =>
                        current.map((candidate) =>
                          candidate.id === view.id ? { ...candidate, filters: next } : candidate,
                        ),
                      );
                    }}
                  >
                    Update view
                  </MenuItem>
                ) : null}
                <MenuItem
                  onClick={() => {
                    setEditing({ id: view.id, name: view.name });
                  }}
                >
                  Rename view…
                </MenuItem>
                <MenuItem
                  variant="destructive"
                  onClick={() =>
                    setViews((current) => current.filter((candidate) => candidate.id !== view.id))
                  }
                >
                  Delete view
                </MenuItem>
              </MenuSubPopup>
            </MenuSub>
          ))}
        </MenuPopup>
      </Menu>
      {editing ? (
        <Dialog open onOpenChange={(open) => !open && setEditing(null)}>
          <DialogPopup initialFocus={nameInput} finalFocus={trigger}>
            <DialogHeader>
              <DialogTitle>
                {editing.id ? "Rename pull request view" : "Save pull request view"}
              </DialogTitle>
              <DialogDescription>
                Saved views remember the state list, search, and sort order on this device.
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!trimmedName || nameError || !editing) return;
                const editingId = editing.id;
                if (editingId) {
                  setViews((current) =>
                    current.map((view) =>
                      view.id === editingId ? { ...view, name: trimmedName } : view,
                    ),
                  );
                } else if (filters) {
                  setViews((current) => [
                    ...current,
                    { id: crypto.randomUUID(), name: trimmedName, filters },
                  ]);
                } else {
                  return;
                }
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
                  maxLength={HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH}
                  value={editing.name}
                  onChange={(event) =>
                    setEditing((current) =>
                      current ? { ...current, name: event.target.value } : null,
                    )
                  }
                  aria-invalid={Boolean(editing.name.trim() && nameError) || undefined}
                  aria-describedby={
                    editing.name.trim() && nameError ? `${nameId}-error` : undefined
                  }
                />
                {editing.name.trim() && nameError ? (
                  <p
                    id={`${nameId}-error`}
                    role="alert"
                    className="mt-1.5 text-sm text-destructive"
                  >
                    {nameError}
                  </p>
                ) : null}
              </DialogPanel>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={!trimmedName || nameError !== null}>
                  Save
                </Button>
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
