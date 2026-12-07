import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserCaptureFiles } from "./browserCaptureFiles";

const screenshot = "browser-screenshot-capture-a11ce001.png";
const recording = "browser-recording-capture-a11ce002.webm";

describe("BrowserCaptureFiles", () => {
  let parent: string;
  let directory: string;
  const exporting = vi.fn<(path: string) => boolean>();

  beforeEach(async () => {
    parent = await FS.mkdtemp(Path.join(OS.tmpdir(), "tabs-browser-captures-"));
    directory = Path.join(parent, "browser-artifacts");
    exporting.mockReset();
  });

  afterEach(async () => {
    await FS.rm(parent, { recursive: true, force: true });
  });

  it("lists browser captures with their kinds and sizes, excluding other files and temporary copies", async () => {
    const captures = new BrowserCaptureFiles(() => directory, exporting);
    expect(await captures.list()).toEqual([]);
    await captures.write(Path.join(directory, screenshot), Buffer.from("image"));
    await captures.write(Path.join(directory, recording), Buffer.from("recording"));
    await FS.writeFile(Path.join(directory, "notes.txt"), "notes");
    const temporary = Path.join(directory, "recording-clipboard");
    await FS.mkdir(temporary);
    await FS.writeFile(Path.join(temporary, recording), "temporary");

    expect(await captures.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: screenshot, kind: "screenshot", sizeBytes: 5 }),
        expect.objectContaining({ name: recording, kind: "recording", sizeBytes: 9 }),
      ]),
    );
    expect(await captures.list()).toHaveLength(2);
    await expect(captures.pathToOpen(screenshot)).resolves.toBe(Path.join(directory, screenshot));
    await expect(captures.pathToOpen("notes.txt")).rejects.toThrow("unavailable");
  });

  it("deletes only selected names, counts reclaimed bytes once, and protects an exporting recording", async () => {
    const captures = new BrowserCaptureFiles(() => directory, exporting);
    const recordedPath = Path.join(directory, recording);
    await captures.write(Path.join(directory, screenshot), Buffer.from("image"));
    await captures.write(recordedPath, Buffer.from("recording"));
    await FS.writeFile(Path.join(parent, recording), "outside");
    exporting.mockImplementation((path) => path === recordedPath);

    const result = await captures.delete([screenshot, screenshot, recording, `../${recording}`]);
    expect(result).toEqual({
      deletedBytes: 5,
      deletedCount: 1,
      errors: [`${recording} is unavailable or in use.`, "An unrecognized capture was skipped."],
    });
    await expect(FS.readFile(recordedPath, "utf8")).resolves.toBe("recording");
    await expect(FS.readFile(Path.join(parent, recording), "utf8")).resolves.toBe("outside");
    await expect(captures.delete([screenshot])).resolves.toEqual({
      deletedCount: 0,
      deletedBytes: 0,
      errors: [],
    });
  });

  it.skipIf(process.platform === "win32")(
    "ignores symbolic links named like captures",
    async () => {
      const captures = new BrowserCaptureFiles(() => directory, exporting);
      const externalFile = Path.join(parent, screenshot);
      await FS.writeFile(externalFile, "outside");
      await FS.mkdir(directory);
      await FS.symlink(externalFile, Path.join(directory, screenshot));
      expect(await captures.list()).toEqual([]);
      await expect(captures.pathToOpen(screenshot)).rejects.toThrow("unavailable");
      expect((await captures.delete([screenshot])).deletedCount).toBe(0);
      await expect(FS.readFile(externalFile, "utf8")).resolves.toBe("outside");
    },
  );

  it("deletes only tracked exports whose files still match the saved capture", async () => {
    const captures = new BrowserCaptureFiles(() => directory, exporting);
    const downloads = Path.join(parent, "Downloads");
    const desktop = Path.join(parent, "Desktop");
    await Promise.all([FS.mkdir(downloads), FS.mkdir(desktop)]);
    const download = Path.join(downloads, screenshot);
    const desktopCopy = Path.join(desktop, screenshot);
    const untracked = Path.join(downloads, recording);
    await Promise.all([
      FS.writeFile(download, "first capture"),
      FS.writeFile(desktopCopy, "second capture"),
      FS.writeFile(untracked, "untracked recording"),
    ]);
    await Promise.all([captures.recordExport(download), captures.recordExport(desktopCopy)]);
    const saved = await captures.list();
    expect(saved).toHaveLength(2);
    const downloadId = saved.find((file) => Path.basename(file.folder!) === "Downloads")!.exportId!;
    const desktopId = saved.find((file) => Path.basename(file.folder!) === "Desktop")!.exportId!;
    expect(downloadId).not.toBe(desktopId);

    await FS.unlink(download);
    await FS.writeFile(download, "unrelated replacement");
    await expect(captures.pathToOpen(downloadId)).rejects.toThrow("unavailable");
    const result = await captures.delete([untracked, downloadId, desktopId]);
    expect(result).toEqual({
      deletedCount: 1,
      deletedBytes: Buffer.byteLength("second capture"),
      errors: [
        "An unrecognized capture was skipped.",
        "A saved capture has moved, changed, or is unavailable.",
      ],
    });
    await expect(FS.readFile(download, "utf8")).resolves.toBe("unrelated replacement");
    await expect(FS.readFile(untracked, "utf8")).resolves.toBe("untracked recording");
    await expect(FS.lstat(desktopCopy)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(captures.list()).resolves.toEqual([]);
  });
});
