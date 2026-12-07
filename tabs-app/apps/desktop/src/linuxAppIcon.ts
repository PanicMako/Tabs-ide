import * as FS from "node:fs";
import * as Path from "node:path";
import { createHash, randomUUID } from "node:crypto";

/**
 * Linux docks (GNOME, KDE, most Wayland shells) draw the icon named by the installed `.desktop`
 * entry, not the window icon. Tabs changes that icon by placing the chosen finish under the same
 * name in the user's own hicolor theme, which icon lookups search before the system copy.
 */

/** electron-builder names the Linux icon after the staged package (`tabs-desktop`). */
export const LINUX_FALLBACK_ICON_NAME = "tabs-desktop";
export const LINUX_ICON_SIZES = [512, 256, 128] as const;
type IconSize = (typeof LINUX_ICON_SIZES)[number];
const MAX_ICON_BYTES = 2 * 1024 * 1024;

function isIconName(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9_][a-z0-9_.-]*$/i.test(name);
}

interface DesktopEntryFiles {
  list: (folder: string) => readonly string[];
  read: (file: string) => string;
}

const nodeDesktopEntryFiles: DesktopEntryFiles = {
  list: (folder) => FS.readdirSync(folder),
  read: (file) => FS.readFileSync(file, "utf8"),
};

/** Folders that hold `.desktop` entries, in XDG lookup order, plus the AppImage mount. */
export function linuxDesktopEntryFolders(env: NodeJS.ProcessEnv, home: string): string[] {
  const dataHome = env.XDG_DATA_HOME || Path.join(home, ".local/share");
  const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":").filter(Boolean);
  return [
    ...(env.APPDIR ? [env.APPDIR] : []),
    ...[dataHome, ...dataDirs].map((dir) => Path.join(dir, "applications")),
  ];
}

function desktopEntryValue(entry: string, key: string): string | null {
  const match = entry.match(new RegExp(`^${key}=(.*)$`, "m"));
  return match ? match[1]!.trim() : null;
}

/**
 * Icon names of the `.desktop` entries that launch this installation. Only bare theme names can be
 * overridden; an entry that points at an absolute icon file is left alone.
 */
export function linuxIconNames(options: {
  folders: readonly string[];
  executables: readonly string[];
  appDir?: string;
  files?: DesktopEntryFiles;
}): string[] {
  const files = options.files ?? nodeDesktopEntryFiles;
  const names = new Set<string>();
  for (const folder of new Set(options.folders)) {
    let entries: readonly string[];
    try {
      entries = files.list(folder);
    } catch {
      continue;
    }
    for (const name of entries) {
      // Installers and AppImage integrators keep the product name in the file name.
      if (!name.endsWith(".desktop") || !/tabs/i.test(name)) continue;
      let entry: string;
      try {
        entry = files.read(Path.join(folder, name));
      } catch {
        continue;
      }
      const exec = desktopEntryValue(entry, "Exec") ?? "";
      const ownsEntry =
        folder === options.appDir ||
        options.executables.some((executable) => executable && exec.includes(executable));
      const icon = desktopEntryValue(entry, "Icon");
      if (ownsEntry && isIconName(icon)) names.add(icon);
    }
  }
  if (names.size === 0) names.add(LINUX_FALLBACK_ICON_NAME);
  return [...names];
}

export function linuxIconOverridePath(iconsRoot: string, size: number, name: string): string {
  return Path.join(iconsRoot, "hicolor", `${size}x${size}`, "apps", `${name}.png`);
}

interface OwnedIcon {
  size: IconSize;
  name: string;
  key: string;
  digest: string;
  bytes: number;
}

function iconDigest(png: Buffer): string {
  return createHash("sha256").update(png).digest("hex");
}

function readMarker(markerPath: string, root: string): OwnedIcon[] {
  try {
    const parsed = JSON.parse(FS.readFileSync(markerPath, "utf8")) as {
      root?: unknown;
      icons?: unknown;
    };
    if (parsed.root !== root || !Array.isArray(parsed.icons)) return [];
    return parsed.icons.filter(
      (icon): icon is OwnedIcon =>
        icon !== null &&
        typeof icon === "object" &&
        LINUX_ICON_SIZES.includes(icon.size) &&
        isIconName(icon.name) &&
        typeof icon.key === "string" &&
        typeof icon.digest === "string" &&
        /^[a-f0-9]{64}$/.test(icon.digest) &&
        Number.isSafeInteger(icon.bytes) &&
        icon.bytes > 0 &&
        icon.bytes <= MAX_ICON_BYTES,
    );
  } catch {
    return [];
  }
}

