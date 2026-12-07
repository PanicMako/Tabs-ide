import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ShortcutDetails } from "electron";
import {
  diskIconPath,
  isOwnedShortcut,
  refreshWindowsShellIcons,
  updateWindowsIconShortcuts,
  windowsIconDetails,
  windowsRelaunchCommand,
} from "./windowsAppIcon";
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) FS.rmSync(folder, { recursive: true, force: true });
});
it("resolves Windows icon resources to physical unpacked files", () => {
  const path = String.raw`C:\Program Files\Tabs\resources\app.asar\apps\desktop\prod-resources\brand\icon-mono.ico`;
  const physical = path.replace("app.asar", "app.asar.unpacked");
  expect(diskIconPath(path, (candidate) => candidate === physical)).toBe(physical);
  expect(diskIconPath(path, () => false)).toBeNull();
  expect(diskIconPath("/dev/resources/icon.ico", () => true)).toBe("/dev/resources/icon.ico");
  expect(
    diskIconPath(
      "/app/app.asar/brand/icon.ico",
      (value) => value === "/app/app.asar.unpacked/brand/icon.ico",
    ),
  ).toBe("/app/app.asar.unpacked/brand/icon.ico");
});
it("sets the app identity and taskbar icon, adding relaunch details only when given", () => {
  expect(windowsIconDetails("com.tabs.app", "C:\\Tabs\\brand\\icon.ico")).toEqual({
    appId: "com.tabs.app",
    appIconPath: "C:\\Tabs\\brand\\icon.ico",
    appIconIndex: 0,
  });
  expect(
    windowsIconDetails("com.tabs.app", "C:\\Tabs\\brand\\icon.ico", {
      command: windowsRelaunchCommand("C:\\Tabs\\Tabs.exe"),
      displayName: "Tabs",
    }),
  ).toEqual({
    appId: "com.tabs.app",
    appIconPath: "C:\\Tabs\\brand\\icon.ico",
    appIconIndex: 0,
    relaunchCommand: '"C:\\Tabs\\Tabs.exe"',
    relaunchDisplayName: "Tabs",
  });
  expect(windowsRelaunchCommand("C:\\Tabs\\Tabs.exe")).toBe('"C:\\Tabs\\Tabs.exe"');
  expect(
    isOwnedShortcut(
      { target: "C:\\Tabs\\Tabs.exe", appUserModelId: "com.tabs.app" },
      "c:\\tabs\\tabs.exe",
      "com.tabs.app",
    ),
  ).toBe(true);
  expect(
    isOwnedShortcut(
      { target: "C:\\Other\\Tabs.exe", appUserModelId: "com.tabs.app" },
      "C:\\Tabs\\Tabs.exe",
      "com.tabs.app",
    ),
  ).toBe(false);
  expect(
    isOwnedShortcut(
      { target: "C:\\Tabs\\Tabs.exe", appUserModelId: "com.tabs.app.dev" },
      "C:\\Tabs\\Tabs.exe",
      "com.tabs.app",
    ),
  ).toBe(false);
});
it("updates only this installation's shortcuts and preserves their launch configuration", () => {
  const folder = FS.mkdtempSync(Path.join(OS.tmpdir(), "tabs-icons-"));
  folders.push(folder);
  for (const name of ["Tabs.lnk", "Other.lnk", "Stale.lnk", "note.txt"])
    FS.writeFileSync(Path.join(folder, name), "fixture");
  const details = {
    target: "C:\\Tabs\\Tabs.exe",
    appUserModelId: "com.tabs.app",
    args: "--profile work",
    cwd: "C:\\Work",
    icon: "old.ico",
    iconIndex: 0,
  } as ShortcutDetails;
  const write = vi.fn(() => true);
  const options = {
    roots: [folder, folder],
    executable: details.target,
    appId: details.appUserModelId!,
    icon: "new.ico",
    read: (path: string) => {
      if (path.endsWith("Stale.lnk")) throw new Error("stale");
      return path.endsWith("Other.lnk") ? { ...details, target: "C:\\Other\\Tabs.exe" } : details;
    },
    write,
    report: vi.fn(),
  };
  expect(updateWindowsIconShortcuts(options)).toBe(1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith(Path.join(folder, "Tabs.lnk"), "update", {
    ...details,
    icon: "new.ico",
    iconIndex: 0,
  });
  const failingWrite = vi.fn(() => false);
  const report = vi.fn();
  expect(updateWindowsIconShortcuts({ ...options, write: failingWrite, report })).toBe(0);
  expect(report).toHaveBeenCalledTimes(1);
});
it("refreshes the Windows shell icon cache with ie4uinit, best effort", () => {
  const run = vi.fn();
  refreshWindowsShellIcons(run, "D:\\Win");
  expect(run).toHaveBeenCalledWith(Path.win32.join("D:\\Win", "System32", "ie4uinit.exe"), [
    "-show",
  ]);
  for (const root of [undefined, ""]) {
    const fallback = vi.fn();
    refreshWindowsShellIcons(fallback, root);
    expect(fallback).toHaveBeenCalledWith(
      Path.win32.join("C:\\Windows", "System32", "ie4uinit.exe"),
      ["-show"],
    );
  }
  expect(() =>
    refreshWindowsShellIcons(() => {
      throw new Error("missing");
    }, "C:\\Windows"),
  ).not.toThrow();
});
it("the installer unpacks the logo variants that native Windows APIs load", () => {
  const build = FS.readFileSync(
    new URL("../../../scripts/build-desktop-artifact.ts", import.meta.url),
    "utf8",
  );
  expect(build).toContain('"apps/desktop/prod-resources/brand/**"');
  expect(build).toContain('"apps/desktop/prod-resources/*.ico"');
});
