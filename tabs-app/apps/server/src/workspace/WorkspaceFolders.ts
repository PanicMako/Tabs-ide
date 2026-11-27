import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import {
  PROJECT_TRACKED_FOLDERS_MAX,
  T3_PROJECT_FILE_NAME,
  TABS_PROJECT_FILE_NAME,
  WORKSPACE_FOLDERS_MAX,
  WorkspaceFoldersError,
  WorktreeLayout,
  type ProjectTrackedFolder,
  type WorkspaceFolder,
  type WorkspaceListFoldersResult,
  type WorkspaceScanFoldersResult,
  type WorkspaceScannedFolder,
} from "@tabs/contracts";
import { fromLenientJson } from "@tabs/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { expandHomePath } from "../pathExpansion.ts";

const METADATA_MAX_BYTES = 256 * 1024;
const FOLDER_NAME_MAX = 128;

const decodeProjectConfig = Schema.decodeUnknownOption(
  fromLenientJson(
    Schema.Struct({ ignoreRepositories: Schema.optional(Schema.Array(Schema.String)) }),
  ),
);
const decodeWorktreeLayout = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Struct({ worktreeLayout: Schema.optional(Schema.Unknown) })),
);
const decodeCodeWorkspace = Schema.decodeUnknownOption(
  fromLenientJson(
    Schema.Struct({
      folders: Schema.optional(
        Schema.Array(
          Schema.Struct({
            path: Schema.optional(Schema.String),
            name: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
);

function relativeWithin(root: string, candidate: string): string | null {
  const relative = path.relative(root, candidate);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
    ? null
    : relative;
}

function isLocalAbsolutePath(value: string): boolean {
  if (!path.isAbsolute(value) || value.includes("\0")) return false;
  if (process.platform !== "win32") return true;
  // Only fully qualified local-drive paths. UNC and device namespaces can open a connection.
  const drivePath = value.slice(2);
  const deviceName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i;
  return (
    /^[a-z]:[/\\]/i.test(value) &&
    !/[<>:"|?*]/.test(drivePath) &&
    !drivePath.split(/[/\\]/).some((part) => deviceName.test(part.trimEnd()))
  );
}

function containsGitMetadata(value: string): boolean {
  return value.split(path.sep).some((part) => part.toLowerCase() === ".git");
}

const gitEntry = (directory: string) => fs.lstat(path.join(directory, ".git")).catch(() => null);

const folderKey = (directory: string) =>
  process.platform === "win32" ? directory.toLowerCase() : directory;

/** Inspect links before following them, optionally keeping all probes within one workspace. */
async function resolveDirectory(
  candidate: string,
  options: {
    readonly within?: { readonly root: string; readonly displayRoot: string };
    readonly followLinks?: boolean;
  } = {},
): Promise<string | null> {
  const { within, followLinks = true } = options;
  let directory = within?.root ?? path.parse(candidate).root;
  let remaining = path.relative(directory, candidate).split(path.sep).filter(Boolean);
  let links = 0;
  while (remaining.length > 0) {
    const [component, ...rest] = remaining;
    const entryPath = path.join(directory, component!);
    const entry = await fs.lstat(entryPath).catch(() => null);
    if (entry?.isDirectory()) {
      directory = entryPath;
      remaining = rest;
      continue;
    }
    if (!followLinks || !entry?.isSymbolicLink() || ++links > 40) return null;
    const target = await fs.readlink(entryPath).catch(() => null);
    if (target === null) return null;
    // Node reports some Windows junction targets with a drive-local namespace prefix.
    const localTarget =
      process.platform === "win32" ? target.replace(/^\\\\\?\\(?=[a-z]:[/\\])/i, "") : target;
    const resolved = path.resolve(directory, localTarget);
    if (!isLocalAbsolutePath(resolved)) return null;
    if (within === undefined) {
      directory = path.parse(resolved).root;
      remaining = [...path.relative(directory, resolved).split(path.sep).filter(Boolean), ...rest];
    } else {
      const relative =
        relativeWithin(within.root, resolved) ?? relativeWithin(within.displayRoot, resolved);
      if (relative === null || containsGitMetadata(relative)) return null;
      directory = within.root;
      remaining = [...relative.split(path.sep).filter(Boolean), ...rest];
    }
  }
  return directory;
}

async function canonicalLocalPath(value: string): Promise<string | null> {
  if (!isLocalAbsolutePath(value)) return null;
  // Windows can follow a local junction to UNC, so resolve links before asking the OS to canonicalize.
  const directory = process.platform === "win32" ? await resolveDirectory(value) : value;
  return directory === null ? null : fs.realpath(directory).catch(() => null);
}

async function readMetadata(root: string, name: string): Promise<string | undefined> {
  const filePath = path.join(root, name);
  try {
    const entry = await fs.lstat(filePath);
    if (!entry.isFile() || entry.size > METADATA_MAX_BYTES) return undefined;
    const file = await fs.open(
      filePath,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
    try {
      if (!(await file.stat()).isFile()) return undefined;
      const buffer = Buffer.alloc(METADATA_MAX_BYTES + 1);
      const { bytesRead } = await file.read(buffer);
      return bytesRead > METADATA_MAX_BYTES ? undefined : buffer.toString("utf8", 0, bytesRead);
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

async function readWorktreeLayoutMetadata(root: string): Promise<unknown> {
  const contents =
    (await readMetadata(root, TABS_PROJECT_FILE_NAME)) ??
    (await readMetadata(root, T3_PROJECT_FILE_NAME));
  return Option.getOrUndefined(decodeWorktreeLayout(contents))?.worktreeLayout;
}

export async function readWorkspaceWorktreeLayout(
  root: string,
): Promise<typeof WorktreeLayout.Type | null> {
  const metadata = await readWorktreeLayoutMetadata(root);
  if (metadata == null) return null;
  const layout = Option.getOrUndefined(Schema.decodeUnknownOption(WorktreeLayout)(metadata));
  if (
    !layout ||
    [layout.create, layout.remove].some(
      (command) => command !== undefined && (!command.trim() || command.includes("\0")),
    )
  ) {
    throw new Error(
      "worktreeLayout in tabs.json or t3.json requires a create command and accepts an optional remove command.",
    );
  }
  return layout;
}

function boundedName(name: string, directory: string): string {
  const label = name.trim() || path.basename(directory).trim() || path.basename(directory);
  const lastCodeUnit = label.charCodeAt(FOLDER_NAME_MAX - 1);
  const nextCodeUnit = label.charCodeAt(FOLDER_NAME_MAX);
  const splitsSurrogatePair =
    lastCodeUnit >= 0xd800 &&
    lastCodeUnit <= 0xdbff &&
    nextCodeUnit >= 0xdc00 &&
    nextCodeUnit <= 0xdfff;
  return label.slice(0, splitsSurrogatePair ? FOLDER_NAME_MAX - 1 : FOLDER_NAME_MAX).trimEnd();
}

export const defaultTrackedFolderName = (directory: string): string => boundedName("", directory);

async function readWorkspace(workspaceRoot: string) {
  const displayRoot = path.resolve(expandHomePath(workspaceRoot));
  const root = await canonicalLocalPath(displayRoot);
  if (root === null || !isLocalAbsolutePath(root)) throw new Error("Invalid workspace path.");
  const entries = (await fs.readdir(root, { withFileTypes: true })).toSorted((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  const config = Option.getOrUndefined(
    decodeProjectConfig(
      (await readMetadata(root, TABS_PROJECT_FILE_NAME)) ??
        (await readMetadata(root, T3_PROJECT_FILE_NAME)),
    ),
  );
  const ignored = (config?.ignoreRepositories ?? [])
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "" && !path.isAbsolute(entry))
    .map((entry) => path.resolve(root, entry))
    .filter((entry) => relativeWithin(root, entry) !== null);
  const submodules = ((await readMetadata(root, ".gitmodules")) ?? "")
    .split(/\r?\n/)
    .flatMap((line) => {
      const modulePath = /^\s*path\s*=\s*(.*?)\s*$/.exec(line)?.[1];
      if (!modulePath) return [];
      const directory = path.resolve(root, modulePath.replaceAll('"', "").replaceAll("\\", "/"));
      return relativeWithin(root, directory) ? [directory] : [];
    });
  const manifest = entries.find((entry) => entry.name.endsWith(".code-workspace"));
  const workspace =
    manifest && Option.getOrUndefined(decodeCodeWorkspace(await readMetadata(root, manifest.name)));
  return {
    displayRoot,
    root,
    entries,
    ignored,
    submodules,
    manifestFolders: workspace?.folders ?? [],
    codeWorkspaceFile: manifest && workspace ? path.join(displayRoot, manifest.name) : null,
  };
}

type WorkspaceDirectory = Awaited<ReturnType<typeof readWorkspace>>;

async function findFolders(
  workspace: WorkspaceDirectory,
  options: {
    readonly listOnly?: boolean;
    readonly includeOutsideSuggestions?: boolean;
    readonly trackedPaths?: ReadonlyArray<string>;
  },
): Promise<ReadonlyArray<WorkspaceScannedFolder>> {
  const { displayRoot, root, entries } = workspace;
  const trackedPaths = options.trackedPaths ?? [];
  const seen = new Set(trackedPaths.map(folderKey));
  const limit = WORKSPACE_FOLDERS_MAX - trackedPaths.length;
  const folders: WorkspaceScannedFolder[] = [];
  const excluded = options.listOnly
    ? [...workspace.ignored, ...workspace.submodules]
    : workspace.submodules;
  const isExcluded = (directory: string) =>
    excluded.some((entry) => relativeWithin(entry, directory) !== null);
  const canonicalFolder = async (relative: string) => {
    if (relative === "" || containsGitMetadata(relative) || isExcluded(path.join(root, relative))) {
      return null;
    }
    const canonical = await resolveDirectory(path.join(root, relative), {
      within: { root, displayRoot },
    });
    return canonical === null || canonical === root || isExcluded(canonical) ? null : canonical;
  };
  const addFolder = (folder: WorkspaceScannedFolder, canonical: string) => {
    const key = folderKey(canonical);
    if (folder.name === "" || seen.has(key)) return;
    seen.add(key);
    folders.push(folder);
  };

  for (const folder of workspace.manifestFolders) {
    if (folders.length >= limit) break;
    const value = folder.path?.trim();
    if (!value) continue;
    const listed = path.resolve(displayRoot, value);
    if (!isLocalAbsolutePath(listed) || containsGitMetadata(listed)) continue;
    const relative = relativeWithin(displayRoot, listed) ?? relativeWithin(root, listed);
    const name = boundedName(folder.name ?? "", listed);
    if (relative === null) {
      // Manifest entries may name arbitrary paths. Only an explicit mutation can probe one.
      if (
        options.includeOutsideSuggestions &&
        relativeWithin(listed, displayRoot) === null &&
        relativeWithin(listed, root) === null
      ) {
        addFolder({ path: listed, name, isGitRepository: false, source: "code-workspace" }, listed);
      }
      continue;
    }
    const canonical = await canonicalFolder(relative);
    if (canonical === null) continue;
    const git = await gitEntry(canonical);
    if (options.listOnly && !git?.isDirectory()) continue;
    addFolder(
      {
        path: path.join(displayRoot, relative),
        name,
        isGitRepository: git?.isDirectory() === true || git?.isFile() === true,
        source: "code-workspace",
      },
      canonical,
    );
  }

  const isVisibleFolder = (entry: (typeof entries)[number]) =>
    (entry.isDirectory() || entry.isSymbolicLink()) &&
    !entry.name.startsWith(".") &&
    entry.name !== "node_modules";
  const addChildRepository = (relative: string, canonical: string) => {
    const directory = path.join(displayRoot, relative);
    addFolder(
      {
        path: directory,
        name: defaultTrackedFolderName(directory),
        isGitRepository: true,
        source: "child",
      },
      canonical,
    );
  };
  for (const child of entries.filter(isVisibleFolder)) {
    if (folders.length >= limit) break;
    const canonical = await canonicalFolder(child.name);
    if (canonical === null) continue;
    const git = await gitEntry(canonical);
    if (git?.isDirectory()) {
      addChildRepository(child.name, canonical);
    } else if (git === null) {
      const nested = await fs.readdir(canonical, { withFileTypes: true }).catch(() => []);
      for (const name of nested
        .filter(isVisibleFolder)
        .map((entry) => entry.name)
        .toSorted()) {
        if (folders.length >= limit) break;
        const relative = path.join(child.name, name);
        const nestedDirectory = await canonicalFolder(relative);
        if (nestedDirectory !== null && (await gitEntry(nestedDirectory))?.isDirectory()) {
          addChildRepository(relative, nestedDirectory);
        }
      }
    }
  }
  return folders;
}

async function existingTrackedPath(directory: string): Promise<string | null> {
  if (!isLocalAbsolutePath(directory) || containsGitMetadata(directory)) return null;
  const canonical = await resolveDirectory(directory, { followLinks: false });
  return canonical !== null &&
    folderKey(canonical) === folderKey(directory) &&
    canonical !== path.parse(canonical).root
    ? canonical
    : null;
}

export async function trackedWorkspaceExtraRoots(
  workspaceRoot: string,
  folders: ReadonlyArray<ProjectTrackedFolder>,
): Promise<ReadonlyArray<string>> {
  if (folders.length === 0) return [];
  const root = await canonicalLocalPath(workspaceRoot);
  if (
    root === null ||
    !isLocalAbsolutePath(root) ||
    !(await fs.lstat(root).catch(() => null))?.isDirectory()
  )
    return [];
  const candidates = await Promise.all(folders.map((folder) => existingTrackedPath(folder.path)));
  const roots = new Map<string, string>();
  for (const candidate of candidates) {
    if (
      candidate !== null &&
      relativeWithin(root, candidate) === null &&
      relativeWithin(candidate, root) === null
    ) {
      roots.set(folderKey(candidate), candidate);
    }
  }
  return [...roots.values()];
}

async function classifyTrackedFolder(folder: ProjectTrackedFolder): Promise<WorkspaceFolder> {
  const canonical = await existingTrackedPath(folder.path);
  if (canonical === null) return { ...folder, state: "missing" };
  const git = await gitEntry(canonical);
  const gitLink = git?.isFile() ? await readMetadata(canonical, ".git") : undefined;
  const isSubmodule =
    gitLink !== undefined && /^gitdir:.*[\\/]\.git[\\/](?:.*[\\/])?modules[\\/]/i.test(gitLink);
  return {
    ...folder,
    state: git?.isDirectory() || git?.isFile() ? "git" : "plain",
    ...(isSubmodule ? { worktreeEligible: false } : {}),
  };
}

export const listWorkspaceFolders = (
  workspaceRoot: string,
  trackedFolders: ReadonlyArray<ProjectTrackedFolder> = [],
): Effect.Effect<WorkspaceListFoldersResult, WorkspaceFoldersError> =>
  Effect.tryPromise({
    try: async () => {
      const tracked = await Promise.all(trackedFolders.map(classifyTrackedFolder));
      const workspace = await readWorkspace(workspaceRoot).catch((cause: unknown) => {
        if (tracked.length === 0) throw cause;
        return null;
      });
      const found =
        workspace === null
          ? []
          : await findFolders(workspace, {
              listOnly: true,
              trackedPaths: tracked.map(({ path }) => path),
            });
      const discovered = found.map(
        ({ name, path }): WorkspaceFolder => ({
          name,
          path,
          state: "git",
          discovered: true,
        }),
      );
      const git = workspace === null ? null : await gitEntry(workspace.root);
      return {
        folders: [...discovered, ...tracked],
        projectIsRepository: git?.isDirectory() === true || git?.isFile() === true,
        declaresWorktreeLayout:
          workspace !== null && (await readWorktreeLayoutMetadata(workspace.root)) != null,
      };
    },
    catch: () =>
      new WorkspaceFoldersError({
        operation: "list",
        detail: "Could not read the project folder.",
      }),
  });

export const scanWorkspaceFolders = (
  workspaceRoot: string,
  includeOutsideSuggestions: boolean,
): Effect.Effect<WorkspaceScanFoldersResult, WorkspaceFoldersError> =>
  Effect.tryPromise({
    try: async () => {
      const workspace = await readWorkspace(workspaceRoot);
      const git = await gitEntry(workspace.root);
      return {
        workspaceRoot: workspace.displayRoot,
        isGitRepository: git?.isDirectory() === true || git?.isFile() === true,
        codeWorkspaceFile: workspace.codeWorkspaceFile,
        folders: await findFolders(workspace, { includeOutsideSuggestions }),
      };
    },
    catch: () =>
      new WorkspaceFoldersError({
        operation: "scan",
        detail: "Could not scan the selected folder.",
      }),
  });

export async function editTrackedFolders(input: {
  readonly workspaceRoot: string;
  readonly current: ReadonlyArray<ProjectTrackedFolder>;
  readonly replacement?: ReadonlyArray<ProjectTrackedFolder>;
  readonly additions?: ReadonlyArray<ProjectTrackedFolder>;
  readonly removals?: ReadonlyArray<string>;
}): Promise<ReadonlyArray<ProjectTrackedFolder>> {
  const workspace = path.resolve(input.workspaceRoot);
  const canonicalWorkspace = (await canonicalLocalPath(workspace)) ?? workspace;
  const normalize = (value: string) => {
    if (!isLocalAbsolutePath(value))
      throw new Error(`Tracked folder '${value}' must be an absolute local path.`);
    const directory = path.resolve(value);
    if (containsGitMetadata(directory) || directory === path.parse(directory).root) {
      throw new Error(`'${value}' cannot be tracked as a project folder.`);
    }
    return directory;
  };
  const removed = new Set((input.removals ?? []).map((value) => folderKey(normalize(value))));
  const known = new Map(input.current.map((folder) => [folderKey(folder.path), folder.path]));
  const folders = new Map<string, ProjectTrackedFolder>();
  const kept = (input.replacement ?? input.current).filter(
    (folder) => !removed.has(folderKey(normalize(folder.path))),
  );
  for (const folder of [...kept, ...(input.additions ?? [])]) {
    const directory = normalize(folder.path);
    const canonical = known.get(folderKey(directory)) ?? (await canonicalLocalPath(directory));
    if (
      canonical === null ||
      !isLocalAbsolutePath(canonical) ||
      canonical === path.parse(canonical).root ||
      containsGitMetadata(canonical)
    ) {
      throw new Error(`'${folder.path}' is not a folder on this machine.`);
    }
    if (relativeWithin(canonical, canonicalWorkspace) !== null) {
      throw new Error(`'${folder.path}' is the project folder or one of its parents.`);
    }
    const key = folderKey(canonical);
    if (folders.has(key)) continue;
    if (!known.has(key) && !(await fs.stat(canonical).catch(() => null))?.isDirectory()) {
      throw new Error(`'${folder.path}' is not a folder on this machine.`);
    }
    const name = folder.name.trim();
    if (name === "" || name.length > FOLDER_NAME_MAX) {
      throw new Error(`Tracked folder names must contain 1 to ${FOLDER_NAME_MAX} characters.`);
    }
    folders.set(key, { path: canonical, name });
    if (folders.size > PROJECT_TRACKED_FOLDERS_MAX) {
      throw new Error(`A project can track at most ${PROJECT_TRACKED_FOLDERS_MAX} folders.`);
    }
  }
  return [...folders.values()];
}
