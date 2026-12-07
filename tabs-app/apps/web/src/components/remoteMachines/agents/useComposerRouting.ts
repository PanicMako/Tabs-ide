import { useParams } from "@tanstack/react-router";
import { EnvironmentId, ThreadId } from "@tabs/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { connectedComposerMachines } from "~/components/BranchToolbarEnvironmentSelector";
import { onEnvironmentApiRegistryEvent } from "~/connection/environmentApiRegistry";
import { useSettings } from "~/hooks/useSettings";
import { createScopedComposerDraftActions, useComposerDraft } from "~/state/composerDrafts";
import { toastManager } from "~/components/ui/toast";
import type { Project } from "~/types";
import { useFleet } from "./fleet";
import { committedMention, rankRoutes, stripTrailingMention, trailingMention } from "./routing";

export interface MachinePickerProps {
  project: Project;
  projects: readonly Project[];
  locked: boolean;
  onChange?: ((project: Project) => Promise<void>) | undefined;
}

/** Shared state for the composer's machine picker: real machine options, ranking and the switch. */
export function useComposerRouting({ project, projects, locked, onChange }: MachinePickerProps) {
  const { machines } = useFleet();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const on = useSettings((s) => s.loadBalancingEnabled);
  const weights = useSettings((s) => s.loadBalancingWeights);
  useEffect(() => onEnvironmentApiRegistryEvent(() => setRevision((v) => v + 1)), []);
  const params = useParams({ strict: false }) as { threadId?: string; environmentId?: string };
  const draft = useComposerDraft(
    ThreadId.make(params.threadId ?? "none"),
    params.environmentId ? EnvironmentId.make(params.environmentId) : null,
  );
  const options = useMemo(() => {
    void revision;
    return connectedComposerMachines(project, projects);
  }, [project, projects, revision]);
  const ranked = useMemo(
    () => rankRoutes(options, machines, { on, weights }, project.environmentId),
    [options, machines, on, weights, project.environmentId],
  );
  const current = machines.find((machine) => machine.environmentId === project.environmentId);
  const pendingRef = useRef(false);
  const disabledReason = locked
    ? "Started conversations stay on their original machine"
    : pending
      ? "Switching machines"
      : !onChange
        ? "This conversation cannot change machines"
        : ranked.length < 2
          ? "No other connected machine has this project"
          : null;
  const disabled = disabledReason !== null;
  const prompt = draft.prompt ?? "";
  /** Removes the typed `@name` so the routing word is not sent as part of the message. */
  const stripMention = () => {
    if (trailingMention(prompt) === null && committedMention(prompt) === null) return;
    if (params.threadId && params.environmentId)
      createScopedComposerDraftActions(EnvironmentId.make(params.environmentId)).setPrompt(
        ThreadId.make(params.threadId),
        stripTrailingMention(prompt),
      );
  };
  const choose = (target: Project, { keepPrompt = false }: { keepPrompt?: boolean } = {}) => {
    if (!keepPrompt) stripMention();
    if (
      !onChange ||
      disabled ||
      pendingRef.current ||
      target.environmentId === project.environmentId
    )
      return;
    pendingRef.current = true;
    setPending(true);
    void onChange(target)
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: "Could not change machines",
          description: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        pendingRef.current = false;
        setPending(false);
      });
  };
  return {
    options,
    machines,
    ranked,
    current,
    disabled,
    disabledReason,
    pending,
    choose,
    prompt,
    stripMention,
    balancing: on,
    machineCount: machines.length,
  };
}
