import { filePreviewKind } from "./filePreview.ts";
import { isNetworkPath } from "./path.ts";
import { fileBasename, splitFilePathPosition } from "./filePathDisplay.ts";

const WINDOWS_DRIVE_PATH_PATTERN = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PATH_PATTERN = /^\\\\/;
const EXTERNAL_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/;
const RELATIVE_PATH_PREFIX_PATTERN = /^(~\/|\.{1,2}\/)/;
const RELATIVE_FILE_PATH_PATTERN = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+(?::\d+){0,2}$/;
const RELATIVE_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]+\.[A-Za-z0-9_-]+(?::\d+){0,2}$/;
const POSITION_SUFFIX_PATTERN = /:\d+(?::\d+)?$/;
const POSITION_ONLY_PATTERN = /^\d+(?::\d+)?$/;
const POSIX_FILE_ROOT_PREFIXES = [
  "/Users/",
  "/home/",
  "/tmp/",
  "/var/",
  "/etc/",
  "/opt/",
  "/mnt/",
  "/Volumes/",
  "/private/",
  "/root/",
] as const;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripSearchAndHash(value: string): { path: string; hash: string } {
  const hashIndex = value.indexOf("#");
  const pathWithSearch = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
  const rawHash = hashIndex >= 0 ? value.slice(hashIndex) : "";
  const queryIndex = pathWithSearch.indexOf("?");
  const path = queryIndex >= 0 ? pathWithSearch.slice(0, queryIndex) : pathWithSearch;
  return { path, hash: rawHash };
}

function parseFileUrlHref(href: string): { path: string; hash: string } | null {
  try {
    const parsed = new URL(href);
    if (parsed.protocol.toLowerCase() !== "file:") return null;

    const decodedPath = safeDecode(parsed.pathname);
    if (decodedPath.length === 0) return null;

    // Browser URL parser encodes "C:/foo" as "/C:/foo" for file URLs.
    const normalizedPath = /^\/[A-Za-z]:[\\/]/.test(decodedPath)
      ? decodedPath.slice(1)
      : decodedPath;

    return { path: normalizedPath, hash: parsed.hash };
  } catch {
    return null;
  }
}

function looksLikePosixFilesystemPath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  if (POSIX_FILE_ROOT_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if (POSITION_SUFFIX_PATTERN.test(path)) return true;
  const basename = path.slice(path.lastIndexOf("/") + 1);
  return /\.[A-Za-z0-9_-]+$/.test(basename);
}

function appendLineColumnFromHash(path: string, hash: string): string {
  if (!hash || POSITION_SUFFIX_PATTERN.test(path)) return path;
  const match = hash.match(/^#L(\d+)(?:C(\d+))?$/i);
  if (!match?.[1]) return path;
  const line = match[1];
  const column = match[2];
  return `${path}:${line}${column ? `:${column}` : ""}`;
}

function isLikelyPathCandidate(path: string): boolean {
  if (WINDOWS_DRIVE_PATH_PATTERN.test(path) || WINDOWS_UNC_PATH_PATTERN.test(path)) return true;
  if (RELATIVE_PATH_PREFIX_PATTERN.test(path)) return true;
  if (path.startsWith("/")) return looksLikePosixFilesystemPath(path);
  return RELATIVE_FILE_PATH_PATTERN.test(path) || RELATIVE_FILE_NAME_PATTERN.test(path);
}

function isRelativePath(path: string): boolean {
  return (
    RELATIVE_PATH_PREFIX_PATTERN.test(path) ||
    (!path.startsWith("/") &&
      !WINDOWS_DRIVE_PATH_PATTERN.test(path) &&
      !WINDOWS_UNC_PATH_PATTERN.test(path))
  );
}

function hasExternalScheme(path: string): boolean {
  const match = path.match(EXTERNAL_SCHEME_PATTERN);
  if (!match) return false;
  const rest = match[2] ?? "";
  if (rest.startsWith("//")) return true;
  return !POSITION_ONLY_PATTERN.test(rest);
}

export function resolveMarkdownFileLinkTarget(
  href: string | undefined,
  cwd?: string,
): string | null {
  if (!href) return null;
  const rawHref = href.trim();
  if (rawHref.length === 0 || rawHref.startsWith("#")) return null;

  const fileUrlTarget = rawHref.toLowerCase().startsWith("file:")
    ? parseFileUrlHref(rawHref)
    : null;
  const source = fileUrlTarget ?? stripSearchAndHash(rawHref);
  const decodedPath = fileUrlTarget ? source.path.trim() : safeDecode(source.path.trim());
  const decodedHash = safeDecode(source.hash.trim());

  if (decodedPath.length === 0) return null;
  if (
    !WINDOWS_DRIVE_PATH_PATTERN.test(decodedPath) &&
    !WINDOWS_UNC_PATH_PATTERN.test(decodedPath) &&
    hasExternalScheme(decodedPath)
  ) {
    return null;
  }

  if (!isLikelyPathCandidate(decodedPath)) return null;

  const pathWithPosition = appendLineColumnFromHash(decodedPath, decodedHash);
  if (!isRelativePath(pathWithPosition)) {
    return pathWithPosition;
  }

  if (!cwd) return null;
  return resolvePathLinkTarget(pathWithPosition, cwd);
}

function isWindowsAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || isWindowsAbsolutePath(value);
}

