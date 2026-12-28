import type {
  EnvironmentId,
  ProjectId,
  ThreadHandoffAdoptInput,
  ThreadHandoffCancelInput,
  ThreadHandoffLiveSnapshot,
  ThreadHandoffOptionsResult,
  ThreadHandoffStartInput,
  ThreadHandoffState,
  ThreadLinkOrigin,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import { Atom } from "@tabs/client-runtime/state";

import { appAtomRegistry } from "./atomRegistry";

export { subscribeMovedThreadDrafts } from "@tabs/client-runtime/state/thread-handoff";

export function resolveThreadHandoffSnapshot(
  snapshot: ThreadHandoffLiveSnapshot | null,
  fallback: ThreadHandoffState | null | undefined,
): ThreadHandoffState | null {
  return snapshot === null ? (fallback ?? null) : snapshot.handoff;
}

export function resolveThreadLinkOriginSnapshot(
  snapshot: ThreadHandoffLiveSnapshot | null,
  fallback: ThreadLinkOrigin | null | undefined,
): ThreadLinkOrigin | null | undefined {
  return snapshot === null ? fallback : snapshot.linkOrigin;
}

export interface ScopedThreadHandoffSnapshot {
  readonly scopeKey: string;
  readonly snapshot: ThreadHandoffLiveSnapshot;
}

export function resolveScopedThreadHandoffSnapshot(
  live: ScopedThreadHandoffSnapshot | null,
  scopeKey: string,
  threadId: ThreadId | null,
): ThreadHandoffLiveSnapshot | null {
  return live?.scopeKey === scopeKey && live.snapshot.threadId === threadId ? live.snapshot : null;
}

export interface ThreadHandoffDialogTarget {
  readonly threadId: ThreadId;
  readonly sourceEnvironmentId?: EnvironmentId;
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly turnItemId?: TurnItemId;
}

export interface ThreadHandoffApi {
  readonly options: (input: { readonly threadId: ThreadId }) => Promise<ThreadHandoffOptionsResult>;
  readonly start: (input: ThreadHandoffStartInput) => Promise<ThreadHandoffState>;
  readonly cancel: (input: ThreadHandoffCancelInput) => Promise<void>;
  readonly adopt: (input: ThreadHandoffAdoptInput) => Promise<void>;
}

const DEFAULT_API: ThreadHandoffApi = {
  options: async () => {
    throw new Error("Cross-machine thread handoff RPC is not wired in this environment yet.");
  },
  start: async () => {
    throw new Error("Cross-machine thread handoff RPC is not wired in this environment yet.");
  },
  cancel: async () => {
    throw new Error("Cross-machine thread handoff RPC is not wired in this environment yet.");
  },
  adopt: async () => {
    throw new Error("Cross-machine thread handoff RPC is not wired in this environment yet.");
  },
};

const apiByEnvironment = new Map<string, ThreadHandoffApi>();
const GLOBAL_ENV_KEY = "__default__";

export function registerThreadHandoffApi(
  api: ThreadHandoffApi | null,
  environmentId?: EnvironmentId,
): () => void {
  const key = environmentId ?? GLOBAL_ENV_KEY;
  if (api === null) {
    apiByEnvironment.delete(key);
    return () => {};
  }
  apiByEnvironment.set(key, api);
  return () => {
    if (apiByEnvironment.get(key) === api) {
      apiByEnvironment.delete(key);
    }
  };
}

export function getThreadHandoffApi(environmentId?: EnvironmentId): ThreadHandoffApi {
  if (environmentId !== undefined) {
    const specific = apiByEnvironment.get(environmentId);
    if (specific !== undefined) return specific;
  }
  return apiByEnvironment.get(GLOBAL_ENV_KEY) ?? DEFAULT_API;
}

export const threadHandoffDialogAtom = Atom.make<ThreadHandoffDialogTarget | null>(null);

export const dismissedFailedHandoffsAtom = Atom.make<ReadonlyArray<string>>([]);

export function handoffDismissKey(threadId: ThreadId, handoffId: string): string {
  return `${threadId}:${handoffId}`;
}

export function openThreadHandoffDialog(target: ThreadHandoffDialogTarget): void {
  appAtomRegistry.set(threadHandoffDialogAtom, target);
}

export function closeThreadHandoffDialog(): void {
  appAtomRegistry.set(threadHandoffDialogAtom, null);
}

export function dismissFailedThreadHandoff(threadId: ThreadId, handoffId: string): void {
  const key = handoffDismissKey(threadId, handoffId);
  const current = appAtomRegistry.get(dismissedFailedHandoffsAtom);
  if (current.includes(key)) return;
  appAtomRegistry.set(dismissedFailedHandoffsAtom, [...current, key]);
}

export async function fetchThreadHandoffOptions(
  threadId: ThreadId,
  environmentId?: EnvironmentId,
): Promise<ThreadHandoffOptionsResult> {
  return await getThreadHandoffApi(environmentId).options({ threadId });
}

export async function startThreadHandoff(
  input: ThreadHandoffStartInput,
  environmentId?: EnvironmentId,
): Promise<ThreadHandoffState> {
  return await getThreadHandoffApi(environmentId).start(input);
}

export async function cancelThreadHandoff(
  input: ThreadHandoffCancelInput,
  environmentId?: EnvironmentId,
): Promise<void> {
  await getThreadHandoffApi(environmentId).cancel(input);
}

export async function adoptThreadHandoff(
  input: ThreadHandoffAdoptInput,
  environmentId?: EnvironmentId,
): Promise<void> {
  await getThreadHandoffApi(environmentId).adopt(input);
}
