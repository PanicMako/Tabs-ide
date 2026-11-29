import { EnvironmentId, ProjectId, type DesktopInstalledExtension } from "@tabs/contracts";
import { expect, it } from "vitest";
import { extensionToolbarToolId } from "~/extensionToolbarTools";
import { createDefaultProjectWorkspaceSettings } from "~/workspaceShellStore";
import { resolveRelayDestination } from "./relayDestination";

const project = { id: ProjectId.makeUnsafe("tabs") };
const relay: DesktopInstalledExtension = {
  id: "panicmako.relay",
  source: "exchange",
  registryOrigin: "https://exchange.example",
  manifest: {
    manifestVersion: 1,
    publisher: "panicmako",
    name: "relay",
    displayName: "Relay",
    description: "Project notebook",
    version: "0.2.1",
    engines: { tabs: ">=2.0.0 <3.0.0", api: "^1.11.0" },
    capabilities: ["agent-notebook"],
    contributes: { tools: [{ id: "notebook", label: "Relay", entry: "index.html" }] },
  },
  assignment: {
    extensionId: "panicmako.relay",
    enabledGlobally: true,
    enabledProjectIds: [],
    disabledProjectIds: [],
    defaultProfileId: "default",
    profileIdByProjectId: {},
  },
  profiles: [{ id: "default", label: "Default" }],
};

it("requires the Relay version that shows saves in All notes", () => {
  for (const manifest of [
    { ...relay.manifest, version: "0.1.0", capabilities: [] },
    { ...relay.manifest, version: "0.2.0" },
    { ...relay.manifest, capabilities: [] },
  ]) {
    expect(resolveRelayDestination([{ ...relay, manifest }], project)).toEqual({
      problem: expect.stringContaining("Update Relay to 0.2.1"),
    });
  }
});

it("requires both the project assignment and its Agent notebook toggle", () => {
  const enabled = {
    ...relay,
    assignment: { ...relay.assignment, enabledGlobally: false, enabledProjectIds: [project.id] },
  };
  expect(resolveRelayDestination([enabled], project)).toEqual({
    toolId: extensionToolbarToolId(relay, "notebook"),
  });
  expect(
    resolveRelayDestination([enabled], { id: ProjectId.makeUnsafe("unassigned") }).problem,
  ).toContain("Relay is off");

  const removed = { ...relay.assignment, disabledProjectIds: [project.id] };
  expect(resolveRelayDestination([{ ...relay, assignment: removed }], project).problem).toContain(
    "Relay is off",
  );

  const denied = { ...relay.assignment, agentNotebookDeniedProjectIds: [project.id] };
  expect(resolveRelayDestination([{ ...relay, assignment: denied }], project).problem).toContain(
    "Agent notebook is off",
  );
});

it("requires a Relay view that can open the saved notes", () => {
  const settings = createDefaultProjectWorkspaceSettings();
  const hidden = {
    ...settings,
    tools: [
      ...settings.tools,
      {
        id: extensionToolbarToolId(relay, "notebook"),
        kind: "extension" as const,
        label: "Relay",
        visible: false,
        extensionId: relay.id,
        extensionToolId: "notebook",
      },
    ],
  };
  expect(resolveRelayDestination([relay], project, hidden).problem).toContain("toolbar");
  expect(resolveRelayDestination([{ ...relay, disabled: true }], project).problem).toContain(
    "Relay is unavailable",
  );
  expect(
    resolveRelayDestination([relay], {
      ...project,
      environmentId: EnvironmentId.makeUnsafe("linked"),
    }).problem,
  ).toContain("this desktop");
});