function isWindowsPathStyle(value: string): boolean {
  return isWindowsAbsolutePath(value) || /[A-Za-z]:\\/.test(value);
}

function joinPath(base: string, next: string, separator: "/" | "\\"): string {
  const cleanBase = base.replace(/[\\/]+$/, "");
  if (separator === "\\") {
    return `${cleanBase}\\${next.replaceAll("/", "\\")}`;
  }
  return `${cleanBase}/${next.replace(/^\/+/, "")}`;
}

function inferHomeFromCwd(cwd: string): string | undefined {
  const posixUser = cwd.match(/^\/Users\/([^/]+)/);
  if (posixUser?.[1]) {
    return `/Users/${posixUser[1]}`;
  }

  const posixHome = cwd.match(/^\/home\/([^/]+)/);
  if (posixHome?.[1]) {
    return `/home/${posixHome[1]}`;
  }

  const windowsUser = cwd.match(/^([A-Za-z]:\\Users\\[^\\]+)/);
  if (windowsUser?.[1]) {
    return windowsUser[1];
  }

  return undefined;
}

function splitPathAndPosition(value: string): {
  path: string;
  line: string | undefined;
  column: string | undefined;
} {
  let path = value;
  let column: string | undefined;
  let line: string | undefined;

  const columnMatch = path.match(/:(\d+)$/);
  if (!columnMatch?.[1]) {
    return { path, line: undefined, column: undefined };
  }

  column = columnMatch[1];
  path = path.slice(0, -columnMatch[0].length);

  const lineMatch = path.match(/:(\d+)$/);
  if (lineMatch?.[1]) {
    line = lineMatch[1];
    path = path.slice(0, -lineMatch[0].length);
  } else {
    line = column;
    column = undefined;
  }

  return { path, line, column };
}

export function resolvePathLinkTarget(rawPath: string, cwd: string): string {
  const { path, line, column } = splitPathAndPosition(rawPath);

  let resolvedPath = path;
  if (path.startsWith("~/")) {
    const home = inferHomeFromCwd(cwd);
    if (home) {
      const separator: "/" | "\\" = isWindowsPathStyle(home) ? "\\" : "/";
      resolvedPath = joinPath(home, path.slice(2), separator);
    }
  } else if (!isAbsolutePath(path)) {
    const separator: "/" | "\\" = isWindowsPathStyle(cwd) ? "\\" : "/";
    resolvedPath = joinPath(cwd, path, separator);
  }

  if (!line) return resolvedPath;
  return `${resolvedPath}:${line}${column ? `:${column}` : ""}`;
}

function filePathSuffixKey(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/(?:\.\/)+/g, "/");
}

function pathParentSegments(path: string): string[] {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  return segments.slice(0, -1);
}

/**
 * Computes the shortest unique parent-directory suffix (at least 2 segments when available) for
 * file paths that share a basename within the same message.
 */
export function buildFileLinkParentSuffixByPath(
  filePaths: ReadonlyArray<string>,
): Map<string, string> {
  const groups = new Map<string, Set<string>>();
  for (const filePath of filePaths) {
    const normalizedPath = filePathSuffixKey(filePath);
    const pathSegments = normalizedPath.split("/").filter((segment) => segment.length > 0);
    const basename = pathSegments[pathSegments.length - 1];
    if (!basename) continue;
    const group = groups.get(basename) ?? new Set<string>();
    group.add(normalizedPath);
    groups.set(basename, group);
  }

  const suffixByPath = new Map<string, string>();
  for (const group of groups.values()) {
    const uniquePaths = [...group];
    if (uniquePaths.length < 2) continue;

    const parentSegmentsByPath = new Map(
      uniquePaths.map((filePath) => [filePath, pathParentSegments(filePath)]),
    );
    const suffixCounts = new Map<string, number>();
    for (const segments of parentSegmentsByPath.values()) {
      for (let depth = 1; depth <= segments.length; depth += 1) {
        const suffix = segments.slice(-depth).join("/");
        suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
      }
    }

    for (const filePath of uniquePaths) {
      const segments = parentSegmentsByPath.get(filePath) ?? [];
      let resolvedDepth = segments.length;
      for (let depth = 1; depth <= segments.length; depth += 1) {
        const candidate = segments.slice(-depth).join("/");
        if (suffixCounts.get(candidate) === 1) {
          resolvedDepth = depth;
          break;
        }
      }
      if (segments.length === 0) continue;
      const suffixDepth = Math.min(segments.length, Math.max(resolvedDepth, 2));
      suffixByPath.set(filePath, segments.slice(-suffixDepth).join("/"));
    }
  }

  return suffixByPath;
}

