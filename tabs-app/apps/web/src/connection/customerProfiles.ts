import { randomUUID } from "../lib/randomUUID";

/**
 * A local working set. These preferences never grant server access and contain
 * no credentials or thread content. Only Personal includes newly paired hosts.
 */
export interface CustomerProfile {
  readonly id: string;
  readonly name: string;
  readonly machineIds: readonly string[] | null;
  readonly localProjectIds: readonly string[] | null;
}

export interface CustomerProfileInput {
  readonly name: string;
  readonly machineIds: readonly string[];
  readonly localProjectIds: readonly string[];
}

export interface CustomerProfiles {
  readonly activeId: string;
  readonly profiles: readonly CustomerProfile[];
  readonly damaged?: boolean;
}

export const PERSONAL_PROFILE_ID = "personal";
export const CUSTOMER_PROFILES_KEY = "tabs:customer-profiles:v1";
const personal: CustomerProfile = {
  id: PERSONAL_PROFILE_ID,
  name: "Personal",
  machineIds: null,
  localProjectIds: null,
};
const defaults: CustomerProfiles = { activeId: personal.id, profiles: [personal] };
// Never silently reconnect every machine if a saved selection becomes unreadable.
const recovery: CustomerProfiles = {
  activeId: "unavailable",
  profiles: [
    personal,
    { id: "unavailable", name: "Unavailable profile", machineIds: [], localProjectIds: [] },
  ],
  damaged: true,
};

export class ProfileMachineError extends Error {
  constructor(message = "This machine is unavailable in the current profile.") {
    super(message);
    this.name = "ProfileMachineError";
  }
}

function validIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string" && id.trim() !== "");
}

function normalize(
  input: CustomerProfileInput,
  others: readonly CustomerProfile[],
): CustomerProfileInput {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new Error("Use a profile name between 1 and 80 characters.");
  if (others.some((other) => other.name.toLowerCase() === name.toLowerCase())) {
    throw new Error("A profile with this name already exists.");
  }
  if (!validIds(input.machineIds) || !validIds(input.localProjectIds)) {
    throw new Error("Invalid profile selection.");
  }
  return {
    name,
    machineIds: [...new Set(input.machineIds)],
    localProjectIds: [...new Set(input.localProjectIds)],
  };
}

function decode(raw: string | null): CustomerProfiles {
  if (raw == null) return defaults;
  try {
    const data = JSON.parse(raw);
    if (data?.version !== 1 || !Array.isArray(data.profiles)) return recovery;
    const profiles: CustomerProfile[] = [personal];
    for (const item of data.profiles) {
      if (
        typeof item?.id !== "string" ||
        !item.id.startsWith("customer-") ||
        profiles.some(({ id }) => id === item.id) ||
        typeof item.name !== "string"
      )
        return recovery;
      profiles.push({ id: item.id, ...normalize(item, profiles) });
    }
    if (!profiles.some(({ id }) => id === data.activeId)) return recovery;
    return { activeId: data.activeId, profiles };
  } catch {
    return recovery;
  }
}

let snapshot: CustomerProfiles | undefined;
const listeners = new Set<() => void>();

function readProfiles(): CustomerProfiles {
  try {
    const storage = window.localStorage;
    return storage ? decode(storage.getItem(CUSTOMER_PROFILES_KEY)) : defaults;
  } catch {
    return recovery;
  }
}

function publish(next: CustomerProfiles) {
  if (snapshot === next) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key === CUSTOMER_PROFILES_KEY || event.key === null) publish(readProfiles());
}

export function getCustomerProfiles(): CustomerProfiles {
  if (snapshot) return snapshot;
  if (typeof window === "undefined" || !("localStorage" in window)) return defaults;
  window.addEventListener?.("storage", onStorage);
  snapshot = readProfiles();
  return snapshot;
}

