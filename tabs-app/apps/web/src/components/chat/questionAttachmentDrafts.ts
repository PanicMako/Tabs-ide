import {
  ChatAttachmentId,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type AttachmentCreateUploadUrlInput,
  type NativeApi,
  type OrchestrationV2RuntimeRequest,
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

interface SavedQuestionAttachments {
  readonly requests: Readonly<Record<string, QuestionAttachmentDraft>>;
  readonly recovered: readonly DraftFile[];
}

interface QuestionAttachmentScope extends SavedQuestionAttachments {
  readonly restored: boolean;
  readonly writable: boolean;
}

const emptyScope: SavedQuestionAttachments = { requests: {}, recovered: [] };
const storeName = "attachments";
let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("tabs-question-attachment-drafts", 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Question attachment storage is blocked."));
    };
  }).catch((error: unknown) => {
    database = undefined;
    throw error;
  });
  return database;
}

export const useQuestionAttachmentDrafts = create<Record<string, QuestionAttachmentScope>>(
  () => ({}),
);
const loadingScopes = new Map<string, Promise<void>>();

type QuestionScreenshotTarget = (file: File) => boolean;
const questionScreenshotTargets = new Map<string, QuestionScreenshotTarget>();

export function getQuestionScreenshotTarget(draftThreadId: string) {
  return questionScreenshotTargets.get(draftThreadId);
}

export function trackQuestionScreenshotTarget(
  draftThreadId: string,
  target: QuestionScreenshotTarget,
): () => void {
  questionScreenshotTargets.set(draftThreadId, target);
  return () => {
    if (questionScreenshotTargets.get(draftThreadId) === target) {
      questionScreenshotTargets.delete(draftThreadId);
    }
  };
}

export function loadQuestionAttachments(scope: string): Promise<void> {
  if (useQuestionAttachmentDrafts.getState()[scope]) return Promise.resolve();
  if (typeof indexedDB === "undefined") {
    useQuestionAttachmentDrafts.setState({
      [scope]: { ...emptyScope, restored: false, writable: false },
    });
    return Promise.resolve();
  }
  const inFlight = loadingScopes.get(scope);
  if (inFlight) return inFlight;

  const load = (async () => {
    let saved: SavedQuestionAttachments = emptyScope;
    let writable = false;
    try {
      const db = await openDatabase();
      saved = await new Promise<SavedQuestionAttachments>((resolve, reject) => {
        const request = db.transaction(storeName).objectStore(storeName).get(scope);
        request.onsuccess = () => resolve(request.result ?? emptyScope);
        request.onerror = () => reject(request.error);
      });
      writable = true;
    } catch (error) {
      console.warn("Could not read saved question attachments.", error);
    }
    useQuestionAttachmentDrafts.setState({ [scope]: { ...saved, restored: false, writable } });
  })().finally(() => loadingScopes.delete(scope));
  loadingScopes.set(scope, load);
  return load;
}

function writeQuestionAttachments(scope: string, state: QuestionAttachmentScope): void {
  // A failed read must never replace a draft that is still on disk.
  if (!state.writable) return;
  void openDatabase()
    .then((db) => {
      const transaction = db.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      const { requests, recovered } = state;
      if (Object.keys(requests).length > 0 || recovered.length > 0) {
        store.put({ requests, recovered }, scope);
      } else {
        store.delete(scope);
      }
      transaction.onabort = () =>
        console.warn("Could not save question attachments.", transaction.error);
    })
    .catch((error: unknown) => console.warn("Could not save question attachments.", error));
}

export function updateQuestionAttachments(
  scope: string,
  requestId: string,
  update: (draft: QuestionAttachmentDraft) => QuestionAttachmentDraft,
): void {
  const current = useQuestionAttachmentDrafts.getState()[scope];
  if (!current) return;
  const previous = Object.hasOwn(current.requests, requestId)
    ? current.requests[requestId]!
    : emptyQuestionAttachmentDraft;
  const draft = update(previous);
  if (draft === previous) return;
  const requests = { ...current.requests, [requestId]: draft };
  if (Object.values(draft).every((files) => files.length === 0)) delete requests[requestId];
  const next = { ...current, requests };
  useQuestionAttachmentDrafts.setState({ [scope]: next });
  writeQuestionAttachments(scope, next);
}

export function reconcileQuestionAttachments(
  scope: string,
  runtimeRequests: readonly OrchestrationV2RuntimeRequest[],
  addToComposer: (files: readonly DraftFile[]) => void,
): void {
  const current = useQuestionAttachmentDrafts.getState()[scope];
  if (!current) return;
  const requests = { ...current.requests };
  const returned: DraftFile[] = [];
  let changed = false;
  // Bounded thread snapshots can omit older requests. Only consume drafts with a known outcome.
  for (const { id, kind, status } of runtimeRequests) {
    if (kind !== "user_input" || status === "pending" || !Object.hasOwn(requests, id)) continue;
    if (status === "cancelled" || status === "expired") {
      returned.push(...Object.values(requests[id] ?? emptyQuestionAttachmentDraft).flat());
    }
    delete requests[id];
    changed = true;
  }
  if (current.restored && !changed) return;

  const recovered = [...current.recovered, ...returned];
  const next = { ...current, requests, recovered, restored: true };
  addToComposer(current.restored ? returned : recovered);
  useQuestionAttachmentDrafts.setState({ [scope]: next });
  if (changed) writeQuestionAttachments(scope, next);
}

export function retainRecoveredQuestionAttachments(
  scope: string,
  composerAttachmentIds: ReadonlySet<string>,
): void {
  const current = useQuestionAttachmentDrafts.getState()[scope];
  if (!current?.restored) return;
  const recovered = current.recovered.filter(({ id }) => composerAttachmentIds.has(id));
  if (recovered.length === current.recovered.length) return;
  const next = { ...current, recovered };
  useQuestionAttachmentDrafts.setState({ [scope]: next });
  writeQuestionAttachments(scope, next);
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

export function replaceQuestionAttachment(
  draft: QuestionAttachmentDraft,
  questionId: string,
  attachmentId: string,
  file: File,
): { draft: QuestionAttachmentDraft; error: string | null } {
  const files = filesForQuestion(draft, questionId);
  if (!files.some(({ id }) => id === attachmentId)) return { draft, error: null };
  const remaining = files.filter(({ id }) => id !== attachmentId);
  const replacement = addQuestionAttachments({ ...draft, [questionId]: remaining }, questionId, [
    file,
  ]);
  if (replacement.error) return { draft, error: replacement.error };
  const nextFile = filesForQuestion(replacement.draft, questionId).at(-1)!;
  return {
    draft: {
      ...draft,
      [questionId]: files.map((entry) =>
        entry.id === attachmentId ? { ...nextFile, id: attachmentId } : entry,
      ),
    },
    error: null,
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
