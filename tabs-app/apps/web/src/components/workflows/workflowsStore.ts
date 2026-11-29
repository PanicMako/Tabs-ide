import { create } from "zustand";

export const useWorkflowsStore = create<{ open: boolean; environmentId: string | null }>(() => ({
  open: false,
  environmentId: null,
}));

export function openWorkflows(environmentId?: string | null) {
  useWorkflowsStore.setState({ open: true, environmentId: environmentId ?? null });
}
