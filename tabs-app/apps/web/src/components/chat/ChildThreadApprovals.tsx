import {
  type EnvironmentId,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadProjection,
  type ProjectId,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type ProviderRequestKind,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ThreadId,
} from "@tabs/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { TriangleAlertIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { environmentApi, getPrimaryEnvironmentId } from "~/connection/environmentApiRegistry";
import { subscribeThreadProjection } from "~/connection/threadProjectionSubscriptions";
import { useT, renderMessageSlot } from "~/i18n/I18nProvider";
import { newCommandId } from "~/lib/utils";
import { appAtomRegistry } from "~/state/atomRegistry";
import { projectScopeAtom } from "~/state/customerProfiles";
import { threadsAtom } from "~/state/threads";
import type { Thread } from "~/types";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface ChildThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
}

export interface ChildApprovalScope {
  allowsEnvironment(environmentId: string | undefined): boolean;
  allows(environmentId: string | undefined, projectId: string): boolean;
}

export interface ChildApprovalRequest {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: ProviderRequestKind;
  readonly createdAt: string;
  readonly detail?: string;
  readonly appName?: string;
  readonly options?: ReadonlyArray<ProviderApprovalOption>;
  readonly responseCapability: OrchestrationV2RuntimeRequest["responseCapability"];
}

export interface ChildApprovalEntry {
  readonly target: ChildThreadTarget;
  readonly approval: ChildApprovalRequest;
}

const DEFAULT_APPROVAL_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "cancel", label: "Cancel turn" },
  { decision: "decline", label: "Decline" },
  { decision: "acceptForSession", label: "Allow for session" },
  { decision: "accept", label: "Approve once" },
];

function scopedThreadKey(environmentId: string, threadId: string): string {
  return JSON.stringify([environmentId, threadId]);
}

function targetKey(target: Pick<ChildThreadTarget, "environmentId" | "threadId">): string {
  return scopedThreadKey(target.environmentId, target.threadId);
}

export function formatApprovalCreatedAt(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  }
  if (DateTime.isDateTime(value)) return DateTime.formatIso(value);
  if (value !== null && typeof value === "object" && "toISOString" in value) {
    const toISOString = (value as { toISOString?: unknown }).toISOString;
    if (typeof toISOString === "function") return String(toISOString.call(value));
  }
  return value === null || value === undefined ? "" : String(value);
}

export function discoverChildThreads(
  threads: ReadonlyArray<Thread>,
  parent: ScopedThreadRef,
  scope?: ChildApprovalScope,
): ChildThreadTarget[] {
  const childrenByParent = new Map<string, ChildThreadTarget[]>();
  for (const thread of threads) {
    const environmentId = thread.environmentId ?? parent.environmentId;
    let parentEnvironmentId: EnvironmentId;
    let parentThreadId: ThreadId;
    if (
      (thread.isSubagent === true || thread.isSideChat === true) &&
      thread.parentThreadId !== null &&
      thread.parentThreadId !== undefined
    ) {
      parentEnvironmentId = environmentId;
      parentThreadId = thread.parentThreadId;
    } else if (thread.delegatedFrom) {
      parentEnvironmentId = thread.delegatedFrom.environmentId;
      parentThreadId = thread.delegatedFrom.threadId;
    } else {
      continue;
    }
    const parentKey = scopedThreadKey(parentEnvironmentId, parentThreadId);
    const target: ChildThreadTarget = {
      environmentId,
      threadId: thread.id,
      projectId: thread.projectId,
      title: thread.title,
    };
    const siblings = childrenByParent.get(parentKey);
    if (siblings) siblings.push(target);
    else childrenByParent.set(parentKey, [target]);
  }

  const rootKey = scopedThreadKey(parent.environmentId, parent.threadId);
  const visited = new Set<string>([rootKey]);
  const pending = [rootKey];
  const result: ChildThreadTarget[] = [];
  for (const parentKey of pending) {
    for (const target of childrenByParent.get(parentKey) ?? []) {
      const key = targetKey(target);
      if (visited.has(key)) continue;
      visited.add(key);
      if (
        scope &&
        (!scope.allowsEnvironment(target.environmentId) ||
          !scope.allows(target.environmentId, target.projectId))
      ) {
        continue;
      }
      result.push(target);
      pending.push(key);
    }
  }
  return result;
}

function approvalItemFor(
  projection: Pick<OrchestrationV2ThreadProjection, "turnItems" | "visibleTurnItems">,
  requestId: RuntimeRequestId,
) {
  const fromTurnItems = projection.turnItems.findLast(
    (candidate) => candidate.type === "approval_request" && candidate.requestId === requestId,
  );
  if (fromTurnItems?.type === "approval_request") return fromTurnItems;
  const fromVisible = projection.visibleTurnItems.findLast(
    (row) => row.item.type === "approval_request" && row.item.requestId === requestId,
  );
  return fromVisible?.item.type === "approval_request" ? fromVisible.item : undefined;
}

