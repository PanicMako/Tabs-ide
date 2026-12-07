import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LINUX_FALLBACK_ICON_NAME,
  LINUX_ICON_SIZES,
  applyLinuxIconOverride,
  linuxDesktopEntryFolders,
  linuxIconNames,
  linuxIconOverridePath,
  refreshLinuxIconTheme,
} from "./linuxAppIcon";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) FS.rmSync(folder, { recursive: true, force: true });
});
function tempFolder(): string {
  const folder = FS.mkdtempSync(Path.join(OS.tmpdir(), "tabs-linux-icons-"));
  folders.push(folder);
  return folder;
}

function fakeFiles(tree: Record<string, Record<string, string>>) {
  return {
    list: (folder: string) => {
      if (!tree[folder]) throw new Error("ENOENT");
      return Object.keys(tree[folder]!);
    },
    read: (file: string) => {
      const folder = Path.dirname(file);
      const content = tree[folder]?.[Path.basename(file)];
      if (content === undefined) throw new Error("EACCES");
      return content;
    },
  };
}

describe("linuxDesktopEntryFolders", () => {
  it("lists APPDIR first, then XDG data home and data dirs", () => {
    expect(
      linuxDesktopEntryFolders(
        { APPDIR: "/tmp/.mount_tabs", XDG_DATA_HOME: "/data", XDG_DATA_DIRS: "/a:/b" },
        "/home/u",
      ),
    ).toEqual(["/tmp/.mount_tabs", "/data/applications", "/a/applications", "/b/applications"]);
  });

  it("uses the XDG defaults when the variables are unset", () => {
    expect(linuxDesktopEntryFolders({}, "/home/u")).toEqual([
      "/home/u/.local/share/applications",
      "/usr/local/share/applications",
      "/usr/share/applications",
    ]);
  });
});

describe("linuxIconNames", () => {
  const base = { folders: ["/apps"], executables: ["/opt/Tabs/tabs"] };

  it("picks the Icon of a tabs entry whose Exec contains the executable", () => {
    const files = fakeFiles({
      "/apps": { "tabs.desktop": "[Desktop Entry]\nExec=/opt/Tabs/tabs %U\nIcon=tabs-icon\n" },
    });
    expect(linuxIconNames({ ...base, files })).toEqual(["tabs-icon"]);
  });

  it("ignores entries with a different Exec, a non-tabs name or an absolute icon path", () => {
    const files = fakeFiles({
      "/apps": {
        "tabs-other.desktop": "Exec=/usr/bin/other\nIcon=other-icon\n",
        "firefox.desktop": "Exec=/opt/Tabs/tabs\nIcon=firefox\n",
        "tabs-abs.desktop": "Exec=/opt/Tabs/tabs\nIcon=/opt/Tabs/icon.png\n",
        "tabs.txt": "Exec=/opt/Tabs/tabs\nIcon=txt-icon\n",
      },
    });
    expect(linuxIconNames({ ...base, files })).toEqual([LINUX_FALLBACK_ICON_NAME]);
  });

  it("counts any tabs entry inside the app directory", () => {
    const files = fakeFiles({
      "/mnt/app": { "Tabs.desktop": "Exec=AppRun\nIcon=tabs-appimage\n" },
    });
    expect(
      linuxIconNames({ folders: ["/mnt/app"], executables: ["/x"], appDir: "/mnt/app", files }),
    ).toEqual(["tabs-appimage"]);
  });

  it("skips unreadable folders and falls back to the default icon name", () => {
    const files = fakeFiles({
      "/good": { "tabs.desktop": "Exec=/opt/Tabs/tabs\nIcon=found\n" },
    });
    expect(linuxIconNames({ ...base, folders: ["/missing", "/good"], files })).toEqual(["found"]);
    expect(linuxIconNames({ ...base, folders: ["/missing"], files })).toEqual([
      LINUX_FALLBACK_ICON_NAME,
    ]);
  });
});

