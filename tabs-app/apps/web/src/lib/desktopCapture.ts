import {
  ThreadId,
  type DesktopCaptureOptions,
  type DesktopCaptureResult,
  type EnvironmentId,
} from "@tabs/contracts";
import { type ComposerImageAttachment } from "../composerDraftStore";
import { getQuestionScreenshotTarget } from "../components/chat/questionAttachmentDrafts";
import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../state/atomRegistry";
import {
  composerDraftActions,
  createScopedComposerDraftActions,
  scopedComposerThreadId,
} from "../state/composerDrafts";
import { clientSettingsAtom } from "../state/settings";
import { playSnapShotFeedback } from "./snapShotFeedback";

function defaultSnapShotFeedback(): void {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  playSnapShotFeedback({
    flash: settings.snapShotFlash,
    sound: settings.snapShotPlaySound ? settings.snapShotSound : null,
    reducedMotion:
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  });
}

/** Converts a base64 data URL into a standard browser File object. */
export function dataUrlToFile(dataUrl: string, name: string, mimeType: string): File {
  const commaIndex = dataUrl.indexOf(",");
  const payload = commaIndex === -1 ? dataUrl : dataUrl.slice(commaIndex + 1);
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new File([bytes], name, { type: mimeType });
}

export interface DesktopCaptureDependencies {
  environmentId?: EnvironmentId | undefined;
  captureScreen?: ((options?: DesktopCaptureOptions) => Promise<DesktopCaptureResult>) | undefined;
  requestPermission?: (() => Promise<boolean>) | undefined;
  addImage?: ((threadId: string, image: ComposerImageAttachment) => void) | undefined;
  showToast?:
    | ((toast: { type: "success" | "error" | "info"; title: string; description?: string }) => void)
    | undefined;
  focusComposer?: (() => void) | undefined;
  /** The flash and click that say a capture was taken. Defaults to the saved settings. */
  feedback?: (() => void) | undefined;
}

/**
 * Captures the desktop display or active window and attaches the resulting screenshot
 * directly into the composer draft for the target thread.
 */
export async function captureDesktopToComposer(
  threadId: string,
  deps: DesktopCaptureDependencies = {},
  options?: DesktopCaptureOptions,
): Promise<DesktopCaptureResult | null> {
  const captureScreen =
    deps.captureScreen ??
    (typeof window !== "undefined" ? window.desktopBridge?.captureDesktopScreen : undefined);
  if (!captureScreen) {
    throw new Error("Desktop capture is only available when running in the native desktop app.");
  }

  const id = ThreadId.makeUnsafe(threadId);
  const environmentId = deps.environmentId;
  const draftThreadId = environmentId ? scopedComposerThreadId(environmentId, id) : id;
  // Pin both presence and absence before capture. A different question cannot claim the result.
  const questionTarget = deps.addImage ? undefined : getQuestionScreenshotTarget(draftThreadId);
  try {
    const result = await captureScreen(options);
    const file = dataUrlToFile(result.dataUrl, result.name, result.mimeType);

    const attachedToQuestion =
      questionTarget !== undefined &&
      questionTarget === getQuestionScreenshotTarget(draftThreadId) &&
      questionTarget(file);
    if (!attachedToQuestion) {
      const actions = environmentId
        ? createScopedComposerDraftActions(environmentId)
        : composerDraftActions;
      const image: ComposerImageAttachment = {
        type: "image",
        id: result.id,
        name: result.name,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        previewUrl: result.dataUrl,
        file,
      };
      if (deps.addImage) deps.addImage(threadId, image);
      else actions.addImage(id, image);
    }

    (deps.feedback ?? defaultSnapShotFeedback)();

    const showToast = deps.showToast ?? ((t) => toastManager.add(t));
    showToast({
      type: "success",
      title: "Screenshot attached",
      description: attachedToQuestion
        ? "Added capture to the current answer."
        : "Added capture to composer.",
    });

    if (deps.focusComposer) {
      deps.focusComposer();
    } else if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("tabs:focus-composer"));
    }

    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to capture screen.";
    const showToast = deps.showToast ?? ((t) => toastManager.add(t));
    showToast({
      type: "error",
      title: "Capture failed",
      description: message,
    });
    throw error;
  }
}
