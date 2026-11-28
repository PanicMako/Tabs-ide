import type {
  GitListBranchesResult,
  GitStatusResult,
  NativeApi,
  SourceControlProviderDiscoveryItem,
  SourceControlProviderKind,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
} from "@tabs/contracts";
import { Option } from "effect";

const PUBLISH_PROVIDERS = [
  "github",
  "gitlab",
  "azure-devops",
  "bitbucket",
  "forgejo",
  "gitcafe",
  "tanstack-source",
  "cursor-origin",
] as const satisfies ReadonlyArray<SourceControlProviderKind>;

export type PublishProvider = (typeof PUBLISH_PROVIDERS)[number];
export type OfferedProviders = Readonly<Record<string, boolean>> | undefined;

export function offeredPublishProviders(offered: OfferedProviders) {
  return PUBLISH_PROVIDERS.filter((provider) => offered?.[provider] !== false);
}

export function selectPublishProviders(
  discovery: ReadonlyArray<SourceControlProviderDiscoveryItem>,
  offered: OfferedProviders,
  selected: PublishProvider | null,
) {
  const options = offeredPublishProviders(offered).flatMap((kind) => {
    const provider = discovery.find((item) => item.kind === kind);
    if (!provider) return [];
    const ready = provider.status === "available" && provider.auth.status !== "unauthenticated";
    const hint =
      provider.status === "missing"
        ? provider.installHint
        : (Option.getOrNull(provider.auth.detail) ??
          `Sign in to ${provider.label} on this environment.`);
    return [{ ...provider, kind, ready, hint }];
  });
  const selection =
    options.find((option) => option.kind === selected && option.ready) ??
    options.find((option) => option.ready);
  return { options, selection };
}

export function publishableBranch(
  cwd: string | null,
  status: GitStatusResult | null,
  branches: GitListBranchesResult | null,
): string | null {
  if (!cwd?.trim() || cwd !== cwd.trim() || !branches?.isRepo || branches.hasOriginRemote) {
    return null;
  }
  if (
    !status?.branch ||
    status.hasUpstream ||
    status.operation ||
    status.conflicted?.files.length
  ) {
    return null;
  }
  const current = branches.branches.find((branch) => branch.current);
  // Unborn branches are present in status but may be absent from the refs list.
  return current && current.name !== status.branch ? null : status.branch;
}

export function publishRepositoryPathHint(provider: PublishProvider): string {
  switch (provider) {
    case "azure-devops":
      return "project/repository";
    case "bitbucket":
      return "workspace/repository";
    case "gitlab":
      return "group/subgroup/repository";
    default:
      return "owner/repository";
  }
}

export function validatePublishFields(
  provider: PublishProvider,
  repository: string,
  remote: string,
) {
  const parts = repository.trim().split("/");
  const segmentPattern =
    provider === "azure-devops"
      ? /^[\p{L}\p{N}_.][\p{L}\p{N}_. -]*$/u
      : /^[\p{L}\p{N}_.][\p{L}\p{N}_.-]*$/u;
  const invalidPart = parts.some(
    (part) => !segmentPattern.test(part) || part !== part.trim() || part === "." || part === "..",
  );
  const invalidPath =
    invalidPart || parts.length < 2 || (provider !== "gitlab" && parts.length !== 2);
  const remoteName = remote.trim() || "origin";
  const invalidRemote =
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(remoteName) ||
    remoteName.includes("..") ||
    remoteName.endsWith(".") ||
    remoteName.endsWith(".lock");
  return {
    repositoryError: invalidPath
      ? `Enter a repository path such as ${publishRepositoryPathHint(provider)}.`
      : null,
    remoteError: invalidRemote
      ? "Enter a valid Git remote name, such as origin or upstream."
      : null,
  };
}

export interface PublishTarget {
  readonly environmentId: string | undefined;
  readonly cwd: string;
  readonly branch: string;
}

export class PublishRequestError extends Error {
  constructor(
    message: string,
    readonly stage: "validate" | "created" | "unknown",
  ) {
    super(message);
  }
}

export async function executePublishRepository(
  api: NativeApi,
  target: PublishTarget,
  fields: Omit<SourceControlPublishRepositoryInput, "cwd" | "expectedBranch">,
): Promise<SourceControlPublishRepositoryResult> {
  const { cwd, branch } = target;
  const [status, branches] = await Promise.all([
    api.git.status({ cwd }),
    api.git.listBranches({ cwd }),
  ]);
  if (publishableBranch(cwd, status, branches) !== branch) {
    throw new PublishRequestError(
      "The branch or Git remote changed. Reopen Publish repository after checking the current Git status.",
      "validate",
    );
  }
  try {
    return await api.sourceControl.publishRepository({ ...fields, cwd, expectedBranch: branch });
  } catch (error) {
    const operation =
      typeof error === "object" && error !== null && "operation" in error ? error.operation : null;
    const message = error instanceof Error ? error.message : "The publish request failed.";
    if (message.includes("Unknown request tag: sourceControl.publishRepository")) {
      throw new PublishRequestError(
        "This server does not support publishing repositories.",
        "unknown",
      );
    }
    if (operation === "publishRepository.validate") {
      throw new PublishRequestError(message, "validate");
    }
    if (operation === "publishRepository.push" || operation === "publishRepository.addRemote") {
      throw new PublishRequestError(message, "created");
    }
    throw new PublishRequestError(
      `${message} Check the provider for the repository before trying again.`,
      "unknown",
    );
  }
}
