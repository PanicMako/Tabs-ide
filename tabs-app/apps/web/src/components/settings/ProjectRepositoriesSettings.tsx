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
import {
  FolderIcon,
  FolderXIcon,
  GitBranchIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { projectWorkspaceFoldersQueryOptions } from "~/lib/projectReactQuery";
import { newCommandId } from "~/lib/utils";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./WorkspaceGroup";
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
const stateIcons: Record<WorkspaceFolder["state"], LucideIcon> = {
  git: GitBranchIcon,
  plain: FolderIcon,
  missing: FolderXIcon,
};
const listLimit = 30;

/** One line in the folder list: a quiet icon tile, the name, what it is and where it lives. */
function FolderRow({
  icon: Icon,
  name,
  kind,
  path,
  tone = "default",
  action,
}: {
  readonly icon: LucideIcon;
  readonly name: string;
  readonly kind: string;
  readonly path: string;
  readonly tone?: "default" | "missing";
  readonly action?: ReactNode;
}) {
  return (
    <li className="group flex items-center gap-3 py-2.5">
      <span
        aria-hidden="true"
        className={
          tone === "missing"
            ? "flex size-5 shrink-0 items-center justify-center text-destructive"
            : "flex size-5 shrink-0 items-center justify-center text-muted-foreground"
        }
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-baseline gap-2 text-sm">
          <span
            className="truncate font-medium text-foreground"
            style={{ fontFamily: "var(--font-row, var(--font-sans))" }}
          >
            {name}
          </span>
          <span
            className={
              tone === "missing"
                ? "shrink-0 text-xs text-destructive"
                : "shrink-0 text-xs text-muted-foreground"
            }
          >
            {kind}
          </span>
        </p>
        <p className="truncate font-mono text-xs text-muted-foreground/80" title={path}>
          {path}
        </p>
      </div>
      {action}
    </li>
  );
}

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

  const scanning = repositories.isFetching || repositories.isPaused || busy;
  const rootName = folderName(workspaceRoot) || workspaceRoot;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>Repositories and folders</CardTitle>
            <CardDescription>
              Everything agents can work in for this project. Nested repositories are found
              automatically; add other folders by hand.
            </CardDescription>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Rescan repositories"
              title="Rescan repositories"
              aria-disabled={scanning}
              onClick={() => {
                if (!scanning) void queryClient.invalidateQueries({ queryKey: listKey });
              }}
            >
              <RefreshCwIcon
                aria-hidden="true"
                className={repositories.isFetching ? "animate-spin motion-reduce:animate-none" : ""}
              />
            </Button>
            <Button
              ref={addButton}
              size="sm"
              variant="outline"
              aria-disabled={!canAdd}
              onClick={() => {
                if (!canAdd) return;
                changeFolder.reset();
                setAdding(true);
              }}
            >
              <PlusIcon aria-hidden="true" />
              Add folder
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <ul
          aria-label="Project folders"
          className="divide-y divide-border/55 border-t border-border/55"
        >
          <FolderRow icon={FolderIcon} name={rootName} kind="Project root" path={workspaceRoot} />
          {folders.map((folder) => (
            <FolderRow
              key={folder.path}
              icon={stateIcons[folder.state]}
              name={folder.name}
              kind={stateLabels[folder.state]}
              path={folder.path}
              tone={folder.state === "missing" ? "missing" : "default"}
              action={
                folder.discovered !== true ? (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                    aria-label={`Remove ${folder.name} from the project`}
                    title="Remove from project"
                    disabled={busy}
                    onClick={() => apply({ untrack: folder.path })}
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground/70">Found</span>
                )
              }
            />
          ))}
        </ul>
        <p
          role="status"
          className={
            folders.length > 0 && !repositories.isError
              ? "sr-only"
              : "pt-2.5 pb-1 text-xs text-muted-foreground"
          }
        >
          {status}
        </p>
        {suggestions.length > 0 && (
          <div className="mt-2 border-t border-border/60 pt-2.5">
            <p className="text-xs font-medium text-muted-foreground">
              Listed in your workspace file
            </p>
            <ul aria-label="Folders listed in the workspace file" className="mt-1">
              {suggestions.map((folder) => (
                <FolderRow
                  key={folder.path}
                  icon={FolderIcon}
                  name={folder.name}
                  kind="Not tracked yet"
                  path={folder.path}
                  action={
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={`Add ${folder.name} to the project`}
                      disabled={!canAdd}
                      onClick={() => apply({ track: { path: folder.path, name: folder.name } })}
                    >
                      <PlusIcon aria-hidden="true" />
                      Add
                    </Button>
                  }
                />
              ))}
            </ul>
          </div>
        )}
        {mutationError && !adding && (
          <p role="alert" className="pt-2 text-xs text-destructive">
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
