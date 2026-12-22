// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import Mime from "@effect/platform-node/Mime";

export const IMAGE_EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/svg+xml": ".svg",
  "image/tiff": ".tiff",
  "image/webp": ".webp",
};

export const SAFE_IMAGE_FILE_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".gif",
  ".heic",
  ".heif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".tiff",
  ".webp",
]);

const BASE64_CHUNK_CHARS = 65_536;
const BASE64_SCRATCH = new Uint8Array((BASE64_CHUNK_CHARS / 4) * 3);
const NON_BASE64 = /[^A-Za-z0-9+/=]/;

function paddingLength(payload: string): number {
  return payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
}

// Native decoders skip whitespace and accept padding at the end of each chunk.
// Check both counts so that only contiguous data with final padding takes this path.
function isPlainBase64(payload: string): boolean {
  if (typeof BASE64_SCRATCH.setFromBase64 !== "function" || payload.length % 4 !== 0) {
    return false;
  }
  try {
    for (let offset = 0; offset < payload.length; offset += BASE64_CHUNK_CHARS) {
      const chunk = payload.slice(offset, offset + BASE64_CHUNK_CHARS);
      const padding = offset + chunk.length === payload.length ? paddingLength(chunk) : 0;
      const { read, written } = BASE64_SCRATCH.setFromBase64(chunk);
      if (read !== chunk.length || written !== (chunk.length / 4) * 3 - padding) return false;
    }
  } catch {
    return false;
  }
  return true;
}

function normalizeBase64(payload: string): string | null {
  if (payload.length === 0) return null;
  if (isPlainBase64(payload)) return payload;

  // V8 can exhaust a deep fiber stack matching an entire attachment. Bound each
  // scan and only rebuild the string if we encounter ASCII whitespace.
  let parts: string[] | undefined;
  for (let offset = 0; offset < payload.length; offset += BASE64_CHUNK_CHARS) {
    const chunk = payload.slice(offset, offset + BASE64_CHUNK_CHARS);
    if (!NON_BASE64.test(chunk)) {
      parts?.push(chunk);
      continue;
    }
    const normalized = chunk.replace(/[\t\n\f\r ]+/g, "");
    if (NON_BASE64.test(normalized)) return null;
    parts ??= [payload.slice(0, offset)];
    parts.push(normalized);
  }
  const base64 = parts?.join("") ?? payload;
  if (base64.length === 0 || base64.length % 4 !== 0) return null;
  const firstPad = base64.indexOf("=");
  if (firstPad !== -1 && firstPad !== base64.length - paddingLength(base64)) return null;
  return base64;
}

export function parseBase64DataUrl(
  dataUrl: string,
): { readonly mimeType: string; readonly base64: string } | null {
  const trimmed = dataUrl.trimStart();
  if (trimmed.slice(0, 5).toLowerCase() !== "data:") return null;
  const comma = trimmed.indexOf(",");
  if (comma === -1) return null;

  const header = trimmed.slice(5, comma);
  const separator = header.indexOf(";");
  if (separator === -1) return null;
  const encoding = header.slice(header.lastIndexOf(";") + 1).trim();
  if (encoding.toLowerCase() !== "base64") return null;
  const mimeType = header.slice(0, separator).trim().toLowerCase();
  if (!mimeType || mimeType.includes("=")) return null;

  const base64 = normalizeBase64(trimmed.slice(comma + 1));
  return base64 === null ? null : { mimeType, base64 };
}

export function inferImageExtension(input: { mimeType: string; fileName?: string }): string {
  const key = input.mimeType.toLowerCase();
  const fromMime = Object.hasOwn(IMAGE_EXTENSION_BY_MIME_TYPE, key)
    ? IMAGE_EXTENSION_BY_MIME_TYPE[key]
    : undefined;
  if (fromMime) {
    return fromMime;
  }

  const fromMimeExtension = Mime.getExtension(input.mimeType);
  if (fromMimeExtension && SAFE_IMAGE_FILE_EXTENSIONS.has(fromMimeExtension)) {
    return fromMimeExtension;
  }

  const fileName = input.fileName?.trim() ?? "";
  const extensionMatch = /\.([a-z0-9]{1,8})$/i.exec(fileName);
  const fileNameExtension = extensionMatch ? `.${extensionMatch[1]!.toLowerCase()}` : "";
  if (SAFE_IMAGE_FILE_EXTENSIONS.has(fileNameExtension)) {
    return fileNameExtension;
  }

  return ".bin";
}
