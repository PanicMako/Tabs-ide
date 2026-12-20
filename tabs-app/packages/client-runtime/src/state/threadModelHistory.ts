// Effort comparisons adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import {
  IDLE_COMPACTION_TEXT,
  type MessageId,
  type ModelSelection,
  type OrchestrationV2ModelSwitch,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@tabs/contracts";
import {
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentValue,
  isReasoningSelectDescriptor,
  modelSelectionsEqual,
} from "@tabs/shared/model";

const effortIds = [
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
  "thought_level",
  "thinking",
];
const effortLabel = (value: string) => (value === "t3:default" ? "Default" : value);

export function resolveModelEffort(
  selection: ModelSelection,
  provider: ServerProvider | undefined,
) {
  const model = provider?.models.find((row) => row.slug === selection.model);
  const descriptor = model?.capabilities?.optionDescriptors?.find(isReasoningSelectDescriptor);
  if (descriptor) {
    const value =
      getModelSelectionStringOptionValue(selection, descriptor.id) ??
      getProviderOptionCurrentValue(descriptor);
    if (typeof value !== "string") return undefined;
    const label = descriptor.options.find((option) => option.id === value)?.label;
    return { value, label: effortLabel(label || value) };
  }
  for (const id of effortIds) {
    const value = getModelSelectionStringOptionValue(selection, id);
    if (value) return { value, label: effortLabel(value) };
  }
  return undefined;
}

export function resolveModelSwitchChange(
  { from, to }: OrchestrationV2ModelSwitch,
  providers: ReadonlyArray<ServerProvider>,
) {
  const resolve = (selection: ModelSelection) =>
    resolveModelEffort(
      selection,
      providers.find((p) => p.instanceId === selection.instanceId),
    );
  const before = resolve(from);
  const after = resolve(to);
  const accountChanged = from.instanceId !== to.instanceId;
  const modelChanged = from.model !== to.model;
  const effort =
    before && after && before.value !== after.value
      ? { from: before.label, to: after.label }
      : null;
  return accountChanged || modelChanged || effort ? { accountChanged, modelChanged, effort } : null;
}

export interface TimelineModelInfo {
  readonly modelSelection?: ModelSelection;
  readonly modelSwitch?: OrchestrationV2ModelSwitch;
  readonly contextHandoff?: boolean;
}

type Prompt = Extract<OrchestrationV2TurnItem, { type: "user_message" }>;
type Handoff = Extract<OrchestrationV2TurnItem, { type: "handoff" }>;

/**
 * Keep the producing attempt's identity even when the same run is steered onto a
 * different subscription. A projection is already scoped to one machine. Never
 * look up message IDs in another thread or read the composer's draft here.
 */
export function threadModelHistory(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "attempts" | "visibleTurnItems" | "messages"
  >,
): ReadonlyMap<MessageId, TimelineModelInfo> {
  const result = new Map<MessageId, TimelineModelInfo>();
  const runs = new Map((projection.runs ?? []).map((run) => [run.id, run]));
  const attempts = new Map(
    (projection.attempts ?? []).map((attempt) => [attempt.rootNodeId, attempt]),
  );
  const handoffs = new Map<string, Handoff>();
  const prompts = new Map<MessageId, Prompt>();
  let previous: ModelSelection | undefined;
  for (const row of projection.visibleTurnItems ?? []) {
    const item = row.item;
    if (row.visibility !== "inherited" && item.type === "handoff" && item.runId !== null)
      handoffs.set(item.runId, item);
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    if (item.type === "user_message") prompts.set(item.messageId, item);
    const run = item.runId === null ? undefined : runs.get(item.runId);
    const attempt = item.nodeId === null ? undefined : attempts.get(item.nodeId);
    const selection =
      row.sourceModelSelection ??
      attempt?.modelSelection ??
      (item.type === "user_message" ? item.modelSwitch?.to : undefined) ??
      run?.modelSelection;
    if (!selection) continue;
    const info: TimelineModelInfo = { modelSelection: selection };
    result.set(item.messageId, info);
    if (
      item.type !== "user_message" ||
      item.messageId.startsWith("async-answer:") ||
      (item.inputIntent === "queued_turn" && item.status === "pending") ||
      (!item.attachments?.length && item.text?.trim().toLowerCase() === IDLE_COMPACTION_TEXT)
    )
      continue;
    if (item.modelSwitch) result.set(item.messageId, { ...info, modelSwitch: item.modelSwitch });
    if (row.visibility === "inherited" && !projection.thread.lineage?.sideChat) {
      if (!item.modelSwitch && previous && !modelSelectionsEqual(previous, selection)) {
        result.set(item.messageId, { ...info, modelSwitch: { from: previous, to: selection } });
      }
      previous = selection;
    }
  }
  // Older servers and paged histories can lack the user turn item. Reconstruct
  // only from the runs present in this snapshot, in visible conversation order.
  for (const message of projection.messages ?? []) {
    const run = message.runId == null ? undefined : runs.get(message.runId);
    if (
      run &&
      (run.status === "rolled_back" ||
        run.status === "queued" ||
        (run.status === "cancelled" && run.startedAt === null))
    )
      continue;
    const prior = result.get(message.id);
    const selection = prior?.modelSelection ?? run?.modelSelection;
    if (!selection) continue;
    if (!prior) result.set(message.id, { modelSelection: selection });
    if (
      message.role !== "user" ||
      message.id.startsWith("async-answer:") ||
      (!message.attachments?.length && message.text?.trim().toLowerCase() === IDLE_COMPACTION_TEXT)
    )
      continue;
    const prompt = prompts.get(message.id);
    if (prompt?.inputIntent === "queued_turn" && prompt.status === "pending") continue;
    if (!prior?.modelSwitch && run && run.userMessageId !== message.id) continue;
    const handoff = run && handoffs.get(run.id);
    const from =
      previous ??
      (projection.thread.lineage?.sideChat ? undefined : handoff?.fromModelSelections?.at(-1));
    const change =
      prior?.modelSwitch ??
      (from && !modelSelectionsEqual(from, selection) ? { from, to: selection } : undefined);
    if (change)
      result.set(message.id, {
        modelSelection: selection,
        modelSwitch: change,
        ...(handoff || run?.contextHandoffId != null ? { contextHandoff: true } : {}),
      });
    previous = selection;
  }
  return result;
}
