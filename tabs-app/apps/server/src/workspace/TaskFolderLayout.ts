import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { TaskFolder } from "@tabs/contracts";

const STORAGE_FOLDER = ".tabs-task-folders";
const MAX_SHARED_ENTRIES = 50_000;

export const pathKey = (value: string) => {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

export function relativeWithin(root: string, directory: string): string | null {
  const relative = path.relative(root, directory);
  return path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)
    ? null
    : relative;
}

export function sharedAncestor(
  project: string,
  repositories: ReadonlyArray<string>,
): string | null {
  let anchor = project;
  for (const repository of repositories) {
    while (relativeWithin(anchor, repository) === null) {
      const parent = path.dirname(anchor);
      if (parent === anchor) return null;
      anchor = parent;
    }
  }
  return anchor;
}

function readEntry(file: string) {
  return fs.lstat(file).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
}

export async function allocateTaskRoot(worktreesDirectory: string): Promise<string> {
  await fs.mkdir(worktreesDirectory, { recursive: true });
  const managed = await fs.realpath(worktreesDirectory);
  if (path.dirname(managed) === managed)
    throw new Error("The worktree storage cannot be a drive root.");
  const storage = path.join(managed, STORAGE_FOLDER);
  await ensureDirectory(storage, true);
  return path.join(storage, randomUUID());
}

async function ensureDirectory(directory: string, create: boolean): Promise<boolean> {
  const entry = await readEntry(directory);
  if (entry === null && !create) return false;
  if (entry === null) {
    await fs.mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
  }
  if (!(entry ?? (await readEntry(directory)))?.isDirectory()) {
    throw new Error(`Task folder path is occupied by a file or link: ${directory}.`);
  }
  return true;
}

/** Every existing component is a real directory before a Git command may use it. */
export async function prepareTaskDirectory(
  root: string,
  directory: string,
  create: boolean,
): Promise<boolean> {
  const storage = path.dirname(root);
  const relative = relativeWithin(root, directory);
  if (
    relative === null ||
    path.basename(storage) !== STORAGE_FOLDER ||
    !/^[a-f0-9-]{36}$/.test(path.basename(root))
  ) {
    throw new Error("Invalid managed task path.");
  }
  const storageEntry = await readEntry(storage);
  if (storageEntry === null && !create) return false;
  if (!storageEntry?.isDirectory() || pathKey(await fs.realpath(storage)) !== pathKey(storage)) {
    throw new Error("The task folder storage location has changed.");
  }
  if (!(await ensureDirectory(root, create))) return false;
  let current = root;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if (!(await ensureDirectory(current, create))) return false;
  }
  return true;
}

export async function requireVacantTaskDirectory(root: string, target: string): Promise<void> {
  if ((await prepareTaskDirectory(root, target, false)) && (await fs.readdir(target)).length > 0) {
    throw new Error(`The task folder path already holds files: ${target}.`);
  }
}

const omitFromMirror = (name: string) =>
  [".git", STORAGE_FOLDER, "node_modules"].includes(name.toLowerCase());

/**
 * A plain project shares ordinary files into its task folder. Mirroring each real directory
 * keeps unselected repositories and source symlinks out, even below a shared parent.
 */
export async function mirrorPlainProject(folder: TaskFolder): Promise<void> {
  const checkoutPaths = new Set(folder.repositories.map((repo) => pathKey(repo.repositoryPath)));
  const worktreePaths = new Set(folder.repositories.map((repo) => pathKey(repo.worktreePath)));
  let visited = 0;

  if (pathKey(await fs.realpath(folder.projectRoot)) !== pathKey(folder.projectRoot)) {
    throw new Error("The registered project folder has moved.");
  }

  const mirror = async (source: string, target: string): Promise<void> => {
    if (checkoutPaths.has(pathKey(source)) || worktreePaths.has(pathKey(target))) return;
    const entries = await fs.readdir(source, { withFileTypes: true });
    if (entries.some((entry) => entry.name.toLowerCase() === ".git")) {
      if (source === folder.projectRoot) {
        throw new Error("The registered project folder is now a Git repository.");
      }
      return;
    }
    await prepareTaskDirectory(folder.root, target, true);
    for (const entry of entries) {
      if (++visited > MAX_SHARED_ENTRIES) {
        throw new Error("The shared project layout exceeds 50,000 entries.");
      }
      if (omitFromMirror(entry.name) || entry.isSymbolicLink()) continue;
      const original = path.join(source, entry.name);
      const destination = path.join(target, entry.name);
      const stat = await readEntry(original);
      if (stat?.isDirectory()) {
        await mirror(original, destination);
      } else if (stat?.isFile() && stat.nlink === 1) {
        const existing = await readEntry(destination);
        if (existing === null) await fs.symlink(original, destination, "file");
      }
    }
  };
  await mirror(folder.projectRoot, folder.projectPath);
}

/** Check the paths outside registered worktrees before a retention sweep removes anything. */
export async function verifyTaskDirectoryContents(
  folder: TaskFolder,
  checkouts: readonly string[],
): Promise<void> {
  if (!(await prepareTaskDirectory(folder.root, folder.root, false))) return;
  const checkoutPaths = new Set(checkouts.map(pathKey));
  const pending = [folder.root];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    if (checkoutPaths.has(pathKey(directory))) continue;
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(child);
        continue;
      }
      const original = folder.projectIsWorktree ? null : relativeWithin(folder.projectPath, child);
      if (
        !entry.isSymbolicLink() ||
        original === null ||
        (await fs.readlink(child)) !== path.join(folder.projectRoot, original)
      ) {
        throw new Error("The task folder contains files that need to be kept or moved.");
      }
    }
  }
}

/** Clean generated links and empty directories without deleting anything written into the task. */
export async function removeTaskDirectory(folder: TaskFolder): Promise<void> {
  if (!(await prepareTaskDirectory(folder.root, folder.root, false))) return;
  const remove = async (directory: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const child = path.join(directory, entry.name);
      const original = folder.projectIsWorktree ? null : relativeWithin(folder.projectPath, child);
      if (entry.isDirectory()) {
        await remove(child);
      } else if (
        entry.isSymbolicLink() &&
        original !== null &&
        (await fs.readlink(child)) === path.join(folder.projectRoot, original)
      ) {
        await fs.unlink(child);
      }
    }
    await fs.rmdir(directory).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
    });
  };
  await remove(folder.root);
  if (await readEntry(folder.root)) {
    throw new Error("The task folder contains files that need to be kept or moved.");
  }
}
