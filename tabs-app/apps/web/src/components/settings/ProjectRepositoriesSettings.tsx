import {
  type EnvironmentId,
  type ProjectId,
  type WorkspaceFolder,
  WORKSPACE_FOLDERS_MAX,
} from "@tabs/contracts";
import {
  isNetworkPath,
  isWindowsAbsolutePath,
  normalizeProjectPathForComparison,
  normalizeProjectPathForDispatch,
} from "@tabs/shared/path";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderIcon } from "lucide-react";
import { type RefObject, useId, useRef, useState } from "react";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { projectWorkspaceFoldersQueryOptions } from "~/lib/projectReactQuery";
import { newCommandId } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

type FolderChange =
  | { readonly track: { readonly path: string; readonly name: string } }
  | { readonly untrack: string };

const stateLabels: Record<WorkspaceFolder["state"], string> = {
  git: "Git repository",
  plain: "Folder",
  missing: "Missing",
};
const listLimit = 30;

function folderName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1)?.trim() ?? "";
  const last = 127;
  return name.slice(0, (name.codePointAt(last) ?? 0) > 0xffff ? last : last + 1).trimEnd();
}

function AddFolderDialog({
  environmentId,
  workspaceRoot,
  busy,
  finalFocus,
  error,
  onAdd,
  onClose,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly workspaceRoot: string;
  readonly busy: boolean;
  readonly finalFocus: RefObject<HTMLButtonElement | null>;
  readonly error: string | null;
  readonly onAdd: (folder: { path: string; name: string }) => void;
  readonly onClose: () => void;
}) {
  const pathId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [input, setInput] = useState("");
  const raw = input.trim();
  const browsePath = raw || "../";
  const browse = useQuery({
    queryKey: ["projects", environmentId ?? null, workspaceRoot, "browse-folder", browsePath],
    queryFn: async () => {
      const api = await environmentApi(environmentId);
      return api.filesystem.browse({ cwd: workspaceRoot, partialPath: browsePath });
    },
    enabled: !isNetworkPath(browsePath) && browsePath.length <= 512 && workspaceRoot.length <= 512,
    retry: false,
  });
  const path = normalizeProjectPathForDispatch(raw);
  const selected =
    !isNetworkPath(path) && (path.startsWith("/") || isWindowsAbsolutePath(path))
      ? path
      : raw && !isNetworkPath(browsePath) && (raw === "~" || /[\\/]$/.test(raw))
        ? browse.data?.parentPath
        : undefined;
  const name = selected ? folderName(selected) : "";
  const folders = browse.data?.entries ?? [];
  const directory = normalizeProjectPathForDispatch(browse.data?.parentPath ?? "");
  const windows = isWindowsAbsolutePath(directory);
  const separator = windows ? "\\" : "/";
  const lastSeparator = windows
    ? Math.max(directory.lastIndexOf("/"), directory.lastIndexOf("\\"))
    : directory.lastIndexOf("/");
  const parent =
    directory && directory !== "/" && !/^[a-zA-Z]:[\\/]$/.test(directory)
      ? directory.slice(0, lastSeparator + 1)
      : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup initialFocus={field} finalFocus={finalFocus} showCloseButton={!busy}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (selected && name && !busy) onAdd({ path: selected, name });
          }}
        >
          <DialogHeader>
            <DialogTitle>Add folder</DialogTitle>
            <DialogDescription>
              Track a folder on the machine where this project runs.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3 pt-0">
            <div className="space-y-1.5">
              <label htmlFor={pathId} className="text-sm font-medium">
                Folder path
              </label>
              <Input
                id={pathId}
                ref={field}
                value={input}
                placeholder="Enter an absolute path or browse below"
                autoComplete="off"
                spellCheck={false}
                readOnly={busy}
                onChange={(event) => setInput(event.currentTarget.value)}
              />
            </div>
            {browse.isFetching && (
              <p role="status" className="text-xs text-muted-foreground">
                Reading folders…
              </p>
            )}
            {browse.isError && (
              <p role="status" className="text-xs text-muted-foreground">
                Folder browsing is unavailable for this path.
              </p>
            )}
            {(parent || folders.length > 0) && (
              <ul aria-label="Folders on this environment" className="max-h-52 overflow-auto">
                {parent && (
                  <li>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => setInput(parent)}
                    >
                      Parent folder
                    </Button>
                  </li>
                )}
                {folders.slice(0, listLimit).map((folder) => (
                  <li key={folder.fullPath}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      className="w-full justify-start"
                      onClick={() => setInput(folder.fullPath + separator)}
                    >
                      <FolderIcon aria-hidden="true" />
                      <span className="truncate">{folder.name}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {folders.length > listLimit && (
              <p className="text-xs text-muted-foreground">
                Type more of the folder name to narrow the list.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={busy} />}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={busy || !selected || name.length === 0}>
              {busy ? "Adding…" : "Add folder"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function ProjectRepositoriesSettings({
  projectId,
  environmentId,
  workspaceRoot,
}: {
  readonly projectId: ProjectId;
  readonly environmentId: EnvironmentId | undefined;
  readonly workspaceRoot: string;
}) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const listOptions = projectWorkspaceFoldersQueryOptions({ projectId, environmentId });
  const listKey = listOptions.queryKey;
  const scanKey = [...listKey, workspaceRoot, "workspace-suggestions"] as const;
  const repositories = useQuery(listOptions);
  const scan = useQuery({
    queryKey: scanKey,
    queryFn: async () => {
      const api = await environmentApi(environmentId);
      return api.workspace.scanFolders({ workspaceRoot });
    },
    enabled: repositories.isSuccess,
    retry: false,
  });
  const changeFolder = useMutation({
    mutationFn: async (change: FolderChange) => {
      const api = await environmentApi(environmentId);
      await api.orchestration.dispatchCommand({
        type: "project.meta.update",
        commandId: newCommandId(),
        projectId,
        ...("track" in change
          ? { trackFolders: [change.track] }
          : { untrackFolders: [change.untrack] }),
      });
    },
    onSuccess: async (_, change) => {
      await queryClient.invalidateQueries({ queryKey: listKey });
      if ("track" in change) {
        setNotice(`Added ${change.track.name}.`);
        setAdding(false);
      } else {
        setNotice("Removed folder from the project.");
      }
    },
  });

  const folders = repositories.data?.folders ?? [];
  const existingPaths = new Set([
    normalizeProjectPathForComparison(workspaceRoot),
    ...folders.map((folder) => normalizeProjectPathForComparison(folder.path)),
  ]);
  const suggestions =
    scan.data?.folders.filter(
      (folder) =>
        folder.source === "code-workspace" &&
        !existingPaths.has(normalizeProjectPathForComparison(folder.path)),
    ) ?? [];
  const busy = changeFolder.isPending;
  const canAdd = repositories.isSuccess && !busy && folders.length < WORKSPACE_FOLDERS_MAX;
  const mutationError = changeFolder.isError
    ? changeFolder.error.message || "Could not update the project folders."
    : null;
  const status = repositories.isPaused
    ? "Waiting to connect to the project’s environment."
    : repositories.isFetching
      ? "Scanning for repositories…"
      : repositories.isError
        ? "Could not scan this project for repositories."
        : folders.length === 0
          ? "No nested repositories or tracked folders found."
          : `${folders.length} ${folders.length === 1 ? "folder" : "folders"} found.`;

  const apply = (change: FolderChange) => {
    setNotice(null);
    changeFolder.mutate(change);
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-sm font-semibold">Repositories and folders</CardTitle>
            <CardDescription>
              Discovered repositories and folders tracked for this project.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="ghost"
              aria-disabled={repositories.isFetching || repositories.isPaused || busy}
              onClick={() => {
                if (!repositories.isFetching && !repositories.isPaused && !busy)
                  void queryClient.invalidateQueries({ queryKey: listKey });
              }}
            >
              Rescan repositories
            </Button>
            <Button
              ref={addButton}
              size="xs"
              variant="outline"
              aria-disabled={!canAdd}
              onClick={() => {
                if (!canAdd) return;
                changeFolder.reset();
                setAdding(true);
              }}
            >
              Add folder
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <p
          role="status"
          className={
            folders.length > 0 && !repositories.isError
              ? "sr-only"
              : "text-sm text-muted-foreground"
          }
        >
          {status}
        </p>
        {folders.length > 0 && (
          <ul aria-label="Project folders" className="divide-y divide-border">
            {folders.map((folder) => (
              <li
                key={folder.path}
                className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {folder.name}
                    <Badge variant="outline">{stateLabels[folder.state]}</Badge>
                  </p>
                  <p className="break-all font-mono text-xs text-muted-foreground">{folder.path}</p>
                </div>
                {folder.discovered !== true && (
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={`Remove ${folder.name} from the project`}
                    disabled={busy}
                    onClick={() => apply({ untrack: folder.path })}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {suggestions.length > 0 && (
          <ul
            aria-label="Folders listed in the workspace file"
            className="mt-3 divide-y divide-border border-t border-border"
          >
            {suggestions.map((folder) => (
              <li
                key={folder.path}
                className="flex items-center justify-between gap-2 py-2 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {folder.name}
                    <Badge variant="outline">In workspace file</Badge>
                  </p>
                  <p className="break-all font-mono text-xs text-muted-foreground">{folder.path}</p>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Add ${folder.name} to the project`}
                  disabled={!canAdd}
                  onClick={() => apply({ track: { path: folder.path, name: folder.name } })}
                >
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )}
        {mutationError && !adding && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {mutationError}
          </p>
        )}
        <p className="sr-only" role="status" aria-label="Folder changes">
          {notice}
        </p>
      </CardContent>
      {adding && (
        <AddFolderDialog
          environmentId={environmentId}
          workspaceRoot={workspaceRoot}
          busy={busy}
          finalFocus={addButton}
          error={mutationError}
          onAdd={(folder) => apply({ track: folder })}
          onClose={() => setAdding(false)}
        />
      )}
    </Card>
  );
}
