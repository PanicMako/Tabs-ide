import type { RuntimeAction, RuntimeSnapshot } from "./runtimeResponse.ts";

export function verificationState(
  action: RuntimeAction | undefined,
  unchanged?: boolean,
): "verified" | "unchanged" | "unverified" {
  if (action?.verification?.state === "verified") return "verified";
  return unchanged ? "unchanged" : "unverified";
}

export function sameWindowLayout(before: RuntimeSnapshot, after: RuntimeSnapshot) {
  return (
    before.display === after.display &&
    before.scale === after.scale &&
    before.app.pid === after.app.pid &&
    before.window.key === after.window.key &&
    before.window.title === after.window.title &&
    before.window.frame.x === after.window.frame.x &&
    before.window.frame.y === after.window.frame.y &&
    before.window.frame.width === after.window.frame.width &&
    before.window.frame.height === after.window.frame.height
  );
}

export function sameObservation(before: RuntimeSnapshot, after: RuntimeSnapshot) {
  // Equal partial reads say nothing about controls that could not be read.
  // Undefined preserves the distinction between a change and no comparison.
  if (before.truncated || after.truncated) return undefined;
  return (
    sameWindowLayout(before, after) &&
    before.treeText === after.treeText &&
    before.focusedElementIndex === after.focusedElementIndex &&
    before.elements?.length === after.elements?.length &&
    (before.elements?.every((token, index) => token === after.elements?.[index]) ?? true)
  );
}

/**
 * One line telling the agent whether an action's effect was confirmed. A write that the runtime
 * read back is verified; everything else is unverified, and an accessibility call that left the
 * tree untouched is flagged as a probable no-op. An unverified action must never be reported as
 * success.
 */
export function describeVerification(action: RuntimeAction, treeUnchanged?: boolean): string {
  if (action.verification) {
    return `${action.verification.state}: ${action.verification.detail}`;
  }
  if (treeUnchanged === undefined) {
    return "unverified: there is no comparable observation. Check the result before taking another action. Do not repeat the input blindly.";
  }
  if (treeUnchanged) {
    return action.path === "accessibility"
      ? "unverified (suspected no-op): the accessibility tree did not change. The app may still be working. Use computer_wait or inspect the window before considering another action."
      : "unverified (no visible change): the input was sent but the window tree did not change. It may be asynchronous; use computer_wait or take a snapshot.";
  }
  return action.path === "accessibility"
    ? "unverified (action unasserted): the tree changed, but nothing confirms it was this action's effect."
    : "unverified (synthetic input): the tree changed, but synthetic input cannot be confirmed.";
}
