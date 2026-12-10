import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

const singleLine = Schema.isPattern(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]*(?![\s\S])/u);
const label = TrimmedNonEmptyString.check(Schema.isMaxLength(120), singleLine);
const cwd = TrimmedString.check(
  Schema.isMaxLength(512),
  singleLine,
  Schema.makeFilter(
    (path) =>
      !/^(?:[/\\]|~(?:$|[/\\]))/u.test(path) &&
      !path.includes(":") &&
      !path.split(/[/\\]/u).includes(".."),
    { expected: "a directory relative to the project root" },
  ),
);

const preset = Schema.Struct({
  label,
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000), singleLine),
  cwd: Schema.optionalKey(cwd),
  updateLabel: Schema.optionalKey(label),
}).annotate({ parseOptions: { onExcessProperty: "error" } });

const presets = Schema.Array(preset).check(Schema.isMinLength(1), Schema.isMaxLength(12));
const proposalSize = Schema.makeFilter(
  (proposal: { readonly presets: readonly (typeof preset.Type)[] }) =>
    new TextEncoder().encode(JSON.stringify(proposal.presets)).byteLength <= 12_000,
  { expected: "a list of presets within the proposal size limit" },
);

export const DockPresetProposal = Schema.Struct({ presets })
  .check(proposalSize)
  .annotate({ parseOptions: { onExcessProperty: "error" } });
export type DockPresetProposal = typeof DockPresetProposal.Type;

export const DockPresetProposalResult = Schema.Struct({
  dockPresetProposal: Schema.Struct({ projectId: ProjectId, presets })
    .check(proposalSize)
    .annotate({ parseOptions: { onExcessProperty: "error" } }),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type DockPresetProposalResult = typeof DockPresetProposalResult.Type;
