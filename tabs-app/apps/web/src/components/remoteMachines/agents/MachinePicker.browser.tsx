import "../../../index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useComposerDraftStore } from "~/composerDraftStore";
import {
  createScopedComposerDraftActions,
  initializeComposerDraftsState,
  scopedComposerThreadId,
} from "~/state/composerDrafts";
import { AppAtomRegistryProvider } from "~/state/atomRegistry";
import type { Project, Thread } from "~/types";
import { claimsMachineMention, resolveMentionAtSend } from "./mentionRegistry";

initializeComposerDraftsState();

const route = vi.hoisted(() => ({ threadId: "t1", environmentId: "local" }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useParams: () => route,
  useNavigate: () => () => {},
}));

const fixture = vi.hoisted(() => ({ machines: [] as unknown[], options: [] as unknown[] }));

vi.mock("~/components/BranchToolbarEnvironmentSelector", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/BranchToolbarEnvironmentSelector")>()),
  connectedComposerMachines: () => fixture.options,
}));

vi.mock("./fleet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./fleet")>()),
  useFleet: () => ({
    machines: fixture.machines,
    threads: (fixture.machines as Array<{ threads: unknown[] }>).flatMap((m) => m.threads),
    projects: (fixture.machines as Array<{ projects: unknown[] }>).flatMap((m) => m.projects),
    loaded: true,
  }),
  useOpenThread: () => () => {},
  useStartConversation: () => () => {},
}));

const project = (env: string): Project => ({
  id: ProjectId.make(`p-${env}`),
  environmentId: EnvironmentId.make(env),
  name: "Repo",
  cwd: "/repo",
  defaultModelSelection: null,
  expanded: true,
  scripts: [],
});
const thread = (env: string, running: boolean): Thread =>
  ({
    id: ThreadId.make(`t-${env}`),
    environmentId: EnvironmentId.make(env),
    projectId: ProjectId.make(`p-${env}`),
    title: `Fix on ${env}`,
    createdAt: new Date().toISOString(),
    archivedAt: null,
    activities: [],
    sidebarWork: { running, needsAttention: false, lastSentAt: null, lastCompletedAt: null },
  }) as unknown as Thread;
const machine = (env: string, primary: boolean, status: string) => ({
  environmentId: env,
  label: primary ? "This Mac" : "Studio",
  primary,
  kind: "tabs",
  via: primary ? null : "ssh",
  status,
  error: null,
  version: "1.0.0",
  platform: null,
  projects: [project(env)],
  threads: [thread(env, !primary)],
  working: primary ? [] : [thread(env, true)],
  attention: [],
});

function Registry({ children }: { children: React.ReactNode }) {
  return <AppAtomRegistryProvider>{children}</AppAtomRegistryProvider>;
}

const setDraft = (prompt: string) =>
  createScopedComposerDraftActions(EnvironmentId.make(route.environmentId)).setPrompt(
    ThreadId.make(route.threadId),
    prompt,
  );
const draftPrompt = () =>
  useComposerDraftStore.getState().draftsByThreadId[
    scopedComposerThreadId(EnvironmentId.make(route.environmentId), ThreadId.make(route.threadId))
  ]?.prompt;

afterEach(() => setDraft(""));

function pickerFixture() {
  const machines = [machine("local", true, "connected"), machine("studio", false, "connected")];
  fixture.machines = machines;
  fixture.options = machines.map((m) => ({
    environmentId: m.environmentId,
    label: m.label,
    kind: "tabs",
    project: m.projects[0],
  }));
  return machines;
}

it("lists real machines while typing, applies a finished @name and strips it", async () => {
  const { default: MachinePicker } = await import("./MachinePicker");
  const machines = pickerFixture();
  const onChange = vi.fn(async () => {});
  const props = {
    project: machines[0]!.projects[0]!,
    projects: machines.flatMap((m) => m.projects),
    locked: false,
    onChange,
  };
  setDraft("fix it @stu");
  const view = await render(
    <Registry>
      <MachinePicker {...props} />
    </Registry>,
  );
  await expect.element(page.getByRole("option", { name: /@studio/ })).toBeVisible();
  setDraft("fix it @studio ");
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  expect(draftPrompt()).toBe("fix it");
  await view.unmount();
});

it("claims machine names from the file menu and resolves a trailing @machine at send time", async () => {
  const { default: MachinePicker } = await import("./MachinePicker");
  const machines = pickerFixture();
  setDraft("");
  const view = await render(
    <MachinePicker
      project={machines[0]!.projects[0]!}
      projects={machines.flatMap((m) => m.projects)}
      locked={false}
      onChange={async () => {}}
    />,
  );
  await vi.waitFor(() => expect(claimsMachineMention("stu")).toBe(true));
  expect(claimsMachineMention("src")).toBe(false);
  const routed = resolveMentionAtSend("fix the build @studio");
  expect(routed?.text).toBe("fix the build");
  expect(routed?.target?.environmentId).toBe("studio");
  expect(resolveMentionAtSend("ask @alice")).toBeNull();
  await view.unmount();
  expect(claimsMachineMention("stu")).toBe(false);
  expect(resolveMentionAtSend("fix the build @studio")).toBeNull();
});

it("says why it is unavailable and shows nothing for one machine", async () => {
  const { default: MachinePicker } = await import("./MachinePicker");
  const machines = pickerFixture();
  const view = await render(
    <MachinePicker
      project={machines[0]!.projects[0]!}
      projects={[]}
      locked
      onChange={async () => {}}
    />,
  );
  await expect
    .element(page.getByRole("button", { name: "Run on machine" }))
    .toHaveAttribute("title", "Started conversations stay on their original machine");
  expect(claimsMachineMention("stu")).toBe(false);
  await view.unmount();
  fixture.machines = [machines[0]!];
  const single = await render(
    <MachinePicker project={machines[0]!.projects[0]!} projects={[]} locked={false} />,
  );
  expect(single.container.querySelector("[data-slot=at-machine]")).toBeNull();
  await single.unmount();
});

it("opens from the host shortcut and cycles machines from the cycle shortcut", async () => {
  const { default: MachinePicker } = await import("./MachinePicker");
  const { COMPOSER_CYCLE_HOST_EVENT } =
    await import("~/components/BranchToolbarEnvironmentSelector");
  const { openComposerHostPicker } = await import("~/lib/composerControls");
  const machines = pickerFixture();
  const onChange = vi.fn(async () => {});
  setDraft("");
  const view = await render(
    <MachinePicker
      project={machines[0]!.projects[0]!}
      projects={machines.flatMap((m) => m.projects)}
      locked={false}
      onChange={onChange}
    />,
  );
  expect(openComposerHostPicker(view.container)).toBe(true);
  await expect.element(page.getByRole("option", { name: /@studio/ })).toBeVisible();
  window.dispatchEvent(new Event(COMPOSER_CYCLE_HOST_EVENT));
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith(machines[1]!.projects[0]));
  await view.unmount();
});

it("the palette groups list machines, running work and single-machine projects", async () => {
  const { useAgentsPaletteGroups } = await import("./usePaletteGroups");
  machinesForPalette();
  function Probe() {
    const groups = useAgentsPaletteGroups();
    return (
      <ul>
        {groups.map((group) => (
          <li key={group.value}>{group.label}</li>
        ))}
      </ul>
    );
  }
  const view = await render(<Probe />);
  await expect.element(page.getByText("Running now")).toBeVisible();
  await expect.element(page.getByText("Machines")).toBeVisible();
  await view.unmount();
});

function machinesForPalette() {
  fixture.machines = [machine("local", true, "connected"), machine("studio", false, "connected")];
}