export function deriveChildApprovals(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "runtimeRequests" | "turnItems" | "visibleTurnItems"
  >,
): ChildApprovalRequest[] {
  const approvals: ChildApprovalRequest[] = [];
  for (const request of projection.runtimeRequests) {
    if (request.status !== "pending") continue;
    if (
      request.kind === "user_input" ||
      request.kind === "auth_refresh" ||
      request.kind === "dynamic_tool_call"
    ) {
      continue;
    }
    const item = approvalItemFor(projection, request.id);
    approvals.push({
      requestId: request.id,
      requestKind: request.kind,
      createdAt: formatApprovalCreatedAt(request.createdAt),
      ...(item?.prompt ? { detail: item.prompt } : {}),
      ...(item?.appName ? { appName: item.appName } : {}),
      ...(item?.options !== undefined ? { options: item.options } : {}),
      responseCapability: request.responseCapability,
    });
  }
  return approvals;
}

function ChildApprovalCard({
  entry,
  onOpenThread,
  isApprovalLive,
}: {
  entry: ChildApprovalEntry;
  onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  isApprovalLive: (target: ChildThreadTarget, requestId: RuntimeRequestId) => boolean;
}) {
  const t = useT();
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const { target, approval } = entry;
  const live = approval.responseCapability.type === "live";

  const respond = async (decision: ProviderApprovalDecision) => {
    const requestId = approval.requestId;
    if (!live || inFlight.current) return;
    if (!isApprovalLive(target, requestId)) return;
    if (!isCurrentScopeAllowed(target) || !isThreadStillAvailable(target)) return;
    inFlight.current = true;
    setResponding(true);
    setError(null);
    try {
      const api = await environmentApi(target.environmentId);
      if (!isApprovalLive(target, requestId)) return;
      if (!isCurrentScopeAllowed(target) || !isThreadStillAvailable(target)) return;
      await api.orchestration.dispatchCommand({
        type: "runtime-request.respond",
        commandId: newCommandId(),
        threadId: target.threadId,
        requestId,
        decision,
      });
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : t("Failed to submit approval decision."),
      );
    } finally {
      inFlight.current = false;
      setResponding(false);
    }
  };

  const childLink = (
    <button
      type="button"
      className="cursor-pointer font-medium text-foreground underline decoration-foreground/30 underline-offset-2 transition-colors hover:decoration-foreground"
      onClick={() => onOpenThread(target.threadId, target.environmentId)}
    >
      {target.title}
    </button>
  );
  const options = approval.options ?? DEFAULT_APPROVAL_OPTIONS;
  const detail = approval.detail || approval.requestKind;

  return (
    <section
      aria-label={t("Approval from {title}", { title: target.title })}
      className="rounded-lg border border-border bg-background p-3 text-xs"
    >
      <p className="mb-2 font-medium">
        {renderMessageSlot(t("Approval needed from {title}"), "title", childLink)}
      </p>
      <div
        dir="auto"
        className="max-h-40 overflow-auto leading-relaxed whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]"
      >
        {detail}
      </div>
      {approval.appName ? <p className="mt-2 text-muted-foreground">{approval.appName}</p> : null}
      {!live ? (
        <p className="mt-2 text-warning">
          {t("Provider process is gone. Interrupt or restart the child thread to respond.")}
        </p>
      ) : null}
      {approval.responseCapability.type === "not_resumable" ? (
        <p className="mt-2 text-muted-foreground">{approval.responseCapability.reason}</p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((option) => {
          const button = (
            <Button
              key={option.decision}
              type="button"
              size="sm"
              className="h-auto min-h-8 max-w-full px-3 py-1.5 text-sm whitespace-normal [overflow-wrap:anywhere] sm:h-auto sm:min-h-7 sm:py-1 pointer-coarse:min-h-11"
              variant={
                option.decision === "accept"
                  ? "default"
                  : option.decision === "decline"
                    ? "destructive-outline"
                    : option.decision === "acceptForSession"
                      ? "outline"
                      : "ghost"
              }
              disabled={responding || !live}
              aria-description={option.warning}
              onClick={() => void respond(option.decision)}
            >
              {option.warning ? <TriangleAlertIcon className="size-3.5 shrink-0" /> : null}
              {option.label}
            </Button>
          );
          return option.warning ? (
            <Tooltip key={option.decision}>
              <TooltipTrigger render={button} />
              <TooltipPopup side="top" className="max-w-72 text-xs leading-snug">
                {option.warning}
              </TooltipPopup>
            </Tooltip>
          ) : (
            button
          );
        })}
      </div>
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function isCurrentScopeAllowed(target: ChildThreadTarget): boolean {
  const scope = appAtomRegistry.get(projectScopeAtom);
  return (
    scope.allowsEnvironment(target.environmentId) &&
    scope.allows(target.environmentId, target.projectId)
  );
}

function isThreadStillAvailable(target: ChildThreadTarget): boolean {
  return appAtomRegistry
    .get(threadsAtom)
    .some(
      (thread) =>
        thread.id === target.threadId &&
        thread.projectId === target.projectId &&
        (thread.environmentId ?? getPrimaryEnvironmentId()) === target.environmentId,
    );
}

export function ChildThreadApprovals({
  parentThreadId,
  environmentId,
  onOpenThread,
}: {
  parentThreadId: ThreadId | null;
  environmentId: EnvironmentId;
  onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const threads = useAtomValue(threadsAtom);
  const scope = useAtomValue(projectScopeAtom);
  const parentRef = useMemo<ScopedThreadRef | null>(
    () => (parentThreadId === null ? null : { environmentId, threadId: parentThreadId }),
    [environmentId, parentThreadId],
  );
  const targets = useMemo(() => {
    if (parentRef === null) return [];
    const waiting = new Set(
      threads
        .filter(
          (thread) => thread.archivedAt === null && thread.sidebarWork?.pendingRequest !== null,
        )
        .map((thread) => scopedThreadKey(thread.environmentId ?? environmentId, thread.id)),
    );
    // Traverse the full lineage, then open projections only for children
    // whose shell reports a request or has no request summary yet.
    return discoverChildThreads(threads, parentRef, scope).filter((target) =>
      waiting.has(targetKey(target)),
    );
  }, [environmentId, parentRef, scope, threads]);
  const targetsKey = JSON.stringify(
    targets.map((target) => [target.environmentId, target.threadId]),
  );
  // Subscriptions follow child identity; title changes must not reconnect projections.
  const stableTargetsRef = useRef({ key: targetsKey, targets });
  if (stableTargetsRef.current.key !== targetsKey) {
    stableTargetsRef.current = { key: targetsKey, targets };
  }
  const stableTargets = stableTargetsRef.current.targets;
  const projectionsRef = useRef<ReadonlyMap<string, OrchestrationV2ThreadProjection>>(new Map());
  const [projections, setProjections] = useState<
    ReadonlyMap<string, OrchestrationV2ThreadProjection>
  >(() => projectionsRef.current);

  useEffect(() => {
    let active = true;
    const expectedKeys = new Set(stableTargets.map(targetKey));
    const previous = projectionsRef.current;
    const retained = new Map<string, OrchestrationV2ThreadProjection>();
    for (const [key, projection] of previous) {
      if (expectedKeys.has(key)) retained.set(key, projection);
    }
    const pruned = retained.size !== previous.size;
    projectionsRef.current = retained;
    if (pruned) setProjections(retained);

    const disposers: Array<() => void> = [];
    for (const target of stableTargets) {
      const key = targetKey(target);
      void environmentApi(target.environmentId)
        .then((api) => {
          if (!active) return;
          const unsubscribe = subscribeThreadProjection(
            api,
            target.threadId,
            (projection) => {
              if (!active) return;
              const next = new Map(projectionsRef.current);
              next.set(key, projection);
              projectionsRef.current = next;
              setProjections(next);
            },
            false,
            { environmentId: target.environmentId },
          );
          disposers.push(unsubscribe);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      for (const dispose of disposers) dispose();
    };
  }, [stableTargets]);

  const isApprovalLive = useCallback((target: ChildThreadTarget, requestId: RuntimeRequestId) => {
    const projection = projectionsRef.current.get(targetKey(target));
    const request = projection?.runtimeRequests.find((candidate) => candidate.id === requestId);
    return request?.status === "pending" && request.responseCapability.type === "live";
  }, []);

  if (parentRef === null) return null;

  const entries: ChildApprovalEntry[] = [];
  for (const target of targets) {
    const projection = projections.get(targetKey(target));
    if (!projection) continue;
    for (const approval of deriveChildApprovals(projection)) {
      entries.push({ target, approval });
    }
  }
  if (entries.length === 0) return null;

  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto">
      {entries.map((entry) => (
        <ChildApprovalCard
          key={JSON.stringify([
            entry.target.environmentId,
            entry.target.threadId,
            entry.approval.requestId,
          ])}
          entry={entry}
          onOpenThread={onOpenThread}
          isApprovalLive={isApprovalLive}
        />
      ))}
    </div>
  );
}
