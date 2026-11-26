import {
  ChatAttachmentId,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type AttachmentCreateUploadUrlInput,
  type NativeApi,
  type UserInputAttachments,
} from "@tabs/contracts";
import { create } from "zustand";

type DraftFile = AttachmentCreateUploadUrlInput & {
  readonly type: "image" | "file";
  readonly id: string;
  readonly file: File;
};
export type QuestionAttachmentDraft = Readonly<Record<string, readonly DraftFile[]>>;
export const emptyQuestionAttachmentDraft: QuestionAttachmentDraft = {};

export function filesForQuestion(
  draft: QuestionAttachmentDraft,
  questionId: string,
): readonly DraftFile[] {
  return Object.hasOwn(draft, questionId) ? (draft[questionId] ?? []) : [];
}

export const useQuestionAttachmentDrafts = create<
  Record<string, Readonly<Record<string, QuestionAttachmentDraft>>>
>(() => ({}));

export function updateQuestionAttachments(
  scope: string,
  requestId: string,
  update: (draft: QuestionAttachmentDraft) => QuestionAttachmentDraft,
): void {
  useQuestionAttachmentDrafts.setState((state) => ({
    [scope]: {
      ...state[scope],
      [requestId]: update(state[scope]?.[requestId] ?? emptyQuestionAttachmentDraft),
    },
  }));
}

export function pruneQuestionAttachments(scope: string, pending: ReadonlySet<string>): void {
  const state = useQuestionAttachmentDrafts.getState();
  const requests = state[scope];
  if (!requests || Object.keys(requests).every((id) => pending.has(id))) return;
  const next = { ...state };
  const retained = Object.entries(requests).filter(([id]) => pending.has(id));
  if (retained.length) next[scope] = Object.fromEntries(retained);
  else delete next[scope];
  useQuestionAttachmentDrafts.setState(next, true);
}

export function addQuestionAttachments(
  draft: QuestionAttachmentDraft,
  questionId: string,
  files: readonly File[],
): { draft: QuestionAttachmentDraft; error: string | null } {
  const existing = Object.values(draft).flat();
  const accepted: DraftFile[] = [];
  let error: string | null = null;
  for (const file of files) {
    const name = file.name.trim().slice(0, 255) || "attachment";
    const mimeType = file.type.toLowerCase();
    const image = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find((type) => type === mimeType);
    const sizeBytes = file.size;
    if (
      sizeBytes === 0 ||
      sizeBytes > (image ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES)
    ) {
      error = `“${name}” is empty or exceeds the attachment size limit.`;
      continue;
    }
    const attachment = image
      ? { type: "image" as const, mimeType: image, name, sizeBytes }
      : {
          type: "file" as const,
          mimeType: mimeType || "application/octet-stream",
          name,
          sizeBytes,
        };
    const limit = getProviderAttachmentLimitError([...existing, ...accepted, attachment]);
    if (limit) {
      error = limit;
      continue;
    }
    accepted.push({ ...attachment, id: crypto.randomUUID(), file });
  }
  return {
    draft: accepted.length
      ? { ...draft, [questionId]: [...filesForQuestion(draft, questionId), ...accepted] }
      : draft,
    error,
  };
}

export async function uploadQuestionAttachments(
  assets: NativeApi["assets"],
  questionIds: readonly string[],
  draft: QuestionAttachmentDraft,
): Promise<{ attachmentsByQuestionId: UserInputAttachments; release: () => Promise<void> }> {
  const uploadedIds: string[] = [];
  const release = async () => {
    await Promise.allSettled(
      uploadedIds.map((attachmentId) => assets.deletePendingAttachment({ attachmentId })),
    );
  };
  try {
    const attachments = new Map<string, UserInputAttachments[string]>();
    // A bounded, sequential upload keeps a large file from competing with other answers.
    for (const questionId of questionIds) {
      const result = [];
      for (const { file, id: _id, ...input } of filesForQuestion(draft, questionId)) {
        const upload = await assets.createAttachmentUploadUrl(input);
        uploadedIds.push(upload.attachmentId);
        const response = await fetch(upload.relativeUrl, {
          method: "POST",
          body: file,
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.timeout(120_000),
        });
        if (!response.ok) throw new Error(`Could not upload “${input.name}” (${response.status}).`);
        result.push({ ...input, id: ChatAttachmentId.make(upload.attachmentId) });
      }
      if (result.length) attachments.set(questionId, result);
    }
    return { attachmentsByQuestionId: Object.fromEntries(attachments), release };
  } catch (error) {
    await release();
    throw error;
  }
}
