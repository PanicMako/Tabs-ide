import { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createCustomerProfile,
  deleteCustomerProfile,
  getCustomerProfiles,
  PERSONAL_PROFILE_ID,
  switchCustomerProfile,
  updateCustomerProfile,
} from "../connection/customerProfiles";
import { createMemoryStorage } from "../lib/storage";
import type { Project, Thread } from "../types";
import {
  createDefaultWorkspaceShellPersistedState,
  migrateWorkspaceShellPersistedState,
  retainedWorkspaceProjects,
  syncWorkspaceShellState,
  useWorkspaceShellStore,
  workspaceForCustomer,
} from "../workspaceShellStore";
import { appAtomRegistry, resetAppAtomRegistryForTests } from "./atomRegistry";
import { environmentTagPreferencesAtom } from "./environmentTags";
import { readModelStateAtom } from "./readModel";
import { projectsAtom, threadsAtom } from "./threads";
import {
  initializeWorkspaceShellState,
  workspaceShellActions,
  workspaceShellAtom,
} from "./workspaceShell";

const profile = { name: "Acme", machineIds: ["host-a"], localProjectIds: ["tools"] };
const project = (environment: string, id: string) =>
  ({ environmentId: EnvironmentId.make(environment), id: ProjectId.make(id) }) as Project;
const projects = [
  project("local", "tools"),
  project("local", "private"),
  project("host-a", "private"),
  project("host-b", "tools"),
];
const threads = projects.map(
  ({ environmentId, id }) =>
    ({
      id: ThreadId.make("same-id"),
      projectId: id,
      environmentId,
    }) as Thread,
);

beforeEach(() => {
  vi.stubGlobal("window", { localStorage: createMemoryStorage() });
  resetAppAtomRegistryForTests();
  appAtomRegistry.set(environmentTagPreferencesAtom, {
    primaryEnvironmentId: "local",
    remoteTags: new Map(),
  });
  appAtomRegistry.set(readModelStateAtom, { projects, threads, threadsHydrated: true });
});
afterEach(() => {
  for (const { id } of getCustomerProfiles().profiles)
    if (id !== PERSONAL_PROFILE_ID) deleteCustomerProfile(id);
  resetAppAtomRegistryForTests();
  vi.unstubAllGlobals();
});

it("scopes live selectors by both machine and project without destroying the full shell", () => {
  const stop = appAtomRegistry.subscribe(projectsAtom, () => {});
  expect(appAtomRegistry.get(projectsAtom)).toBe(projects);
  const customer = createCustomerProfile(profile, { activate: true });
  expect(appAtomRegistry.get(projectsAtom)).toEqual([projects[0], projects[2]]);
  expect(appAtomRegistry.get(threadsAtom)).toEqual([threads[0], threads[2]]);
  const selected = appAtomRegistry.get(projectsAtom);
  appAtomRegistry.update(readModelStateAtom, (current) => ({ ...current, threads: [...threads] }));
  expect(appAtomRegistry.get(projectsAtom)).toBe(selected);
  updateCustomerProfile(customer.id, { ...profile, machineIds: [], localProjectIds: [] });
  expect(appAtomRegistry.get(threadsAtom)).toEqual([]);
  expect(appAtomRegistry.get(projectsAtom)).toEqual([]);
  expect(appAtomRegistry.get(readModelStateAtom).projects).toBe(projects);
  switchCustomerProfile(PERSONAL_PROFILE_ID);
  expect(appAtomRegistry.get(projectsAtom)).toBe(projects);
  expect(appAtomRegistry.get(threadsAtom)).toEqual(threads);
  stop();
});

it("restores the active tab and the right thread for a project shared by two profiles", () => {
  const original = useWorkspaceShellStore.getState();
  const detach = initializeWorkspaceShellState();
  const session = () => appAtomRegistry.get(workspaceShellAtom).session;
  const shared = ProjectId.make("tools");
  const other = ProjectId.make("private");
  try {
    workspaceShellActions.openProject(shared);
    workspaceShellActions.rememberThread(shared, ThreadId.make("personal-thread"));
    workspaceShellActions.openProject(other);
    const personalSession = session();
    const customer = createCustomerProfile(profile, { activate: true });
    expect(session().openProjectIds).toEqual([]);
    workspaceShellActions.openProject(shared);
    workspaceShellActions.rememberThread(shared, ThreadId.make("customer-thread"));
    switchCustomerProfile(PERSONAL_PROFILE_ID);
    expect(session()).toEqual(personalSession);
    expect(session().activeProjectId).toBe(other);
    expect(session().rememberedThreadIdByProjectId[shared]).toBe("personal-thread");
    switchCustomerProfile(customer.id);
    expect(session().openProjectIds).toEqual([shared]);
    expect(session().activeProjectId).toBe(shared);
    expect(session().rememberedThreadIdByProjectId[shared]).toBe("customer-thread");
  } finally {
    detach();
    useWorkspaceShellStore.setState(original, true);
  }
});

it("restores independent session tabs, pending tabs and thread pointers through persistence", () => {
  const state = createDefaultWorkspaceShellPersistedState();
  const tools = ProjectId.make("tools");
  const privateProject = ProjectId.make("private");
  state.session = {
    ...state.session,
    openProjectIds: [tools, privateProject],
    activeProjectId: privateProject,
    rememberedThreadIdByProjectId: { [privateProject]: ThreadId.make("personal-thread") },
  };
  expect(workspaceForCustomer(state, getCustomerProfiles())).toBeNull();
  const customer = createCustomerProfile(profile, { activate: true });
  const customerShell = { ...state, ...workspaceForCustomer(state, getCustomerProfiles()) };
  expect(customerShell.session.openProjectIds).toEqual([]);
  customerShell.session = {
    ...customerShell.session,
    openProjectIds: [tools],
    activeProjectId: tools,
    pendingTabIds: ["draft-tab"],
    rememberedThreadIdByProjectId: { [tools]: ThreadId.make("customer-thread") },
  };
  const synced = syncWorkspaceShellState(customerShell, [projects[0]!], []);
  expect(
    retainedWorkspaceProjects(synced.session.openProjectIds, synced.profileWorkspaces),
  ).toEqual([tools, privateProject]);
  const restored = migrateWorkspaceShellPersistedState(JSON.parse(JSON.stringify(synced)), 2);
  switchCustomerProfile(PERSONAL_PROFILE_ID);
  const personal = { ...restored, ...workspaceForCustomer(restored, getCustomerProfiles()) };
  expect(personal.session).toEqual(state.session);
  switchCustomerProfile(customer.id);
  const returned = { ...personal, ...workspaceForCustomer(personal, getCustomerProfiles()) };
  expect(returned.session).toEqual(synced.session);
  deleteCustomerProfile(customer.id);
  const final = workspaceForCustomer(returned, getCustomerProfiles());
  expect(final?.session).toEqual(state.session);
  expect(final?.profileWorkspaces?.inactive).toEqual({});
});
