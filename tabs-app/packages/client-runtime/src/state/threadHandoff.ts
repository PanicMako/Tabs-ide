import type { EnvironmentId, ThreadHandoffState, ThreadId } from "@tabs/contracts";
import { Atom, type AtomRegistry } from "@tabs/client-runtime/state";
import {
  isMovedThreadId,
  linkOriginIsFenced,
  threadAwaitsAdoption,
  threadCanStartHandoff,
  threadHandoffClosesComposer,
} from "@tabs/shared/threadHandoff";

export {
  isMovedThreadId,
  linkOriginIsFenced,
  threadAwaitsAdoption,
  threadCanStartHandoff,
  threadHandoffClosesComposer,
};

export interface ScopedThreadRefLike {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface MovedThreadDraftSnapshot {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly handoff: ThreadHandoffState | null | undefined;
}

/**
 * Takes unsent drafts along when their thread moves to another machine. The thread continues
 * under a new key there and the copy left behind redirects to it, so a draft that stayed could
 * not be reached. A machine the user switched off is not followed, so its draft stays too.
 */
export function subscribeMovedThreadDrafts(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  /** Keys of drafts holding something the user wrote (`<environmentId>:<threadId>`). */
  readonly draftKeysAtom: Atom.Atom<ReadonlyArray<string>>;
  readonly parseDraftKey: (key: string) => ScopedThreadRefLike | null;
  readonly formatDraftKey: (ref: ScopedThreadRefLike) => string;
  readonly threadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRefLike>>;
  readonly threadHandoffAtom: (
    ref: ScopedThreadRefLike,
  ) => Atom.Atom<ThreadHandoffState | null | undefined>;
  readonly isEnvironmentTurnedOff: (environmentId: EnvironmentId) => boolean;
  /** Leaves both drafts alone when `to` already has one of its own. */
  readonly move: (from: ScopedThreadRefLike, to: ScopedThreadRefLike) => void;
}): () => void {
  const threadKeysAtom = Atom.map(
    input.threadRefsAtom,
    (refs) => new Set(refs.map((ref) => input.formatDraftKey(ref))),
  );
  const movesAtom = Atom.make((get) => {
    const threadKeys = get(threadKeysAtom);
    const moves: Array<readonly [ScopedThreadRefLike, ScopedThreadRefLike]> = [];
    for (const key of get(input.draftKeysAtom)) {
      const ref = input.parseDraftKey(key);
      if (!ref || !threadKeys.has(key)) continue;
      const handoff = get(input.threadHandoffAtom(ref));
      if (handoff?.state !== "departed" || input.isEnvironmentTurnedOff(handoff.environmentId)) {
        continue;
      }
      moves.push([ref, { environmentId: handoff.environmentId, threadId: handoff.threadId }]);
    }
    return moves;
  });
  return input.registry.subscribe(
    movesAtom,
    (moves) => {
      for (const [from, to] of moves) input.move(from, to);
    },
    { immediate: true },
  );
}
