import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  ProviderDriverKind,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type { ProviderAdapterV2Event } from "../ProviderAdapter.ts";

/**
 * A client may answer as soon as the request is visible. Its response must
 * find both waiting records. Enqueue them together in that order so neither a
 * fast answer nor another provider callback can overtake the waiting item.
 */
export function offerPendingRuntimeRequest(
  events: Queue.Enqueue<ProviderAdapterV2Event>,
  driver: ProviderDriverKind,
  {
    node,
    turnItem,
    request,
  }: {
    readonly node: OrchestrationV2ExecutionNode;
    readonly turnItem: OrchestrationV2TurnItem;
    readonly request: OrchestrationV2RuntimeRequest;
  },
) {
  return Queue.offerAll(events, [
    { type: "node.updated", driver, node },
    { type: "turn_item.updated", driver, turnItem },
    { type: "runtime_request.updated", driver, threadId: node.threadId, runtimeRequest: request },
  ]).pipe(Effect.asVoid);
}
