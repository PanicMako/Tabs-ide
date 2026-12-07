import {
  BROWSER_RECORDING_CLIPBOARD_MINUTES,
  type DesktopBrowserCaptureFile,
  type DesktopBrowserCaptureExportInput,
  type DesktopBrowserCaptureExportResult,
} from "@tabs/contracts";
import { constants } from "node:fs";
import * as FS from "node:fs/promises";
import * as Path from "node:path";
import { browserCaptureKind } from "./browserCaptureFiles";

const clipboardLifetimeMs = BROWSER_RECORDING_CLIPBOARD_MINUTES * 60_000;

function saveFilename(source: string, requestedName: string | undefined): string {
  const extension = Path.extname(source);
  const requested = requestedName?.trim();
  if (!requested) return Path.basename(source);
  const name = requested.toLowerCase().endsWith(extension)
    ? requested.slice(0, -extension.length).trim()
    : requested;
  if (
    !name ||
    name.endsWith(".") ||
    /[<>:"/\\|?*]/.test(name) ||
    [...name].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    Buffer.byteLength(name) > 200 ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)
  ) {
    throw new Error(
      "Enter a file name without slashes, reserved characters, or a trailing period.",
    );
  }
  return `${name}${extension}`;
}

export class BrowserCaptureExports {
  private readonly busy = new Set<string>();

  constructor(
    private readonly artifactDirectory: () => string,
    private readonly copyFileToClipboard: (path: string) => Promise<void>,
    private readonly copyImageToClipboard: (path: string) => Promise<void>,
    private readonly recordExport: (
      path: string,
      kind: DesktopBrowserCaptureFile["kind"],
    ) => Promise<void>,
  ) {}

  private clipboardDirectory(): string {
    return Path.join(this.artifactDirectory(), "recording-clipboard");
  }

  isExporting(path: string): boolean {
    return this.busy.has(path);
  }

  async export(
    input: DesktopBrowserCaptureExportInput,
  ): Promise<DesktopBrowserCaptureExportResult> {
    const source = Path.resolve(input.path);
    const filename = Path.basename(source);
    const kind = browserCaptureKind(filename);
    if (Path.dirname(source) !== Path.resolve(this.artifactDirectory()) || kind === null) {
      throw new Error("Choose a browser capture created by Tabs.");
    }
    if (this.busy.has(source)) throw new Error("This capture is already being exported.");
    this.busy.add(source);
    try {
      if (!(await FS.lstat(source)).isFile()) throw new Error("The capture is unavailable.");
      let destination: string | null = null;
      if (input.action === "save") {
        const saved = await this.saveToFolder(source, input.folder, input.name);
        destination = saved.path;
        if (destination === source) return { path: source, originalRetained: false };
        try {
          if (saved.trackExport) await this.recordExport(destination, kind);
        } catch {
          return { path: destination, originalRetained: true, trackingFailed: true };
        }
      } else if (kind === "screenshot") {
        await this.copyImageToClipboard(source);
      } else {
        destination = await this.copyRecording(source);
      }
      const originalRetained = await FS.unlink(source).then(
        () => false,
        () => true,
      );
      return { path: destination, originalRetained };
    } finally {
      this.busy.delete(source);
    }
  }

  private async saveToFolder(source: string, folder: string, name: string | undefined) {
    if (!Path.isAbsolute(folder)) throw new Error("Choose an existing save folder.");
    const [artifactFolder, saveFolder] = await Promise.all([
      FS.realpath(this.artifactDirectory()),
      FS.realpath(folder),
    ]);
    const clipboardFolder = await FS.realpath(this.clipboardDirectory()).catch(() =>
      Path.join(artifactFolder, "recording-clipboard"),
    );
    if (saveFolder === clipboardFolder || saveFolder.startsWith(`${clipboardFolder}${Path.sep}`)) {
      throw new Error("Choose a folder outside Tabs’ temporary clipboard folder.");
    }
    const filename = saveFilename(source, name);
    if (saveFolder === artifactFolder && filename === Path.basename(source)) {
      return { path: source, trackExport: false };
    }
    const destination = Path.join(saveFolder, filename);
    try {
      await FS.copyFile(source, destination, constants.COPYFILE_EXCL);
    } catch (cause) {
      if (name?.trim() && (cause as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(
          "A file with that name already exists in this folder. Choose another name.",
        );
      }
      throw cause;
    }
    return {
      path: destination,
      trackExport: saveFolder !== artifactFolder || browserCaptureKind(filename) === null,
    };
  }

  private async copyRecording(source: string): Promise<string> {
    const folder = this.clipboardDirectory();
    await FS.mkdir(folder, { recursive: true });
    if (!(await FS.lstat(folder)).isDirectory())
      throw new Error("The clipboard folder is unavailable.");
    const destination = Path.join(folder, Path.basename(source));
    await FS.copyFile(source, destination, constants.COPYFILE_EXCL);
    try {
      const copiedAt = new Date();
      await FS.utimes(destination, copiedAt, copiedAt);
      await this.copyFileToClipboard(destination);
    } catch (error) {
      await FS.rm(destination, { force: true }).catch(() => undefined);
      throw error;
    }
    setTimeout(
      () => void FS.rm(destination, { force: true }).catch(() => undefined),
      clipboardLifetimeMs,
    ).unref();
    return destination;
  }

  async purgeExpiredClipboardCopies(): Promise<void> {
    const folder = this.clipboardDirectory();
    if (!(await FS.lstat(folder).catch(() => null))?.isDirectory()) return;
    const entries = await FS.readdir(folder, { withFileTypes: true });
    const cutoff = Date.now() - clipboardLifetimeMs;
    await Promise.all(
      entries
        .filter((entry) => entry.isFile() && browserCaptureKind(entry.name) === "recording")
        .map(async (entry) => {
          const path = Path.join(folder, entry.name);
          const file = await FS.lstat(path).catch(() => null);
          if (file?.isFile() && file.mtimeMs <= cutoff) await FS.rm(path, { force: true });
        }),
    );
  }
}
