import {
  DockPresetProposal,
  DockPresetProposalResult,
  OrchestratorMcpFailure,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import { Tool, Toolkit } from "effect/unstable/ai";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { McpInvocationContext, requireThreadScope } from "../McpInvocationContext.ts";
import { readMutationCaller, resolveProjectId } from "../threadAccess.ts";

export const DOCK_PRESET_PROPOSAL_TOOL = "propose_dock_presets";

export const DockPresetsToolkit = Toolkit.make(
  Tool.make(DOCK_PRESET_PROPOSAL_TOOL, {
    description:
      "Show editable Dock preset drafts for this thread's project. Propose the workflows the user asked for, with documented local launch commands first when no workflow was specified. Use one label and shell command per preset, with a verified project-relative cwd when needed. Set updateLabel to the exact existing name for an update. Ask the user when requirements are unclear. The user reviews and saves the changes in chat. This tool never saves or starts commands.",
    parameters: DockPresetProposal,
    success: DockPresetProposalResult,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext, ThreadManagementService],
  })
    .annotate(Tool.Title, "Propose Dock presets")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
);

export const dockPresetsHandlers = DockPresetsToolkit.toLayer({
  propose_dock_presets: ({ presets }) =>
    Effect.gen(function* () {
      const context = yield* readMutationCaller();
      yield* requireThreadScope(context.scope, DOCK_PRESET_PROPOSAL_TOOL);
      const projectId = yield* resolveProjectId(context, undefined);
      return { dockPresetProposal: { projectId, presets } };
    }),
});
