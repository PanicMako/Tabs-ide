import type { DesktopInstalledExtension, ProjectWorkspaceSettings } from "@tabs/contracts";
import {
  agentNotebookAllowed,
  FIRST_PARTY_NOTEBOOK_EXTENSION_ID,
} from "@tabs/shared/extensionNotebook";
import { isExtensionEnabledForProject } from "@tabs/shared/extensions";
import { compareSemverVersions } from "@tabs/shared/semver";
import { isPrimaryEnvironment } from "~/connection/environmentApiRegistry";
import type { Project } from "~/types";
import { createDefaultProjectWorkspaceSettings, resolveProjectTools } from "~/workspaceShellStore";

const MINIMUM_RELAY_VERSION = "0.2.1";

type RelayDestination =
  | { toolId: string | null; problem?: never }
  | { toolId?: never; problem: string };

export function resolveRelayDestination(
  extensions: readonly DesktopInstalledExtension[],
  project: Pick<Project, "id" | "environmentId"> | null,
  settings?: ProjectWorkspaceSettings,
): RelayDestination {
  const relay = extensions.find((extension) => extension.id === FIRST_PARTY_NOTEBOOK_EXTENSION_ID);
  if (!relay) return { problem: "Install Relay in Settings → Extensions to save here." };
  if (
    compareSemverVersions(relay.manifest.version, MINIMUM_RELAY_VERSION) < 0 ||
    !relay.manifest.capabilities?.includes("agent-notebook")
  ) {
    return {
      problem: `Update Relay to ${MINIMUM_RELAY_VERSION} or later to see saves in All notes.`,
    };
  }
  if (relay.revoked || relay.disabled) {
    return { problem: "Relay is unavailable. Check Settings → Extensions." };
  }
  if (!project) return { toolId: null };
  if (!isPrimaryEnvironment(project.environmentId)) {
    return { problem: "Relay can display notebooks for projects on this desktop." };
  }
  if (!isExtensionEnabledForProject(relay.assignment, project.id)) {
    return { problem: "Relay is off for this project. Choose an enabled project." };
  }
  if (!agentNotebookAllowed(relay.id, relay.assignment, project.id)) {
    return { problem: "Agent notebook is off for this project. Choose an enabled project." };
  }
  const tool = resolveProjectTools(
    settings ?? createDefaultProjectWorkspaceSettings(),
    [relay],
    project.id,
  ).find((candidate) => candidate.kind === "extension" && candidate.extensionToolId === "notebook");
  return tool
    ? { toolId: tool.id }
    : { problem: "Show Relay on this project's toolbar to use it here." };
}
