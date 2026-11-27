import { isExplicitRelativePath, isWindowsAbsolutePath } from "@tabs/shared/path";

const REMOTE_SCHEMES = new Set(["http:", "https:", "ssh:", "git:", "file:"]);
const SCP_STYLE_REMOTE = /^(?:[^@\s/:]+@)?[^\s/:]+:.+$/;
const CLONE_URL_PATH = /^(?:https?|ssh|git):\/\/[^/?#]+(?<path>\/[^?#]*)/i;
const SCP_REPOSITORY = /^(?:[^@/\s]+@)?(?<host>[^:/@\\\s]+):(?<path>[^?]+)(?:\?.*)?$/;
const UNSAFE_PATH_SEGMENT = /^\.{1,2}$|[\\:*?"<>|\p{Cc}]|[ .]$/u;
const WINDOWS_DEVICE_NAME =
  /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?: *\.| *$)/i;

export function validateCloneSource(input: string): string | null {
  const value = input.trim();
  if (!value) return "Enter a repository URL or path.";
  if (value.length > 8_192) return "The repository address is too long.";
  if (value.startsWith("-")) return "The repository address cannot start with an option.";
  if (/\0|[\r\n]/.test(value)) return "The repository address contains invalid characters.";
  // Check filesystem syntax before URL parsing so Windows drive letters are
  // not mistaken for unsupported URL schemes such as `c:`.
  if (/^(?:\.{0,2}[\\/]|[A-Za-z]:[\\/]|~[\\/])/.test(value)) return null;
  const scheme = /^([A-Za-z][A-Za-z\d+.-]*):/.exec(value)?.[1]?.toLowerCase();
  if (scheme && !REMOTE_SCHEMES.has(`${scheme}:`)) {
    return `The ${scheme}: protocol is not supported for cloning.`;
  }
  if (SCP_STYLE_REMOTE.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (!REMOTE_SCHEMES.has(parsed.protocol)) {
      return `The ${parsed.protocol} protocol is not supported for cloning.`;
    }
    return parsed.protocol === "file:" || parsed.hostname
      ? null
      : "Enter a complete repository URL.";
  } catch {
    return "Enter a complete Git URL, SSH address, or filesystem path.";
  }
}

function cloneFolderName(remote: string): string {
  const path = URL.canParse(remote) && remote.includes("://") ? new URL(remote).pathname : remote;
  const name = path
    .replace(/[/\\]+$/, "")
    .split(/[/\\:]/)
    .at(-1)
    ?.replace(/\.git$/, "");
  return name && name !== "." && name !== ".." ? name : "cloned-repo";
}

function isPortableFolderName(name: string): boolean {
  return name.length > 0 && !UNSAFE_PATH_SEGMENT.test(name) && !WINDOWS_DEVICE_NAME.test(name);
}

function remoteCloneFolders(input: string): string[] | undefined {
  if (/^[a-z]:/i.test(input) || isWindowsAbsolutePath(input) || input.startsWith("/")) return;
  const urlPath = CLONE_URL_PATH.exec(input)?.groups?.path;
  let host: string | undefined;
  let path: string | undefined;
  if (urlPath !== undefined) {
    const url = URL.parse(input);
    if (!url) return;
    host = url.hostname;
    try {
      // URL.pathname normalizes dot segments before we can reject them.
      path = decodeURIComponent(urlPath);
    } catch {
      return;
    }
  } else if (!input.includes("://")) {
    ({ host, path } = SCP_REPOSITORY.exec(input)?.groups ?? {});
  }
  if (!host || !path) return;
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop()?.replace(/\.git$/, "") ?? "";
  const folders = [host.toLowerCase(), ...parts, name];
  return folders.every(isPortableFolderName) ? folders : undefined;
}

export function defaultCloneParent(base: string): string {
  const trimmed = base.trim();
  if (!trimmed) return "~/projects";
  return trimmed.startsWith("/") ||
    /^~(?:$|[/\\])/.test(trimmed) ||
    isWindowsAbsolutePath(trimmed) ||
    isExplicitRelativePath(trimmed)
    ? trimmed
    : `~/${trimmed}`;
}

/** Suggests a path under a chosen parent. The user can still edit the destination. */
export function suggestCloneDestination(
  parent: string,
  remote: string,
  ghqLayout: boolean,
  repository?: string,
): string {
  const leaf = cloneFolderName(repository ?? remote);
  const folders = ghqLayout
    ? (remoteCloneFolders(remote.trim()) ?? [isPortableFolderName(leaf) ? leaf : "cloned-repo"])
    : [leaf];
  const windowsStyle = parent.includes("\\") && !parent.includes("/");
  const separator = windowsStyle ? "\\" : "/";
  const base = windowsStyle ? parent.replace(/[/\\]+$/, "") : parent.replace(/\/+$/, "");
  return `${base}${separator}${folders.join(separator)}`;
}
