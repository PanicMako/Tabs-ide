import { DockPresetProposal } from "@tabs/contracts";
import type { ProjectServerPresetDefinition } from "@tabs/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type DockProposedPreset = DockPresetProposal["presets"][number];

export const DOCK_PRESET_PROPOSAL_FENCE = "dock-presets";
export const DOCK_PRESET_LABEL_MAX = 120;
export const DOCK_PRESET_COMMAND_MAX = 4_000;
export const DOCK_PRESET_CWD_MAX = 512;

type SavedPreset = ProjectServerPresetDefinition;

export interface DockPresetReviewRow extends DockProposedPreset {
  readonly selected: boolean;
  readonly target?: SavedPreset | undefined;
}

export type DockPresetReviewError =
  | "empty"
  | "invalid-preset"
  | "duplicate-label"
  | "changed-preset"
  | "running-preset";

export type DockPresetReviewResult =
  | { readonly ok: false; readonly reason: DockPresetReviewError; readonly label?: string }
  | { readonly ok: true; readonly presets: readonly SavedPreset[]; readonly count: number };

const decodeProposal = Schema.decodeUnknownOption(DockPresetProposal);

export function parseDockPresetProposal(source: string): readonly DockProposedPreset[] | null {
  if (source.length > 80_000) return null;
  try {
    const parsed: unknown = JSON.parse(source);
    return Option.getOrUndefined(decodeProposal(parsed))?.presets ?? null;
  } catch {
    return null;
  }
}

export function normalizeDockPresetReviewRow({
  label,
  command,
  cwd,
  updateLabel,
}: DockPresetReviewRow): DockProposedPreset | undefined {
  const preset = {
    label,
    command,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(updateLabel !== undefined ? { updateLabel } : {}),
  };
  return Option.getOrUndefined(decodeProposal({ presets: [preset] }))?.presets[0];
}

export function createDockPresetReview(
  proposals: readonly DockProposedPreset[],
  current: readonly SavedPreset[],
): readonly DockPresetReviewRow[] {
  return proposals.map((proposal) => {
    const matches = proposal.updateLabel
      ? current.filter((preset) => preset.label === proposal.updateLabel)
      : [];
    const target = matches.length === 1 ? matches[0] : undefined;
    return {
      ...proposal,
      selected: !proposal.updateLabel || Boolean(target),
      ...(target ? { target } : {}),
    };
  });
}

function projectDirectory(projectCwd: string, relativeCwd: string): string {
  const parts = relativeCwd.split(/[\\/]+/).filter((part) => part && part !== ".");
  if (!parts.length) return "";
  const separator = /^(?:[a-z]:|\\\\)/i.test(projectCwd) ? "\\" : "/";
  return [projectCwd.replace(/[\\/]+$/, ""), ...parts].join(separator);
}

export function applyDockPresetReview({
  current,
  rows,
  projectCwd,
  runningIds,
  createId,
}: {
  readonly current: readonly SavedPreset[];
  readonly rows: readonly DockPresetReviewRow[];
  readonly projectCwd: string;
  readonly runningIds: readonly string[];
  readonly createId: () => string;
}): DockPresetReviewResult {
  const next = [...current];
  const updatedIds = new Set<string>();
  const revisedLabels = new Set<string>();
  let count = 0;
  for (const row of rows) {
    if (!row.selected) continue;
    const proposal = normalizeDockPresetReviewRow(row);
    if (!proposal) return { ok: false, reason: "invalid-preset", label: row.label };
    const { label, command, cwd, updateLabel } = proposal;
    const index = row.target ? current.findIndex((preset) => preset.id === row.target?.id) : -1;
    const existing = current[index];
    if (
      updateLabel &&
      (!existing ||
        existing.label !== updateLabel ||
        current.some((preset, i) => i !== index && preset.label === updateLabel) ||
        updatedIds.has(existing.id) ||
        JSON.stringify(existing) !== JSON.stringify(row.target))
    ) {
      return { ok: false, reason: "changed-preset", label: updateLabel };
    }
    if (existing && runningIds.includes(existing.id)) {
      return { ok: false, reason: "running-preset", label: existing.label };
    }
    const preset = {
      ...existing,
      id: existing?.id ?? createId(),
      label,
      commands: [command],
      cwd: cwd === undefined ? (existing?.cwd ?? "") : projectDirectory(projectCwd, cwd),
      env: existing?.env ?? {},
      autoStart: false,
    } satisfies SavedPreset;
    if (existing) {
      updatedIds.add(existing.id);
      next[index] = preset;
    } else {
      next.push(preset);
    }
    revisedLabels.add(label.toLowerCase());
    count++;
  }
  const usedLabels = new Set<string>();
  for (const preset of next) {
    const name = preset.label.toLowerCase();
    if (revisedLabels.has(name) && usedLabels.has(name)) {
      return { ok: false, reason: "duplicate-label", label: preset.label };
    }
    usedLabels.add(name);
  }
  return count ? { ok: true, presets: next, count } : { ok: false, reason: "empty" };
}
