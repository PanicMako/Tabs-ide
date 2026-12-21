import type { EnvironmentId, ProviderInstanceId } from "@tabs/contracts";
import { create } from "zustand";

interface UpdateEverythingState {
  readonly open: boolean;
  readonly target: {
    readonly environmentId: EnvironmentId;
    readonly instanceId: ProviderInstanceId;
  } | null;
  setOpen: (open: boolean) => void;
  reviewProvider: (environmentId: EnvironmentId, instanceId: ProviderInstanceId) => void;
}

/** Opening from a provider card must never opt other machines or the app into an update. */
export const useUpdateEverythingStore = create<UpdateEverythingState>((set) => ({
  open: false,
  target: null,
  setOpen: (open) => set({ open, target: null }),
  reviewProvider: (environmentId, instanceId) =>
    set({ open: true, target: { environmentId, instanceId } }),
}));