describe("applyLinuxIconOverride", () => {
  const png = (size: number) => Buffer.from(`png-${size}`);

  function setup() {
    const root = tempFolder();
    return {
      iconsRoot: Path.join(root, "icons"),
      markerPath: Path.join(root, "state", "marker.json"),
    };
  }

  it("writes every size and name and records a marker", () => {
    const { iconsRoot, markerPath } = setup();
    const changed = applyLinuxIconOverride({
      iconsRoot,
      names: ["a", "b"],
      markerPath,
      key: "k1",
      render: png,
    });
    expect(changed).toBe(true);
    const expected: Array<{ size: number; name: string }> = [];
    for (const size of LINUX_ICON_SIZES)
      for (const name of ["a", "b"]) {
        const target = linuxIconOverridePath(iconsRoot, size, name);
        expect(target).toBe(
          Path.join(iconsRoot, "hicolor", `${size}x${size}`, "apps", `${name}.png`),
        );
        expect(FS.readFileSync(target, "utf8")).toBe(`png-${size}`);
        expected.push({ size, name });
      }
    const marker = JSON.parse(FS.readFileSync(markerPath, "utf8"));
    expect(marker.root).toBe(FS.realpathSync(iconsRoot));
    expect(marker.icons).toEqual(
      expected.map((icon) => expect.objectContaining({ ...icon, key: "k1" })),
    );
  });

  it("removes stale files it owned when the names change", () => {
    const { iconsRoot, markerPath } = setup();
    applyLinuxIconOverride({ iconsRoot, names: ["a"], markerPath, key: "k1", render: png });
    const changed = applyLinuxIconOverride({
      iconsRoot,
      names: ["b"],
      markerPath,
      key: "k1",
      render: png,
    });
    expect(changed).toBe(true);
    for (const size of LINUX_ICON_SIZES) {
      expect(FS.existsSync(linuxIconOverridePath(iconsRoot, size, "a"))).toBe(false);
      expect(FS.existsSync(linuxIconOverridePath(iconsRoot, size, "b"))).toBe(true);
    }
    expect(JSON.parse(FS.readFileSync(markerPath, "utf8")).icons).toHaveLength(
      LINUX_ICON_SIZES.length,
    );
  });

  it("restores the installed icon with a null renderer and never deletes foreign files", () => {
    const { iconsRoot, markerPath } = setup();
    const foreign = linuxIconOverridePath(iconsRoot, 512, "other-app");
    FS.mkdirSync(Path.dirname(foreign), { recursive: true });
    FS.writeFileSync(foreign, "foreign");
    applyLinuxIconOverride({ iconsRoot, names: ["a"], markerPath, key: "k1", render: png });
    const changed = applyLinuxIconOverride({
      iconsRoot,
      names: ["a"],
      markerPath,
      key: "k1",
      render: null,
    });
    expect(changed).toBe(true);
    for (const size of LINUX_ICON_SIZES)
      expect(FS.existsSync(linuxIconOverridePath(iconsRoot, size, "a"))).toBe(false);
    expect(FS.existsSync(markerPath)).toBe(false);
    expect(FS.readFileSync(foreign, "utf8")).toBe("foreign");
  });

  it("never replaces or removes a pre-existing override at a desired icon path", () => {
    const { iconsRoot, markerPath } = setup();
    const foreign = linuxIconOverridePath(iconsRoot, 512, "a");
    FS.mkdirSync(Path.dirname(foreign), { recursive: true });
    FS.writeFileSync(foreign, "foreign");
    applyLinuxIconOverride({ iconsRoot, names: ["a"], markerPath, key: "k1", render: png });
    expect(FS.readFileSync(foreign, "utf8")).toBe("foreign");
    applyLinuxIconOverride({ iconsRoot, names: ["a"], markerPath, key: "k2", render: null });
    expect(FS.readFileSync(foreign, "utf8")).toBe("foreign");
  });

  it("relinquishes an override after the user replaces it", () => {
    const { iconsRoot, markerPath } = setup();
    const args = { iconsRoot, names: ["a"], markerPath };
    applyLinuxIconOverride({ ...args, key: "k1", render: png });
    const target = linuxIconOverridePath(iconsRoot, 512, "a");
    FS.writeFileSync(target, "user512");
    applyLinuxIconOverride({ ...args, key: "k2", render: png });
    applyLinuxIconOverride({ ...args, key: "k2", render: null });
    expect(FS.readFileSync(target, "utf8")).toBe("user512");
  });

  it("ignores unsafe marker targets and legacy absolute paths", () => {
    const { iconsRoot, markerPath } = setup();
    const args = { iconsRoot, names: ["a"], markerPath };
    applyLinuxIconOverride({ ...args, key: "k1", render: png });
    const outside = Path.join(iconsRoot, "external.png");
    FS.writeFileSync(outside, png(512));
    const marker = JSON.parse(FS.readFileSync(markerPath, "utf8"));
    marker.paths = [outside];
    marker.icons.push({ ...marker.icons[0], name: "../../../external" });
    FS.writeFileSync(markerPath, JSON.stringify(marker));
    applyLinuxIconOverride({ ...args, key: "k1", render: null });
    expect(FS.readFileSync(outside)).toEqual(png(512));
    expect(FS.existsSync(linuxIconOverridePath(iconsRoot, 512, "a"))).toBe(false);
  });

  it("does not follow symlinked icon directories", () => {
    const { iconsRoot, markerPath } = setup();
    const outside = tempFolder();
    const apps = Path.dirname(linuxIconOverridePath(iconsRoot, 512, "a"));
    FS.mkdirSync(Path.dirname(apps), { recursive: true });
    FS.symlinkSync(outside, apps, "junction");
    applyLinuxIconOverride({ iconsRoot, names: ["a"], markerPath, key: "k1", render: png });
    expect(FS.readdirSync(outside)).toEqual([]);
  });

  it("keeps an existing icon when rendering an update fails and retries that size", () => {
    const { iconsRoot, markerPath } = setup();
    const args = { iconsRoot, names: ["a"], markerPath };
    applyLinuxIconOverride({ ...args, key: "k1", render: png });
    const target = linuxIconOverridePath(iconsRoot, 512, "a");
    applyLinuxIconOverride({
      ...args,
      key: "k2",
      render: (size) => (size === 512 ? null : Buffer.from(`new-${size}`)),
    });
    expect(FS.readFileSync(target)).toEqual(png(512));
    const retry = vi.fn((size: number) => Buffer.from(`new-${size}`));
    expect(applyLinuxIconOverride({ ...args, key: "k2", render: retry })).toBe(true);
    expect(retry.mock.calls).toEqual([[512]]);
    expect(FS.readFileSync(target, "utf8")).toBe("new-512");
  });

  it("skips rendering when the key and every owned file are unchanged", () => {
    const { iconsRoot, markerPath } = setup();
    const args = { iconsRoot, names: ["a"], markerPath, key: "k1" };
    applyLinuxIconOverride({ ...args, render: png });
    const render = vi.fn(png);
    expect(applyLinuxIconOverride({ ...args, render })).toBe(false);
    expect(render).not.toHaveBeenCalled();
  });

  it("rewrites when the key changes or an owned file is missing", () => {
    const { iconsRoot, markerPath } = setup();
    const args = { iconsRoot, names: ["a"], markerPath };
    applyLinuxIconOverride({ ...args, key: "k1", render: png });
    const render = vi.fn((size: number) => Buffer.from(`new-${size}`));
    expect(applyLinuxIconOverride({ ...args, key: "k2", render })).toBe(true);
    expect(render).toHaveBeenCalledTimes(LINUX_ICON_SIZES.length);
    expect(FS.readFileSync(linuxIconOverridePath(iconsRoot, 512, "a"), "utf8")).toBe("new-512");
    expect(
      JSON.parse(FS.readFileSync(markerPath, "utf8")).icons.map(
        (icon: { key: string }) => icon.key,
      ),
    ).toEqual(["k2", "k2", "k2"]);
    FS.rmSync(linuxIconOverridePath(iconsRoot, 512, "a"));
    render.mockClear();
    expect(applyLinuxIconOverride({ ...args, key: "k2", render })).toBe(true);
    expect(render).toHaveBeenCalled();
  });

  it("returns false when nothing was written or removed", () => {
    const { iconsRoot, markerPath } = setup();
    expect(
      applyLinuxIconOverride({ iconsRoot, names: ["a"], markerPath, key: "k1", render: null }),
    ).toBe(false);
    expect(
      applyLinuxIconOverride({
        iconsRoot,
        names: ["a"],
        markerPath,
        key: "k1",
        render: () => null,
      }),
    ).toBe(false);
    expect(FS.existsSync(markerPath)).toBe(false);
  });
});

describe("refreshLinuxIconTheme", () => {
  it("does not run the cache updater when no icon-theme.cache exists", () => {
    const iconsRoot = tempFolder();
    FS.mkdirSync(Path.join(iconsRoot, "hicolor"));
    const run = vi.fn();
    refreshLinuxIconTheme(iconsRoot, run);
    expect(run).not.toHaveBeenCalled();
  });

  it("rebuilds an existing icon-theme.cache", () => {
    const iconsRoot = tempFolder();
    const themeDir = Path.join(iconsRoot, "hicolor");
    FS.mkdirSync(themeDir);
    FS.writeFileSync(Path.join(themeDir, "icon-theme.cache"), "cache");
    const run = vi.fn();
    refreshLinuxIconTheme(iconsRoot, run);
    expect(run).toHaveBeenCalledWith("gtk-update-icon-cache", ["-f", "-t", "-q", themeDir]);
  });

  it("does not throw when the hicolor folder is missing", () => {
    const run = vi.fn();
    expect(() => refreshLinuxIconTheme(Path.join(tempFolder(), "none"), run)).not.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});
