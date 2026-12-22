import { Atom } from "@tabs/client-runtime/state";
import { useSyncExternalStore } from "react";

import {
  activeCustomerProfile,
  getCustomerProfiles,
  subscribeCustomerProfiles,
  type CustomerProfile,
} from "../connection/customerProfiles";
import { legacySocketTarget } from "../connection/legacySocket";
import { environmentTagPreferencesAtom } from "./environmentTags";

export function useCustomerProfiles() {
  return useSyncExternalStore(subscribeCustomerProfiles, getCustomerProfiles, getCustomerProfiles);
}

/** Keep the existing Personal query keys. A rule edit also needs a distinct cache entry. */
export function useMachineQueryKey<T extends readonly unknown[]>(base: T) {
  const profile = activeCustomerProfile(useCustomerProfiles());
  return profile.machineIds === null ? base : ([...base, profile.id, profile.machineIds] as const);
}

const profileAtom = Atom.make((get) => {
  get.addFinalizer(subscribeCustomerProfiles(() => get.setSelf(activeCustomerProfile())));
  return activeCustomerProfile();
}).pipe(Atom.withLabel("tabs-active-customer-profile"));

export function createProjectScope(profile: CustomerProfile, primaryEnvironmentId: string | null) {
  const local = profile.localProjectIds === null ? null : new Set(profile.localProjectIds);
  const machines = profile.machineIds === null ? null : new Set(profile.machineIds);
  const isLocal = (environmentId?: string) =>
    environmentId === undefined ||
    environmentId === "primary" ||
    environmentId === primaryEnvironmentId;
  return {
    profile,
    isLocal,
    allowsEnvironment: (environmentId?: string) =>
      !machines || (isLocal(environmentId) ? Boolean(local?.size) : machines.has(environmentId!)),
    allows: (environmentId: string | undefined, projectId: string) =>
      isLocal(environmentId)
        ? !local || local.has(projectId)
        : !machines || machines.has(environmentId!),
  };
}

export const projectScopeAtom = Atom.make((get) => {
  const profile = get(profileAtom);
  const primaryId =
    profile.machineIds === null || legacySocketTarget()
      ? null
      : get(environmentTagPreferencesAtom).primaryEnvironmentId;
  return createProjectScope(profile, primaryId);
}).pipe(Atom.withLabel("tabs-customer-project-scope"));
