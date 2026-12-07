import * as FS from "node:fs";
import * as Path from "node:path";
import type { AppDetailsOptions, ShortcutDetails } from "electron";

/** Windows shell APIs cannot read a resource through Electron's virtual ASAR filesystem. */
export function diskIconPath(
  path: string,
  exists: (path: string) => boolean = FS.existsSync,
): string | null {
  const physical = path.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
  return exists(physical) ? physical : null;
}
/**
 * Windows only honours a window's relaunch icon when a relaunch command and display name are set
 * too, so a packaged build passes both; that is also what a pin made from the window launches.
 */
export function windowsIconDetails(
  appId: string,
  icon: string,
  relaunch?: { command: string; displayName: string },
): AppDetailsOptions {
  return {
    appId,
    appIconPath: icon,
    appIconIndex: 0,
    ...(relaunch
      ? { relaunchCommand: relaunch.command, relaunchDisplayName: relaunch.displayName }
      : {}),
  };
}
/** Quote an executable path for a relaunch command line. */
export function windowsRelaunchCommand(executable: string): string {
  return `"${executable}"`;
}
/**
 * Explorer caches shortcut icons and is never told when a shortcut's icon changes, so rewritten
 * shortcuts keep the old artwork. `ie4uinit -show` (Windows 10 and later) asks the shell to
 * refresh its icon cache. Failure is harmless: the new icon then appears after Explorer restarts.
 */
export function refreshWindowsShellIcons(
  run: (file: string, args: readonly string[]) => void,
  systemRoot: string | undefined = process.env.SystemRoot,
): void {
  const root = systemRoot && systemRoot.length > 0 ? systemRoot : "C:\\Windows";
  try {
    run(Path.win32.join(root, "System32", "ie4uinit.exe"), ["-show"]);
  } catch {
    /* The icon cache refresh is best effort. */
  }
}
export function isOwnedShortcut(
  link: Pick<ShortcutDetails, "target" | "appUserModelId">,
  executable: string,
  appId: string,
): boolean {
  return (
    link.appUserModelId === appId &&
    Path.win32.normalize(link.target).toLowerCase() ===
      Path.win32.normalize(executable).toLowerCase()
  );
}
/** Update only existing shortcuts for this executable and application identity; returns how many changed. */
export function updateWindowsIconShortcuts(options: {
  roots: readonly string[];
  executable: string;
  appId: string;
  icon: string;
  read: (path: string) => ShortcutDetails;
  write: (path: string, operation: "update", details: ShortcutDetails) => boolean;
  report: (message: string) => void;
}): number {
  let updated = 0;
  const visit = (folder: string, depth: number) => {
    let entries: FS.Dirent[];
    try {
      entries = FS.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = Path.join(folder, entry.name);
      if (entry.isDirectory() && depth > 0) {
        visit(path, depth - 1);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".lnk")) continue;
      try {
        const link = options.read(path);
        if (!isOwnedShortcut(link, options.executable, options.appId) || link.icon === options.icon)
          continue;
        if (options.write(path, "update", { ...link, icon: options.icon, iconIndex: 0 })) updated++;
        else options.report(`Could not update app shortcut icon: ${path}`);
      } catch {
        /* A stale or unreadable shortcut must not prevent other icons updating. */
      }
    }
  };
  for (const root of new Set(options.roots)) visit(root, 2);
  return updated;
}
