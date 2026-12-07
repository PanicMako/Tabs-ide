import { PAGE_READY_FOR_AGENT } from "./browserPageGrant";
import { hasScreenshotReceipts, screenshotReceiptExpression } from "./deviceScreenshotInput";
import {
  HASH_SCREENSHOT_ACCOUNT_IDENTITY,
  READ_SCREENSHOT_ACCOUNT_IDENTITY,
  parseAccountMarker,
} from "./browserAccountMarker";

/**
 * "image": a visible page image whose bytes hash to the expected digest (verified).
 * "pageText": the page only prints the digest, which any page can do (unverified).
 */
export type ScreenshotReceiptKind = "image" | "pageText";

export function classifyScreenshotReceipt(
  imageVerified: boolean,
  visibleText: unknown,
  digests: readonly string[],
): ScreenshotReceiptKind | false {
  if (imageVerified) return "image";
  return typeof visibleText === "string" && hasScreenshotReceipts(visibleText, digests)
    ? "pageText"
    : false;
}

export async function checkAttachmentPage(
  contents: Electron.WebContents,
  url: string,
  digests?: readonly string[],
  verifyImages = false,
  accountMatches?: (marker: string) => boolean,
) {
  let result: unknown;
  try {
    const receipt =
      digests === undefined ? "true" : screenshotReceiptExpression(digests, verifyImages);
    // Hash the identity before reading receipts and confirm it again in the same guest call.
    const observation = accountMatches
      ? `(async () => {
          const read = ${READ_SCREENSHOT_ACCOUNT_IDENTITY};
          const identity = read();
          const marker = await ${HASH_SCREENSHOT_ACCOUNT_IDENTITY}(identity);
          if (location.href !== ${JSON.stringify(url)} || !(${PAGE_READY_FOR_AGENT})) return null;
          if (!marker || read() !== identity) return { screenshotAccountMarker: null, verified: false };
          const verified = await (${receipt});
          if (verified === null) return null;
          return { screenshotAccountMarker: read() === identity ? marker : null, verified };
        })()`
      : receipt;
    result = await contents.executeJavaScriptInIsolatedWorld(999, [
      {
        code: `location.href === ${JSON.stringify(url)} && (${PAGE_READY_FOR_AGENT}) ? (${observation}) : null`,
      },
    ]);
  } catch {
    // The page may have navigated or closed during execution.
    return "protected";
  }
  if (result === false && digests !== undefined) return "missing_receipt";
  if (
    accountMatches &&
    result &&
    typeof result === "object" &&
    "screenshotAccountMarker" in result &&
    "verified" in result &&
    typeof result.verified === "boolean"
  ) {
    const marker = parseAccountMarker(result.screenshotAccountMarker);
    if (!marker || !accountMatches(marker)) return "wrong_account";
    return result.verified ? "ready" : "missing_receipt";
  }
  return result === true && !accountMatches ? "ready" : "protected";
}
