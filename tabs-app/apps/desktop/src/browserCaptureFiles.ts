import type { DesktopBrowserCaptureFile, StorageCleanResult } from "@tabs/contracts";
import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import * as FS from "node:fs/promises";
import * as Path from "node:path";

export function browserCaptureKind(name: string): DesktopBrowserCaptureFile["kind"] | null {
  if (/^browser-screenshot-[a-z0-9]+-[a-f0-9]{8}\.png$/.test(name)) return "screenshot";
  if (/^browser-recording-[a-z0-9]+-[a-f0-9]{8}\.(?:webm|mp4)$/.test(name)) return "recording";
  return null;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

async function statIfPresent(path: string) {
  try {
    return await FS.lstat(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

const exportIdPattern = /^export-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function fileIdentity(stat: Stats): string {
  return JSON.stringify([stat.dev, stat.ino, stat.birthtimeMs, stat.mtimeMs, stat.size]);
}

function captureFile(name: string, kind: DesktopBrowserCaptureFile["kind"], stat: Stats) {
  return {
    name,
    kind,
    sizeBytes: stat.size,
    createdAt: (stat.birthtimeMs > 0 ? stat.birthtime : stat.mtime).toISOString(),
  };
}

export class BrowserCaptureFiles {
  private readonly writing = new Set<string>();

  constructor(
    private readonly directory: () => string,
    private readonly exporting: (path: string) => boolean,
  ) {}

  private busy(path: string): boolean {
    return this.writing.has(path) || this.exporting(path);
  }

  private exportDirectory(): string {
    return Path.join(this.directory(), ".saved-exports");
  }

  async recordExport(
    destination: string,
    kind = browserCaptureKind(Path.basename(destination)),
  ): Promise<void> {
    const path = Path.join(
      await FS.realpath(Path.dirname(destination)),
      Path.basename(destination),
    );
    const stat = await FS.lstat(path);
    if (!stat.isFile() || !kind) {
      throw new Error("The saved capture is unavailable.");
    }
    const directory = this.exportDirectory();
    await FS.mkdir(directory, { recursive: true });
    if (!(await FS.lstat(directory)).isDirectory()) {
      throw new Error("The capture inventory is unavailable.");
    }
    const recordPath = Path.join(directory, `export-${randomUUID()}.json`);
    const stagingPath = `${recordPath}.tmp`;
    try {
      await FS.writeFile(
        stagingPath,
        JSON.stringify({ path, kind, identity: fileIdentity(stat) }),
        {
          flag: "wx",
          mode: 0o600,
        },
      );
      await FS.rename(stagingPath, recordPath);
    } finally {
      await FS.rm(stagingPath, { force: true }).catch(() => undefined);
    }
  }

  private async resolveExport(exportId: string): Promise<{
    path: string;
    stat: Stats;
    name: string;
    kind: DesktopBrowserCaptureFile["kind"];
    recordPath: string;
  } | null> {
    const directory = this.exportDirectory();
    if (!(await statIfPresent(directory))?.isDirectory()) return null;
    const recordPath = Path.join(directory, `${exportId}.json`);
    if (!(await statIfPresent(recordPath))?.isFile()) return null;
    const record: { path?: unknown; kind?: unknown; identity?: unknown } | null = JSON.parse(
      await FS.readFile(recordPath, "utf8"),
    );
    if (typeof record?.path !== "string" || !Path.isAbsolute(record.path)) return null;
    const path = record.path;
    const name = Path.basename(path);
    const kind = record.kind ?? browserCaptureKind(name);
    const extension = Path.extname(name);
    if (
      !(
        (kind === "screenshot" && extension === ".png") ||
        (kind === "recording" && (extension === ".webm" || extension === ".mp4"))
      )
    )
      return null;
    const stat = await statIfPresent(path);
    if (!stat?.isFile() || fileIdentity(stat) !== record.identity) return null;
    if ((await FS.realpath(path)) !== path) return null;
    return { path, stat, name, kind, recordPath };
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    this.writing.add(Path.resolve(path));
    try {
      await FS.mkdir(this.directory(), { recursive: true });
      await FS.writeFile(path, data, { flag: "wx" });
    } finally {
      this.writing.delete(Path.resolve(path));
    }
  }

  private async root(): Promise<string | null> {
    const root = Path.resolve(this.directory());
    const info = await statIfPresent(root);
    if (info === null) return null;
    if (!info.isDirectory()) throw new Error("Tabs’ browser capture folder is unavailable.");
    return root;
  }

  async list(): Promise<readonly DesktopBrowserCaptureFile[]> {
    const root = await this.root();
    if (root === null) return [];
    const entries = await FS.readdir(root, { withFileTypes: true });
    const candidates = entries.filter((entry) => entry.isFile() && browserCaptureKind(entry.name));
    const files: DesktopBrowserCaptureFile[] = [];
    // Bound concurrent filesystem reads for old profiles with many captures.
    for (let offset = 0; offset < candidates.length; offset += 32) {
      const batch = await Promise.all(
        candidates.slice(offset, offset + 32).map(async ({ name }) => {
          const path = Path.join(root, name);
          const stat = await statIfPresent(path);
          const kind = browserCaptureKind(name);
          if (!stat?.isFile() || !kind || this.busy(path)) return null;
          return captureFile(name, kind, stat);
        }),
      );
      for (const entry of batch) if (entry) files.push(entry);
    }
    const exports = this.exportDirectory();
    if ((await statIfPresent(exports))?.isDirectory()) {
      const entries = await FS.readdir(exports);
      const exportIds = entries
        .filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -5))
        .filter((id) => exportIdPattern.test(id));
      const managedFolder = await FS.realpath(root);
      for (let offset = 0; offset < exportIds.length; offset += 32) {
        const batch = await Promise.all(
          exportIds.slice(offset, offset + 32).map(async (exportId) => {
            const saved = await this.resolveExport(exportId).catch(() => null);
            if (!saved) return null;
            const folder = Path.dirname(saved.path);
            return {
              ...captureFile(saved.name, saved.kind, saved.stat),
              exportId,
              ...(folder !== managedFolder ? { folder } : {}),
            };
          }),
        );
        for (const entry of batch) if (entry) files.push(entry);
      }
    }
    return files.sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name),
    );
  }

  async pathToOpen(name: string): Promise<string> {
    if (exportIdPattern.test(name)) {
      const saved = await this.resolveExport(name).catch(() => null);
      if (saved) return saved.path;
    }
    const root = await this.root();
    if (root && browserCaptureKind(name)) {
      const path = Path.join(root, name);
      const stat = await statIfPresent(path);
      if (stat?.isFile() && !this.busy(path)) return path;
    }
    throw new Error("This browser capture is unavailable. Refresh the list and try again.");
  }

  async delete(names: readonly string[]): Promise<StorageCleanResult> {
    const root = await this.root();
    let deletedCount = 0;
    let deletedBytes = 0;
    const errors: string[] = [];
    if (root === null) return { deletedCount, deletedBytes, errors };

    for (const name of new Set(names)) {
      if (exportIdPattern.test(name)) {
        const saved = await this.resolveExport(name).catch(() => null);
        if (!saved) {
          errors.push("A saved capture has moved, changed, or is unavailable.");
          continue;
        }
        try {
          await FS.unlink(saved.path);
          deletedCount++;
          deletedBytes += saved.stat.size;
          await FS.rm(saved.recordPath, { force: true }).catch(() => undefined);
        } catch (error) {
          if (!isMissing(error)) errors.push(`Could not delete ${saved.name}.`);
        }
        continue;
      }
      if (!browserCaptureKind(name)) {
        errors.push("An unrecognized capture was skipped.");
        continue;
      }
      const path = Path.join(root, name);
      try {
        const stat = await statIfPresent(path);
        if (!stat) continue;
        if (!stat.isFile() || this.busy(path)) {
          errors.push(`${name} is unavailable or in use.`);
          continue;
        }
        await FS.unlink(path);
        deletedCount++;
        deletedBytes += stat.size;
      } catch (error) {
        if (!isMissing(error)) errors.push(`Could not delete ${name}.`);
      }
    }
    return { deletedCount, deletedBytes, errors };
  }
}