function hasIconDirectory(root: string, size: IconSize, create: boolean): boolean {
  let directory = root;
  for (const part of ["hicolor", `${size}x${size}`, "apps"]) {
    directory = Path.join(directory, part);
    try {
      if (!FS.lstatSync(directory).isDirectory()) return false;
    } catch (error) {
      if (!create || (error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      try {
        FS.mkdirSync(directory);
      } catch {
        return false;
      }
    }
  }
  return true;
}

function iconState(path: string, previous: OwnedIcon | undefined) {
  try {
    const stat = FS.lstatSync(path);
    if (!stat.isFile() || !previous || stat.size !== previous.bytes) return "foreign";
    return iconDigest(FS.readFileSync(path)) === previous.digest ? "owned" : "foreign";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unavailable";
  }
}

/** Write through a sibling file so a write failure leaves the old icon intact. */
function writeIcon(path: string, png: Buffer, previous: OwnedIcon | undefined): boolean {
  const temporary = Path.join(Path.dirname(path), `.tabs-icon-${randomUUID()}`);
  try {
    FS.writeFileSync(temporary, png, { flag: "wx" });
    const state = iconState(path, previous);
    if (state === "owned") FS.renameSync(temporary, path);
    else if (state === "missing") FS.linkSync(temporary, path);
    else return false;
    return true;
  } catch {
    return false;
  } finally {
    try {
      FS.rmSync(temporary, { force: true });
    } catch {
      // A temporary file is never used as a desktop icon.
    }
  }
}

/**
 * Write the finish under each available icon name. A recorded icon stays owned only while
 * its contents match, so replacing a Tabs override by hand leaves that replacement alone.
 * Passing a null renderer removes Tabs' overrides. Returns true when an icon changed.
 */
export function applyLinuxIconOverride(options: {
  iconsRoot: string;
  names: readonly string[];
  markerPath: string;
  key: string;
  render: ((size: number) => Buffer | null) | null;
}): boolean {
  let root: string;
  try {
    if (options.render) FS.mkdirSync(options.iconsRoot, { recursive: true });
    root = FS.realpathSync(options.iconsRoot);
  } catch {
    return false;
  }

  const marker = readMarker(options.markerPath, root);
  const desired = new Set(options.render ? options.names.filter(isIconName) : []);
  const next: OwnedIcon[] = [];
  let changed = false;
  for (const size of LINUX_ICON_SIZES) {
    const previous = new Map(
      marker.filter((icon) => icon.size === size).map((icon) => [icon.name, icon]),
    );
    if (!hasIconDirectory(root, size, desired.size > 0)) {
      next.push(...previous.values());
      continue;
    }
    let png: Buffer | null | undefined;
    for (const name of new Set([...desired, ...previous.keys()])) {
      const target = linuxIconOverridePath(root, size, name);
      const owned = previous.get(name);
      const state = iconState(target, owned);
      if (state === "foreign") continue;
      if (state === "unavailable") {
        if (owned) next.push(owned);
        continue;
      }
      if (options.render && desired.has(name)) {
        if (state === "owned" && owned?.key === options.key) {
          next.push(owned);
          continue;
        }
        if (png === undefined) {
          try {
            png = options.render(size);
          } catch {
            png = null;
          }
        }
        if (png?.length && png.length <= MAX_ICON_BYTES && writeIcon(target, png, owned)) {
          next.push({ size, name, key: options.key, digest: iconDigest(png), bytes: png.length });
          changed = true;
          continue;
        }
      } else if (state === "owned") {
        try {
          FS.unlinkSync(target);
          changed = true;
          continue;
        } catch {
          // A permission failure leaves this icon in the marker so cleanup can retry.
        }
      }
      if (state === "owned" && owned) next.push(owned);
    }
  }
  try {
    if (next.length === 0) {
      FS.rmSync(options.markerPath, { force: true });
    } else if (JSON.stringify(next) !== JSON.stringify(marker)) {
      FS.mkdirSync(Path.dirname(options.markerPath), { recursive: true });
      const temporary = `${options.markerPath}.${randomUUID()}.tmp`;
      try {
        FS.writeFileSync(temporary, JSON.stringify({ root, icons: next }), {
          flag: "wx",
          mode: 0o600,
        });
        FS.renameSync(temporary, options.markerPath);
      } finally {
        FS.rmSync(temporary, { force: true });
      }
    }
  } catch {
    /* Without the marker Tabs only loses the ability to clean up, never to apply. */
  }
  return changed;
}

/**
 * Icon themes notice changes through the theme folder's modification time. An existing GTK icon
 * cache must be rebuilt or GTK keeps serving the old entry; Tabs never creates a cache itself.
 */
export function refreshLinuxIconTheme(
  iconsRoot: string,
  run: (file: string, args: readonly string[]) => void,
): void {
  const themeDir = Path.join(iconsRoot, "hicolor");
  try {
    const now = new Date();
    FS.utimesSync(themeDir, now, now);
  } catch {
    return;
  }
  if (!FS.existsSync(Path.join(themeDir, "icon-theme.cache"))) return;
  try {
    run("gtk-update-icon-cache", ["-f", "-t", "-q", themeDir]);
  } catch {
    /* A stale cache only delays the change until the next login. */
  }
}
