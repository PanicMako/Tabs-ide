import {
  APPLE_SPEECH_MAX_LOCALE_LENGTH,
  APPLE_SPEECH_MAX_PCM_BYTES,
  APPLE_SPEECH_MAX_REQUEST_ID_LENGTH,
  type DesktopAppleSpeechResult,
  type DesktopAppleSpeechStatus,
} from "@tabs/contracts";
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import type { AppleSpeechManager } from "../speech/AppleSpeech";
import {
  APPLE_SPEECH_AVAILABLE_CHANNEL,
  APPLE_SPEECH_CANCEL_CHANNEL,
  APPLE_SPEECH_PREPARE_CHANNEL,
  APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL,
  APPLE_SPEECH_STATUS_CHANNEL,
  APPLE_SPEECH_TRANSCRIBE_CHANNEL,
} from "./appleSpeechChannels";

export interface RegisterAppleSpeechIpcInput {
  readonly ipcMain: Pick<IpcMain, "removeHandler">;
  readonly handleTabsIpc: (
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ) => void;
  readonly manager: AppleSpeechManager;
}

const watchedSenders = new WeakSet<WebContents>();

function trackSenderLifecycle(sender: WebContents, manager: AppleSpeechManager): void {
  if (watchedSenders.has(sender)) return;
  watchedSenders.add(sender);
  const senderId = sender.id;
  const cancelSenderRequests = () => {
    manager.cancelBySender(senderId);
  };
  sender.once("destroyed", cancelSenderRequests);
  sender.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) cancelSenderRequests();
  });
}

function parsePreparePayload(raw: unknown): { locale: string; requestId?: string } {
  if (typeof raw === "string") {
    if (raw.trim().length === 0 || raw.trim().length > APPLE_SPEECH_MAX_LOCALE_LENGTH) {
      throw new Error("Invalid Apple Speech locale.");
    }
    return { locale: raw };
  }
  if (typeof raw === "object" && raw !== null) {
    const candidate = raw as { locale?: unknown; requestId?: unknown };
    if (
      typeof candidate.locale !== "string" ||
      candidate.locale.trim().length === 0 ||
      candidate.locale.trim().length > APPLE_SPEECH_MAX_LOCALE_LENGTH
    ) {
      throw new Error("Invalid Apple Speech locale.");
    }
    if (
      candidate.requestId !== undefined &&
      (typeof candidate.requestId !== "string" ||
        candidate.requestId.trim().length === 0 ||
        candidate.requestId.trim().length > APPLE_SPEECH_MAX_REQUEST_ID_LENGTH)
    ) {
      throw new Error("Invalid Apple Speech requestId.");
    }
    return candidate.requestId === undefined
      ? { locale: candidate.locale }
      : { locale: candidate.locale, requestId: candidate.requestId };
  }
  throw new Error("Invalid Apple Speech prepare payload.");
}

function parseTranscribePayload(raw: unknown): {
  locale: string;
  pcm: Uint8Array;
  requestId?: string;
} {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid Apple Speech transcribe payload.");
  }
  const candidate = raw as { locale?: unknown; pcm?: unknown; requestId?: unknown };
  if (
    typeof candidate.locale !== "string" ||
    candidate.locale.trim().length === 0 ||
    candidate.locale.trim().length > APPLE_SPEECH_MAX_LOCALE_LENGTH
  ) {
    throw new Error("Invalid Apple Speech locale.");
  }
  if (
    candidate.requestId !== undefined &&
    (typeof candidate.requestId !== "string" ||
      candidate.requestId.trim().length === 0 ||
      candidate.requestId.trim().length > APPLE_SPEECH_MAX_REQUEST_ID_LENGTH)
  ) {
    throw new Error("Invalid Apple Speech requestId.");
  }
  if (!(candidate.pcm instanceof Uint8Array)) {
    throw new Error("Invalid Apple Speech PCM buffer.");
  }
  if (
    candidate.pcm.byteLength === 0 ||
    candidate.pcm.byteLength > APPLE_SPEECH_MAX_PCM_BYTES ||
    candidate.pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0
  ) {
    throw new Error("Apple Speech PCM payload is empty, misaligned, or exceeds 5 minutes.");
  }
  return candidate.requestId === undefined
    ? { locale: candidate.locale, pcm: candidate.pcm }
    : { locale: candidate.locale, pcm: candidate.pcm, requestId: candidate.requestId };
}

function parseCancelPayload(raw: unknown): string {
  if (
    typeof raw !== "string" ||
    raw.trim().length === 0 ||
    raw.trim().length > APPLE_SPEECH_MAX_REQUEST_ID_LENGTH
  ) {
    throw new Error("Invalid Apple Speech requestId.");
  }
  return raw;
}

export function registerAppleSpeechIpcHandlers({
  ipcMain,
  handleTabsIpc,
  manager,
}: RegisterAppleSpeechIpcInput): void {
  const channels = [
    APPLE_SPEECH_STATUS_CHANNEL,
    APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL,
    APPLE_SPEECH_AVAILABLE_CHANNEL,
    APPLE_SPEECH_PREPARE_CHANNEL,
    APPLE_SPEECH_TRANSCRIBE_CHANNEL,
    APPLE_SPEECH_CANCEL_CHANNEL,
  ];
  for (const channel of channels) {
    ipcMain.removeHandler(channel);
  }

  handleTabsIpc(
    APPLE_SPEECH_STATUS_CHANNEL,
    async (): Promise<DesktopAppleSpeechStatus> => manager.getStatus(),
  );

  handleTabsIpc(
    APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL,
    async (): Promise<boolean> => manager.requestMicrophonePermission(),
  );

  handleTabsIpc(
    APPLE_SPEECH_AVAILABLE_CHANNEL,
    async (): Promise<readonly string[]> => manager.supportedLocales(),
  );

  handleTabsIpc(
    APPLE_SPEECH_PREPARE_CHANNEL,
    async (event, rawPayload: unknown): Promise<DesktopAppleSpeechResult> => {
      const { locale, requestId } = parsePreparePayload(rawPayload);
      trackSenderLifecycle(event.sender, manager);
      return manager.prepare(locale, {
        ...(requestId === undefined ? {} : { requestId }),
        senderId: event.sender.id,
      });
    },
  );

  handleTabsIpc(
    APPLE_SPEECH_TRANSCRIBE_CHANNEL,
    async (event, rawPayload: unknown): Promise<DesktopAppleSpeechResult> => {
      const { locale, pcm, requestId } = parseTranscribePayload(rawPayload);
      trackSenderLifecycle(event.sender, manager);
      return manager.transcribe({
        locale,
        pcm,
        ...(requestId === undefined ? {} : { requestId }),
        senderId: event.sender.id,
      });
    },
  );

  handleTabsIpc(APPLE_SPEECH_CANCEL_CHANNEL, async (event, rawRequestId: unknown) => {
    const requestId = parseCancelPayload(rawRequestId);
    return manager.cancel(requestId, event.sender.id);
  });
}
