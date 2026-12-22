// Portions adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import Mime from "@effect/platform-node/Mime";
import { hostPreviewMimeTypeFromExtension } from "@tabs/shared/filePreview";

export const XML_CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
export const isXmlDocumentType = (type: string): boolean => /(?:\/xml(?:$|-)|\+xml$)/i.test(type);
const MIME_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/;

// A proxy may strip Content-Disposition, so a download must also be safe to display.
export function downloadMimeType(type?: string): string {
  return type &&
    MIME_TYPE.test(type) &&
    type.toLowerCase() !== "text/html" &&
    !isXmlDocumentType(type)
    ? type
    : "application/octet-stream";
}

// Determine this once. The browser must receive the type used to select its sandbox.
export function inlineAssetMimeType(filePath: string, claimed?: string): string {
  const type = claimed?.split(";", 1)[0]?.trim().toLowerCase();
  if (type && MIME_TYPE.test(type)) return type;
  const extension = /\.[^./\\]+$/.exec(filePath)?.[0];
  return (
    hostPreviewMimeTypeFromExtension(extension ?? "") ??
    Mime.getType(filePath) ??
    "application/octet-stream"
  );
}