export function markdownFileLinkLabel(
  targetPath: string,
  authoredLabel: string | undefined,
  parentSuffixByPath?: ReadonlyMap<string, string>,
): string {
  const label = authoredLabel?.trim();
  if (label) return label;
  const filePath = splitFilePathPosition(targetPath).path;
  const basename = fileBasename(filePath);
  const suffix = parentSuffixByPath?.get(filePathSuffixKey(filePath));
  return (suffix ? `${basename} · ${suffix}` : basename).normalize("NFC");
}

const INLINE_CODE_FILE_EXTENSION_PATTERN = /\.[\p{L}\p{N}_-]+$/u;
const INLINE_CODE_EXTENSIONLESS_NAMES = new Set([
  "Makefile",
  "makefile",
  "GNUmakefile",
  "Dockerfile",
  "Containerfile",
  "Justfile",
  "Rakefile",
  "Gemfile",
  "Procfile",
  "Brewfile",
  "Caddyfile",
  "Vagrantfile",
  "Jenkinsfile",
  "Podfile",
  "Fastfile",
  "BUILD",
  "WORKSPACE",
  "LICENSE",
  "LICENCE",
  "COPYING",
  "NOTICE",
  "AUTHORS",
  "CONTRIBUTORS",
  "CHANGELOG",
  "README",
  "CODEOWNERS",
]);
const INLINE_CODE_HOST_PATTERN =
  /^(?:localhost|\d+(?:\.\d+)+|[^/:]+\.(?:com|net|org|io|dev|app|ai|co|edu|gov|info|biz|xyz|me|tv|gg|chat|cloud|site|online|tech|store|link))(?=[:/]|$)/i;
const INLINE_CODE_COUNTRY_HOST_PATTERN =
  /^[^/:]+\.(?:uk|de|fr|nl|se|no|fi|dk|ch|at|be|es|it|pt|eu|us|ca|au|nz|jp|kr|cn|br|ru|mx|ie|cz|tr|sg|hk|cc)\//i;
const SPACED_ABSOLUTE_PATH_ROOT_PATTERN = /^(?:\/|~\/|[A-Za-z]:\/)/;
const SPACED_PATH_SEGMENT_PATTERN =
  /^[\p{L}\p{M}\p{N}._$+@()[\]-]+(?: (?!-+\p{L})[\p{L}\p{M}\p{N}._$+@()[\]-]+)*$/u;

function isSpacedInlineCodePath(path: string): boolean {
  const root = SPACED_ABSOLUTE_PATH_ROOT_PATTERN.exec(path)?.[0];
  if (!root) return false;
  const segments = path.slice(root.length).split("/");
  const basename = segments.pop() ?? "";
  if (!INLINE_CODE_FILE_EXTENSION_PATTERN.test(basename)) return false;
  if (!SPACED_PATH_SEGMENT_PATTERN.test(basename)) return false;
  if (
    segments.some(
      (segment) => /^(?:s?bin)$/.test(segment) || !SPACED_PATH_SEGMENT_PATTERN.test(segment),
    )
  ) {
    return false;
  }
  return (
    root !== "/" || /^\/(?:Users|home)\//.test(path) || segments.some((part) => part.includes(" "))
  );
}

