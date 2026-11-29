import { WorkflowRequestError, type WorkflowsRpcGroup, WS_METHODS } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import type * as RpcGroup from "effect/unstable/rpc/RpcGroup";

import type * as Workflows from "./Workflows.ts";

type WorkflowCliMethod =
  | typeof WS_METHODS.workflowsList
  | typeof WS_METHODS.workflowsSignal
  | typeof WS_METHODS.workflowsWithdraw
  | typeof WS_METHODS.workflowsStoreList
  | typeof WS_METHODS.workflowsStoreSet
  | typeof WS_METHODS.workflowsStoreDelete;

const requestError = (error: Workflows.WorkflowError) =>
  new WorkflowRequestError({ message: error.message });

export const makeWorkflowCliHandlers = (
  session: { readonly sessionId: string },
  workflows: Workflows.Workflows["Service"],
): Pick<RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof WorkflowsRpcGroup>>, WorkflowCliMethod> => ({
  [WS_METHODS.workflowsList]: (filter) =>
    workflows.list(filter).pipe(Effect.mapError(requestError)),
  [WS_METHODS.workflowsSignal]: ({ address, value, signalId }) =>
    Effect.suspend(() =>
      workflows.signal(address, value, {
        // Caller-chosen ids have their own namespace, separate from internal workflow signals.
        id: `rpc:${signalId ?? crypto.randomUUID()}`,
        answeredBy: "Tabs",
        answeredBySession: session.sessionId,
      }),
    ).pipe(Effect.mapError(requestError)),
  [WS_METHODS.workflowsWithdraw]: ({ runId, wait, reason }) =>
    workflows.withdraw(runId, wait, { by: "Tabs", reason }).pipe(Effect.mapError(requestError)),
  [WS_METHODS.workflowsStoreList]: ({ prefix }) =>
    workflows.stored(prefix).pipe(Effect.mapError(requestError)),
  [WS_METHODS.workflowsStoreSet]: ({ key, value }) =>
    workflows.storeSet(key, value).pipe(Effect.mapError(requestError)),
  [WS_METHODS.workflowsStoreDelete]: ({ key }) =>
    workflows.storeDelete(key).pipe(Effect.mapError(requestError)),
});
