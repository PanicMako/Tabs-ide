import {
  isProviderAvailable,
  repositoryGroupingKeyOf,
  type EnvironmentId,
  type ModelSelection,
  type ServerProvider,
} from "@tabs/contracts";
import { resolveSelectableModel } from "@tabs/shared/model";
import type { PromptLinkRepository } from "@tabs/shared/promptLinks";
import { canonicalRepositoryKey } from "@tabs/shared/sourceControl";

import type { Project, Thread } from "../../types";

export type PromptLinkProject = Project & { readonly environmentId: EnvironmentId };

export function findPromptLinkProjects(
  projects: readonly Project[],
  threads: readonly Thread[],
  repository: PromptLinkRepository,
  connected: (environmentId: EnvironmentId) => boolean,
  match: "checkout" | "pull-request",
): PromptLinkProject[] {
  const key = `github.com/${repository.owner}/${repository.name}`.toLowerCase();
  const matches = projects.filter((project): project is PromptLinkProject => {
    const identity = project.repositoryIdentity;
    return (
      project.environmentId !== undefined &&
      connected(project.environmentId) &&
      identity != null &&
      (identity.provider === undefined || identity.provider === "github") &&
      canonicalRepositoryKey(
        (match === "checkout"
          ? repositoryGroupingKeyOf(identity)
          : identity.canonicalKey
        ).toLowerCase(),
      ) === key
    );
  });
  const recency = new Map(matches.map((project) => [project, project.updatedAt ?? ""]));
  for (const project of matches) {
    for (const thread of threads) {
      if (thread.environmentId !== project.environmentId || thread.projectId !== project.id)
        continue;
      if (thread.updatedAt && thread.updatedAt > (recency.get(project) ?? "")) {
        recency.set(project, thread.updatedAt);
      }
    }
  }
  return matches.toSorted((left, right) =>
    (recency.get(right) ?? "").localeCompare(recency.get(left) ?? ""),
  );
}

export function resolvePromptLinkModel(
  providers: readonly ServerProvider[],
  requestedProvider: string,
  requestedModel: string | null,
): { readonly selection: ModelSelection; readonly exact: boolean } | null {
  const key = requestedProvider === "claude" ? "claudeagent" : requestedProvider.toLowerCase();
  const usable = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      isProviderAvailable(provider) &&
      (provider.status === "ready" || provider.status === "warning") &&
      provider.auth.status !== "unauthenticated" &&
      provider.auth.status !== "authenticated_unentitled" &&
      provider.capabilities?.agentSessions !== "unsupported" &&
      provider.models.length > 0,
  );
  const provider =
    usable.find((entry) => entry.instanceId.toLowerCase() === key) ??
    usable.find((entry) => entry.driver.toLowerCase() === key);
  if (!provider) return null;
  const model = resolveSelectableModel(provider.driver, requestedModel, provider.models);
  const fallback =
    provider.models.find((candidate) => candidate.isDefault) ??
    provider.models.find((candidate) => !candidate.isCustom) ??
    provider.models[0];
  const selected = model ?? fallback?.slug;
  if (!selected) return null;
  return {
    selection: { instanceId: provider.instanceId, model: selected },
    exact: model !== null || requestedModel === null,
  };
}
