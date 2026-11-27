import type * as Effect from "effect/Effect";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";

/** Serializes project creation and root changes against promotion of a Scratch folder. */
export const withProjectWorkspaceLock = <A, E, R>(
  root: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => withWorkspaceLease(`project-root:${root}`, effect);