function inlineCodeFilePath(value: string): string | undefined {
  const candidate = value.trim().replaceAll("\\", "/");
  const path = candidate.replace(POSITION_SUFFIX_PATTERN, "");
  if (
    /[`?#<>"|*]/u.test(candidate) ||
    (/\s/u.test(candidate) && !isSpacedInlineCodePath(path)) ||
    /(?:^|\/)(?:\.{3,}|…)(?:\/|$)/u.test(path) ||
    path.endsWith("/") ||
    (!path.includes("/") && path === candidate)
  ) {
    return undefined;
  }
  const explicitPath =
    path.startsWith("/") ||
    WINDOWS_DRIVE_PATH_PATTERN.test(path) ||
    RELATIVE_PATH_PREFIX_PATTERN.test(path);
  if (!explicitPath) {
    const basename = fileBasename(path);
    if (
      (!path.startsWith(".") && INLINE_CODE_HOST_PATTERN.test(candidate)) ||
      (path === candidate && INLINE_CODE_COUNTRY_HOST_PATTERN.test(path)) ||
      /\d\.\d[^.]*$/.test(basename)
    ) {
      return undefined;
    }
    if (
      !INLINE_CODE_FILE_EXTENSION_PATTERN.test(basename) &&
      !INLINE_CODE_EXTENSIONLESS_NAMES.has(basename)
    ) {
      return undefined;
    }
  }
  return candidate;
}

// Markdown can display media whose extensions are absent from the workspace preview allowlist.
const MARKDOWN_MEDIA_EXTENSION_PATTERN = /\.(?:apng|bmp|heic|heif|tiff?|webm-audio|weba)$/i;

interface MarkdownFileChipNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  value?: string;
  position?:
    | { start: { offset?: number | undefined }; end: { offset?: number | undefined } }
    | undefined;
  children?: readonly MarkdownFileChipNode[];
}

export interface MarkdownFileChip {
  readonly targetPath: string;
  readonly label: string;
}

function resolveAssistantFileChip(href: string, cwd: string | undefined): string | null {
  if (isNetworkPath(href) || isNetworkPath(safeDecode(href))) return null;
  if (/^file:/i.test(href)) {
    const url = URL.canParse(href) ? new URL(href) : undefined;
    if (!url || url.host || isNetworkPath(safeDecode(url.pathname))) return null;
  }
  const target = resolveMarkdownFileLinkTarget(href, cwd);
  return target && !isNetworkPath(target) ? target : null;
}

/** Collect actual rendered file targets across the whole Markdown message. */
export function collectMarkdownFileChips(
  root: MarkdownFileChipNode,
  cwd: string | undefined,
  assistantFileChips: boolean,
  renderImage = true,
): ReadonlyMap<MarkdownFileChipNode, MarkdownFileChip> {
  const targets = new Map<MarkdownFileChipNode, string>();
  const visit = (node: MarkdownFileChipNode, insideLink = false) => {
    if (node.tagName === "pre") return;

    const { href, src } = node.properties ?? {};
    const child = node.children?.length === 1 ? node.children[0] : undefined;
    let target: string | null = null;
    if (node.tagName === "a" && typeof href === "string") {
      if (assistantFileChips) {
        target = resolveAssistantFileChip(href, cwd);
      } else if (!href.split(/[/?#]/, 1)[0]?.includes(":")) {
        target = resolveMarkdownFileLinkTarget(href, cwd);
      }
    } else if (assistantFileChips && !insideLink) {
      if (node.tagName === "code" && !node.properties?.className && child?.type === "text") {
        const candidate = inlineCodeFilePath(child.value ?? "");
        if (candidate) target = resolveAssistantFileChip(candidate, cwd);
      } else if (node.tagName === "img" && renderImage && typeof src === "string") {
        target = resolveAssistantFileChip(src, cwd);
        if (target) {
          const path = splitFilePathPosition(target).path;
          const kind = filePreviewKind({ name: path });
          if (
            kind === "image" ||
            kind === "video" ||
            kind === "audio" ||
            MARKDOWN_MEDIA_EXTENSION_PATTERN.test(path)
          ) {
            target = null;
          }
        }
      }
    }
    if (target) {
      targets.set(node, target);
      return;
    }
    for (const child of node.children ?? []) visit(child, insideLink || node.tagName === "a");
  };
  visit(root);

  const parentSuffixes = buildFileLinkParentSuffixByPath(
    [...targets.values()].map((target) => splitFilePathPosition(target).path),
  );
  const chips = new Map<MarkdownFileChipNode, MarkdownFileChip>();
  for (const [node, targetPath] of targets) {
    const child = node.children?.length === 1 ? node.children[0] : undefined;
    const authoredLabel =
      node.tagName === "a" && child?.type === "text" ? child.value?.trim() : undefined;
    const path = splitFilePathPosition(targetPath).path;
    const useAuthoredLabel = !assistantFileChips || authoredLabel !== fileBasename(path);
    chips.set(node, {
      targetPath,
      label: markdownFileLinkLabel(
        targetPath,
        useAuthoredLabel ? authoredLabel : undefined,
        parentSuffixes,
      ),
    });
  }
  return chips;
}
