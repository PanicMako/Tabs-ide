import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BROWSER_RECORDING_CLIPBOARD_MINUTES,
  type DesktopBrowserCaptureFile,
} from "@tabs/contracts";

import { BrowserCaptureExports } from "./browserCaptureExports";
import { BrowserCaptureFiles } from "./browserCaptureFiles";

describe("BrowserCaptureExports", () => {
  const filename = "browser-recording-capture-a11ce001.webm";
  let root: string;
  let source: string;
  let staging: string;
  let saveFolder: string;

  const makeExporter = (
    copyFile = vi.fn<(path: string) => Promise<void>>(),
    copyImage = vi.fn<(path: string) => Promise<void>>(),
    recordExport = async (path: string, kind: DesktopBrowserCaptureFile["kind"]) => {
      await new BrowserCaptureFiles(
        () => Path.dirname(source),
        () => false,
      ).recordExport(path, kind);
    },
  ) => new BrowserCaptureExports(() => Path.dirname(source), copyFile, copyImage, recordExport);

  beforeEach(async () => {
    root = await FS.realpath(await FS.mkdtemp(Path.join(OS.tmpdir(), "tabs-recording-export-")));
    const artifacts = Path.join(root, "artifacts");
    staging = Path.join(artifacts, "recording-clipboard");
    saveFolder = Path.join(root, "saved");
    source = Path.join(artifacts, filename);
    await Promise.all([FS.mkdir(artifacts), FS.mkdir(saveFolder)]);
    await FS.writeFile(source, "video bytes");
  });

  afterEach(async () => {
    await FS.rm(root, { recursive: true, force: true });
  });

  it("copies a readable temporary file and removes the managed source after clipboard success", async () => {
    const copy = vi.fn(async (path: string) => {
      expect(await FS.readFile(path, "utf8")).toBe("video bytes");
      expect(await FS.readFile(source, "utf8")).toBe("video bytes");
    });
    const exports = makeExporter(copy);
    const result = await exports.export({ path: source, action: "copy" });
    const destination = Path.join(staging, filename);
    expect(result).toEqual({ path: destination, originalRetained: false });
    expect(copy).toHaveBeenCalledWith(destination);
    await expect(FS.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
    await exports.purgeExpiredClipboardCopies();
    expect(await FS.readFile(destination, "utf8")).toBe("video bytes");
    const old = new Date(Date.now() - (BROWSER_RECORDING_CLIPBOARD_MINUTES + 1) * 60_000);
    await FS.utimes(destination, old, old);
    await exports.purgeExpiredClipboardCopies();
    await expect(FS.stat(destination)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("copies image bytes and removes the original only after the clipboard write succeeds", async () => {
    const imagePath = Path.join(Path.dirname(source), "browser-screenshot-capture-a11ce002.png");
    await FS.writeFile(imagePath, "image bytes");
    const copyImage = vi.fn(async (path: string) => {
      expect(await FS.readFile(path, "utf8")).toBe("image bytes");
    });
    copyImage.mockRejectedValueOnce(new Error("Clipboard busy"));
    const copyFile = vi.fn();
    const exports = makeExporter(copyFile, copyImage);
    await expect(exports.export({ path: imagePath, action: "copy" })).rejects.toThrow(
      "Clipboard busy",
    );
    expect(await FS.readFile(imagePath, "utf8")).toBe("image bytes");
    await expect(exports.export({ path: imagePath, action: "copy" })).resolves.toEqual({
      path: null,
      originalRetained: false,
    });
    expect(copyImage).toHaveBeenLastCalledWith(imagePath);
    expect(copyFile).not.toHaveBeenCalled();
    await expect(FS.stat(imagePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the same file when saving to the default Browser captures folder", async () => {
    const exports = makeExporter();
    await expect(
      exports.export({ path: source, action: "save", folder: Path.dirname(source) }),
    ).resolves.toEqual({
      path: source,
      originalRetained: false,
    });
    expect(await FS.readFile(source, "utf8")).toBe("video bytes");
  });

  it("keeps the source when clipboard export fails", async () => {
    const exports = makeExporter(
      vi.fn().mockRejectedValue(new Error("Clipboard unavailable")),
      vi.fn(),
    );
    await expect(exports.export({ path: source, action: "copy" })).rejects.toThrow(
      "Clipboard unavailable",
    );
    expect(await FS.readFile(source, "utf8")).toBe("video bytes");
    expect(await FS.readdir(staging)).toEqual([]);
  });

  it("saves a named capture with its original format and lists it in the default folder", async () => {
    const exports = makeExporter();
    const folder = Path.dirname(source);
    const destination = Path.join(folder, "Checkout walkthrough.webm");
    const input = { path: source, action: "save", folder } as const;
    await expect(exports.export({ ...input, name: "../outside" })).rejects.toThrow("file name");
    await FS.writeFile(destination, "existing file");
    await expect(exports.export({ ...input, name: "Checkout walkthrough" })).rejects.toThrow(
      "already exists",
    );
    await expect(FS.readFile(destination, "utf8")).resolves.toBe("existing file");
    await FS.unlink(destination);
    await expect(exports.export({ ...input, name: "Checkout walkthrough.webm" })).resolves.toEqual({
      path: destination,
      originalRetained: false,
    });
    const captures = new BrowserCaptureFiles(
      () => folder,
      () => false,
    );
    const [saved] = await captures.list();
    expect(saved).toMatchObject({ name: "Checkout walkthrough.webm", kind: "recording" });
    expect(saved?.folder).toBeUndefined();
    await expect(captures.pathToOpen(saved!.exportId!)).resolves.toBe(destination);
    await expect(captures.delete([saved!.exportId!])).resolves.toMatchObject({ deletedCount: 1 });
    await expect(FS.lstat(source)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("saves to the requested folder and preserves both files if a destination already exists", async () => {
    const exports = makeExporter();
    const destination = Path.join(saveFolder, filename);
    await FS.writeFile(destination, "previous recording");
    const input = { path: source, action: "save", folder: saveFolder } as const;
    await expect(exports.export(input)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await FS.readFile(destination, "utf8")).toBe("previous recording");
    expect(await FS.readFile(source, "utf8")).toBe("video bytes");
    await FS.unlink(destination);
    expect(await exports.export(input)).toEqual({ path: destination, originalRetained: false });
    expect(await FS.readFile(destination, "utf8")).toBe("video bytes");
    await expect(FS.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
    const captures = new BrowserCaptureFiles(
      () => Path.dirname(source),
      () => false,
    );
    const [saved] = await captures.list();
    expect(saved).toMatchObject({ name: filename, folder: saveFolder });
    await expect(captures.pathToOpen(saved!.exportId!)).resolves.toBe(destination);
    await expect(captures.delete([saved!.exportId!])).resolves.toMatchObject({ deletedCount: 1 });
    await expect(FS.stat(destination)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(captures.list()).resolves.toEqual([]);
  });

  it("retains the managed copy when the saved capture cannot be tracked", async () => {
    const exports = makeExporter(vi.fn(), vi.fn(), async () => {
      throw new Error("Could not write inventory");
    });
    const destination = Path.join(saveFolder, filename);
    await expect(
      exports.export({ path: source, action: "save", folder: saveFolder }),
    ).resolves.toEqual({
      path: destination,
      originalRetained: true,
      trackingFailed: true,
    });
    await expect(FS.readFile(destination, "utf8")).resolves.toBe("video bytes");
    await expect(FS.readFile(source, "utf8")).resolves.toBe("video bytes");
  });

  it("rejects files outside the browser artifact folder", async () => {
    const copy = vi.fn();
    const exports = makeExporter(copy);
    const external = Path.join(saveFolder, filename);
    await FS.writeFile(external, "unmanaged");
    await expect(exports.export({ path: external, action: "copy" })).rejects.toThrow(
      "created by Tabs",
    );
    expect(copy).not.toHaveBeenCalled();
    expect(await FS.readFile(external, "utf8")).toBe("unmanaged");
  });

  it.skipIf(process.platform === "win32")("does not follow a recording symlink", async () => {
    const copy = vi.fn();
    const exports = makeExporter(copy);
    const external = Path.join(saveFolder, filename);
    await FS.writeFile(external, "unmanaged");
    await FS.unlink(source);
    await FS.symlink(external, source);
    await expect(exports.export({ path: source, action: "copy" })).rejects.toThrow("unavailable");
    expect(copy).not.toHaveBeenCalled();
    expect(await FS.readFile(external, "utf8")).toBe("unmanaged");
  });
});
