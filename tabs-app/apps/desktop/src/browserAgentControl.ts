import { randomUUID } from "node:crypto";
import { BROWSER_DEMONSTRATION_CHANGES } from "@tabs/contracts";
import type {
  DesktopBrowserDemonstrationReceipt,
  DesktopBrowserHostControlInput,
  DesktopBridge,
} from "@tabs/contracts";
import type { BrowserHostManager } from "./browserHostManager";
import { appendBounded, withTimeout, type BrowserSession } from "./browserHostSupport";
import {
  demonstrateControlScript,
  grantedPageAddress,
  matchesPageScope,
  readBrowserDemonstrationScript,
} from "./browserPageGrant";

export function takeControl(
  this: BrowserHostManager,
  input: DesktopBrowserHostControlInput & { demonstrate?: boolean },
): void {
  const session = this.sessions.get(this.sessionKey(input.projectId, input.sessionId));
  if (!session) return;
  session.controlEpoch = (session.controlEpoch ?? 0) + 1;
  this.revokeScreenshotAttempts(session);
  session.controller = "human";
  session.humanControlLocked = true;
  session.workflowSubmission = undefined;
  session.partnerCenterStatus = undefined;
  session.figmaCanvasReview = undefined;
  session.quickAction?.revoke();
  session.userRetained = true;
  this.clearHumanControlTimer(session);
  session.demonstration = undefined;
  session.returningDemonstration = undefined;
  const grant = session.pageGrant;
  const contents = session.view.webContents;
  if (
    input.demonstrate &&
    grant &&
    grant.taskId === session.assignedTaskId &&
    grant.partition === session.partition &&
    matchesPageScope(grant, contents.getURL())
  ) {
    const step: NonNullable<BrowserSession["demonstration"]> = {
      grant,
      token: randomUUID(),
      before: grantedPageAddress(contents.getURL()),
    };
    session.demonstration = step;
    void contents
      .executeJavaScriptInIsolatedWorld(999, [
        { code: demonstrateControlScript(contents.getURL(), step.token) },
      ])
      .then((observed: unknown) => {
        if (
          session.demonstration !== step ||
          session.pageGrant !== grant ||
          session.controller !== "human" ||
          !observed ||
          typeof observed !== "object"
        )
          return;
        const target = observed as Record<string, unknown>;
        const parts = [target.role, target.label, target.context, target.identifier].filter(
          (part): part is string =>
            typeof part === "string" && part.length > 0 && part.length <= 100,
        );
        if (!parts.length) return;
        step.control = parts.join(" · ");
        this.emitState(session);
      })
      .catch(() => undefined);
  }
  this.emitState(session);
}

export async function resumeAgent(
  this: BrowserHostManager,
  input: Parameters<NonNullable<DesktopBridge["resumeBrowserAgent"]>>[0],
): Promise<DesktopBrowserDemonstrationReceipt | void> {
  const session = this.sessions.get(this.sessionKey(input.projectId, input.sessionId));
  const expected = input.expectedGeneration;
  const handoffChanged = "The tab changed while returning control. Check the page and try again.";
  if (expected) {
    const grant = session?.pageGrant;
    const contents = session?.view.webContents;
    if (
      !session ||
      !grant ||
      !contents ||
      session.instanceId !== expected.instanceId ||
      session.controlEpoch !== expected.controlEpoch ||
      session.controller !== "human" ||
      !input.taskId ||
      session.assignedTaskId !== input.taskId ||
      grant.taskId !== input.taskId ||
      grant.partition !== session.partition ||
      contents.isDestroyed() ||
      contents.isCrashed() ||
      !matchesPageScope(grant, contents.getURL())
    )
      throw new Error(handoffChanged);
  }
  if (!session) return;
  if (input.taskId && session.assignedTaskId && session.assignedTaskId !== input.taskId) {
    throw new Error(`Cannot resume tab assigned to task "${session.assignedTaskId}".`);
  }
  const step = session.demonstration;
  if (session.returningDemonstration) throw new Error("The browser is already returning control.");
  let demonstrationId: string | undefined;
  if (step && step.grant === session.pageGrant && step.grant.taskId === input.taskId) {
    const contents = session.view.webContents;
    const url = contents.getURL();
    const { controlEpoch, pageRevision } = session;
    const meaning = input.meaning?.trim().slice(0, 320);
    if (
      (step.control || meaning) &&
      step.grant.partition === session.partition &&
      matchesPageScope(step.grant, url)
    ) {
      let changes: unknown;
      if (step.control) {
        session.returningDemonstration = step.token;
        try {
          changes = await withTimeout(
            contents.executeJavaScriptInIsolatedWorld(999, [
              {
                code: readBrowserDemonstrationScript(url, step.token),
              },
            ]),
            2_000,
            "The browser could not finish checking the demonstration.",
          );
        } catch {
          // The page may have navigated or no longer expose the demonstrated control.
        } finally {
          if (session.returningDemonstration === step.token)
            session.returningDemonstration = undefined;
        }
        if (
          this.sessions.get(session.key) !== session ||
          session.demonstration !== step ||
          session.pageGrant !== step.grant ||
          session.view.webContents !== contents ||
          contents.isDestroyed() ||
          contents.getURL() !== url ||
          session.controlEpoch !== controlEpoch ||
          session.pageRevision !== pageRevision ||
          (expected &&
            (session.instanceId !== expected.instanceId ||
              session.controller !== "human" ||
              contents.isCrashed()))
        )
          throw new Error(handoffChanged);
      }
      const observedChanges = Array.isArray(changes)
        ? BROWSER_DEMONSTRATION_CHANGES.filter((change) => changes.includes(change))
        : [];
      const after = grantedPageAddress(url);
      const action = [
        "User demonstration",
        step.control,
        meaning,
        step.before,
        after !== step.before ? after : undefined,
      ]
        .filter(Boolean)
        .join(" · ");
      const now = new Date().toISOString();
      const id = randomUUID();
      appendBounded(session.actionTimeline, {
        id,
        action,
        ...(observedChanges.length ? { observedChanges } : {}),
        status: "succeeded",
        startedAt: now,
        completedAt: now,
      });
      if (Array.isArray(changes) && changes.length === observedChanges.length) demonstrationId = id;
    }
  }
  this.returnControlToAgent(session);
  this.emitState(session);
  if (demonstrationId) return { demonstrationId, controlEpoch: session.controlEpoch };
}
