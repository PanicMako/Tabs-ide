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

export type TransferCloneProtocol = "ssh" | "https";

/** Uses the source transport by default and only offers a rewrite when the address is portable. */
export function transferCloneUrls(remote: string) {
  const unavailable = { original: "", protocol: null, ssh: null, https: null };
  if (/[\\\s\p{Cc}]/u.test(remote) || remote.startsWith("-")) return unavailable;

  const uri = remote.includes("://") ? URL.parse(remote) : null;
  if (
    remote.includes("://") &&
    (!uri?.hostname || !REMOTE_SCHEMES.has(uri.protocol) || uri.protocol === "file:")
  ) {
    return unavailable;
  }
  const scp = !uri && !/^[a-z]:|[?#]/i.test(remote) ? SCP_REPOSITORY.exec(remote)?.groups : null;
  if (!uri && !scp) return unavailable;

  if (uri) {
    if (uri.protocol !== "ssh:") uri.username = "";
    uri.password = "";
    uri.search = "";
    uri.hash = "";
  }
  const original = uri?.toString() ?? remote;
  const protocol: TransferCloneProtocol | null =
    uri?.protocol === "https:" ? "https" : scp || uri?.protocol === "ssh:" ? "ssh" : null;
  const host = uri?.hostname ?? scp?.host;
  const path = uri?.pathname.slice(1) ?? scp?.path;
  let alternate: string | null = null;
  if (protocol && host && path && !uri?.port && !(scp && /^[~/]/.test(path))) {
    // Azure and Bitbucket Cloud use different clone addresses for the two transports.
    if (protocol === "ssh" && host.toLowerCase() === "ssh.dev.azure.com") {
      const azure = /^v3\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(path);
      if (azure) alternate = `https://dev.azure.com/${azure[1]}/${azure[2]}/_git/${azure[3]}`;
    } else if (protocol === "https" && host.toLowerCase() === "dev.azure.com") {
      const azure = /^([^/?#]+)\/([^/?#]+)\/_git\/([^/?#]+)$/.exec(path);
      if (azure) alternate = `git@ssh.dev.azure.com:v3/${azure[1]}/${azure[2]}/${azure[3]}`;
    } else {
      const bitbucket = /^(?:(?:alt)?ssh\.)?bitbucket\.org$/i.test(host);
      try {
        if (protocol === "https") {
          const decoded = decodeURIComponent(path);
          if (!/^[/-]|[\\\s?#\p{Cc}]/u.test(decoded)) {
            alternate = `git@${bitbucket ? "ssh.bitbucket.org" : host}:${decoded}`;
          }
        } else {
          const encoded = scp ? path.split("/").map(encodeURIComponent).join("/") : path;
          alternate = `https://${bitbucket ? "bitbucket.org" : host}/${encoded}`;
        }
      } catch {
        // An invalid percent escape cannot be represented in the other transport.
      }
    }
  }
  return {
    original,
    protocol,
    ssh: protocol === "ssh" ? original : alternate,
    https: protocol === "https" ? original : alternate,
  };
}
