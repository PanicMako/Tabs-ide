import { useAtomValue } from "@effect/atom-react";
import { Atom } from "@tabs/client-runtime/state";
import type { ModelRetry } from "@tabs/client-runtime/state/multiple-model-send";
import type { ModelSelection, ModelSlug, ProviderOptionSelection } from "@tabs/contracts";
import { appAtomRegistry } from "../../state/atomRegistry";
import type { ThreadId } from "@tabs/contracts";
import { useComposerDraftStore, type ComposerThreadDraftState } from "../../composerDraftStore";
import type { ProviderPickerKind } from "../../session-logic";

export interface MultipleModelPickerProps {
  readonly multipleModels?: readonly ModelSelection[];
  readonly onToggleModel?: (
    provider: ProviderPickerKind,
    slug: ModelSlug,
    options?: readonly ProviderOptionSelection[],
  ) => void;
}

export interface MultipleModelDraft {
  readonly selections: readonly ModelSelection[];
  readonly retries: readonly ModelRetry[];
  readonly busy: boolean;
}

// Transient, scoped like the rest of the draft. Never persist prompt-bearing retry keys to settings.
const drafts = Atom.make<ReadonlyMap<string, MultipleModelDraft>>(new Map()).pipe(Atom.keepAlive);
export function setMultipleModelDraft(scope: string, draft?: MultipleModelDraft) {
  const next = new Map(appAtomRegistry.get(drafts));
  if (draft) next.set(scope, draft);
  else next.delete(scope);
  appAtomRegistry.set(drafts, next);
}

export function readMultipleModelDraft(scope: string) {
  return appAtomRegistry.get(drafts).get(scope);
}

export function useMultipleModelDraft(scope: string) {
  return useAtomValue(drafts).get(scope);
}

// Persisting attachment bytes and discovery updates can replace the draft object mid-flight.
// Compare only what the author can edit, including context chips and attachment identity.
export function sameDraftContent(
  a: ComposerThreadDraftState | undefined,
  b: ComposerThreadDraftState | undefined,
) {
  if (!a || !b) return a === b;
  return (
    a.prompt === b.prompt &&
    a.images === b.images &&
    a.files === b.files &&
    a.terminalContexts === b.terminalContexts &&
    a.previewAnnotations === b.previewAnnotations &&
    a.reviewComments === b.reviewComments
  );
}

interface Recovery {
  readonly snapshot: ComposerThreadDraftState;
  readonly retry: MultipleModelDraft;
  readonly release: () => void;
}

// The desktop notification overlay expires its actions. Keep recovery in the draft itself.
const recoveryAtom = Atom.make<ReadonlyMap<ThreadId, Recovery>>(new Map()).pipe(Atom.keepAlive);

export function dismissModelDraftRestore(key: ThreadId) {
  const next = new Map(appAtomRegistry.get(recoveryAtom));
  next.get(key)?.release();
  next.delete(key);
  appAtomRegistry.set(recoveryAtom, next);
}

export function offerModelDraftRestore(
  key: ThreadId,
  snapshot: ComposerThreadDraftState,
  retry: MultipleModelDraft,
) {
  if (!useComposerDraftStore.getState().getDraftThread(key)) return;
  const next = new Map(appAtomRegistry.get(recoveryAtom));
  next.get(key)?.release();
  const release = useComposerDraftStore.subscribe((state) => {
    if (!state.draftThreadsByThreadId[key]) dismissModelDraftRestore(key);
  });
  next.set(key, { snapshot, retry, release });
  appAtomRegistry.set(recoveryAtom, next);
}

export function useModelDraftRestore(key: ThreadId) {
  return useAtomValue(recoveryAtom).has(key);
}

export function restoreModelDraft(scope: string, key: ThreadId) {
  const recovery = appAtomRegistry.get(recoveryAtom).get(key);
  const store = useComposerDraftStore.getState();
  const current = store.draftsByThreadId[key];
  if (
    !recovery ||
    !store.getDraftThread(key) ||
    readMultipleModelDraft(scope) ||
    (current &&
      (current.prompt ||
        current.images.length ||
        current.files.length ||
        current.terminalContexts.length ||
        current.previewAnnotations.length ||
        current.reviewComments.length))
  )
    return;
  const { snapshot, retry } = recovery;
  store.setPrompt(key, snapshot.prompt);
  if (snapshot.images.length)
    store.addImages(
      key,
      snapshot.images.map((image) => ({ ...image, previewUrl: URL.createObjectURL(image.file) })),
    );
  if (snapshot.files.length) store.addFiles(key, snapshot.files);
  store.setTerminalContexts(key, snapshot.terminalContexts);
  for (const note of snapshot.previewAnnotations) store.addPreviewAnnotation(key, note);
  for (const note of snapshot.reviewComments) store.addReviewComment(key, note);
  setMultipleModelDraft(scope, retry);
  dismissModelDraftRestore(key);
}
