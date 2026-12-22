import type { OrchestrationV2ServerCommand } from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { ThreadManagementServiceShape } from "./ThreadManagementService.ts";

type Binding = Extract<OrchestrationV2ServerCommand, { type: "thread.metadata.update" }> & {
  readonly worktreePath: string | null;
};

// Provisioning binds its own preparing turn. An explicit worktree handoff moves
// the calling session. Neither permission can be expressed in a wire command.
export class WorkspaceBinding extends Context.Reference<Binding | null>(
  "tabs/orchestration-v2/WorkspaceBinding",
  { defaultValue: () => null },
) {}

export function bindPreparedWorkspace(
  threads: Pick<ThreadManagementServiceShape, "dispatch">,
  command: Binding,
) {
  return threads.dispatch(command).pipe(Effect.provideService(WorkspaceBinding, command));
}