export function subscribeCustomerProfiles(listener: () => void) {
  getCustomerProfiles();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function activeCustomerProfile(state = getCustomerProfiles()): CustomerProfile {
  return state.profiles.find(({ id }) => id === state.activeId) ?? recovery.profiles[1]!;
}

export function isPersonalProfile(): boolean {
  return getCustomerProfiles().activeId === personal.id;
}

export function machineAllowed(environmentId: string): boolean {
  const { machineIds } = activeCustomerProfile();
  return machineIds === null || machineIds.includes(environmentId);
}

export function requireMachineAllowed(environmentId: string): void {
  if (!machineAllowed(environmentId)) throw new ProfileMachineError();
}

function save(next: CustomerProfiles) {
  try {
    window.localStorage.setItem(
      CUSTOMER_PROFILES_KEY,
      JSON.stringify({
        version: 1,
        activeId: next.activeId,
        profiles: next.profiles.filter(({ id }) => id !== personal.id),
      }),
    );
  } catch {
    throw new Error("Could not save profiles on this device. Check local storage and try again.");
  }
  publish(next);
}

function editableProfiles() {
  const state = getCustomerProfiles();
  if (state.damaged) throw new Error("Restore Personal before editing profiles.");
  return state;
}

export function createCustomerProfile(
  input: CustomerProfileInput,
  options?: { activate: boolean },
): CustomerProfile {
  const state = editableProfiles();
  const profile = { id: `customer-${randomUUID()}`, ...normalize(input, state.profiles) };
  save({
    activeId: options?.activate ? profile.id : state.activeId,
    profiles: [...state.profiles, profile],
  });
  return profile;
}

export function updateCustomerProfile(id: string, input: CustomerProfileInput) {
  const state = editableProfiles();
  if (id === personal.id || !state.profiles.some((profile) => profile.id === id)) {
    throw new Error("Choose a customer profile to edit.");
  }
  const profile = {
    id,
    ...normalize(
      input,
      state.profiles.filter((other) => other.id !== id),
    ),
  };
  save({
    activeId: state.activeId,
    profiles: state.profiles.map((other) => (other.id === id ? profile : other)),
  });
}

/** Keep a newly created project with the profile that requested it, even if
 * the user switched customers while the server was creating the folder. */
export function includeCreatedLocalProject(profileId: string, projectId: string) {
  const profile = getCustomerProfiles().profiles.find(({ id }) => id === profileId);
  if (
    !profile?.localProjectIds ||
    !profile.machineIds ||
    profile.localProjectIds.includes(projectId)
  )
    return;
  updateCustomerProfile(profileId, {
    name: profile.name,
    machineIds: profile.machineIds,
    localProjectIds: [...profile.localProjectIds, projectId],
  });
}

export function switchCustomerProfile(id: string) {
  const state = getCustomerProfiles();
  if (state.activeId === id) return;
  if (!state.profiles.some((profile) => profile.id === id))
    throw new Error("Profile no longer exists.");
  save(state.damaged ? defaults : { ...state, activeId: id });
}

export function deleteCustomerProfile(id: string) {
  const state = editableProfiles();
  if (id === personal.id) throw new Error("Personal cannot be deleted.");
  const profiles = state.profiles.filter((profile) => profile.id !== id);
  if (profiles.length === state.profiles.length) return;
  save({ activeId: state.activeId === id ? personal.id : state.activeId, profiles });
}

/**
 * An unidentified host can only be paired in Personal. Once access is lost, discard
 * late replies and errors, even if the user has already switched back.
 */
export async function withMachineAccess<T>(
  environmentId: string | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const check = () => {
    if (environmentId === undefined) {
      if (!isPersonalProfile()) {
        controller.abort(new ProfileMachineError("Switch to Personal to add a machine."));
      }
    } else if (!machineAllowed(environmentId)) {
      controller.abort(new ProfileMachineError());
    }
  };
  check();
  controller.signal.throwIfAborted();
  const unsubscribe = subscribeCustomerProfiles(check);
  try {
    return await run(controller.signal);
  } finally {
    unsubscribe();
    controller.signal.throwIfAborted();
  }
}
