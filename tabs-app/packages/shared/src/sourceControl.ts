import type {
  RepositoryIdentity,
  SourceControlProviderInfo,
  SourceControlProviderKind,
} from "@tabs/contracts";

export interface ChangeRequestPresentation {
  readonly icon:
    | "github"
    | "gitlab"
    | "forgejo"
    | "gitcafe"
    | "cursor-origin"
    | "azure-devops"
    | "bitbucket"
    | "change-request";
  readonly providerName: string;
  readonly shortName: string;
  readonly longName: string;
  readonly pluralLongName: string;
  readonly providerLongName: string;
  readonly checkoutCommandExample?: string;
  readonly urlExample: string;
}

export interface ChangeRequestTerminology {
  readonly shortLabel: string;
  readonly singular: string;
}

export const DEFAULT_CHANGE_REQUEST_TERMINOLOGY: ChangeRequestTerminology = {
  shortLabel: "PR",
  singular: "pull request",
};

const GITHUB_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "github",
  providerName: "GitHub",
  shortName: "PR",
  longName: "pull request",
  pluralLongName: "pull requests",
  providerLongName: "GitHub pull request",
  checkoutCommandExample: "gh pr checkout 123",
  urlExample: "https://github.com/owner/repo/pull/42",
};

const GITLAB_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "gitlab",
  providerName: "GitLab",
  shortName: "MR",
  longName: "merge request",
  pluralLongName: "merge requests",
  providerLongName: "GitLab merge request",
  checkoutCommandExample: "glab mr checkout 123",
  urlExample: "https://gitlab.com/group/project/-/merge_requests/42",
};

const FORGEJO_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "forgejo",
  providerName: "Forgejo",
  shortName: "PR",
  longName: "pull request",
  pluralLongName: "pull requests",
  providerLongName: "Forgejo pull request",
  checkoutCommandExample: "tea pr checkout 123",
  urlExample: "https://codeberg.org/owner/repo/pulls/42",
};

const GITCAFE_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "gitcafe",
  providerName: "GitCafe",
  shortName: "PR",
  longName: "pull request",
  pluralLongName: "pull requests",
  providerLongName: "GitCafe pull request",
  checkoutCommandExample: "cafe pr checkout 123",
  urlExample: "https://git.cafe/owner/repo/pulls/42",
};

export const TANSTACK_SOURCE_HOST = "source.tanstack.com";

export function tanStackSourceRepositoryPath(value: string): string | null {
  const path = value
    .trim()
    .replace(/^[\/]+|[\/]+$/gu, "")
    .replace(/^(?:@|%40)/iu, "");
  const match = /^([a-z0-9_.-]+)\/([a-z0-9_.-]+)$/iu.exec(path.replace(/\.git$/iu, ""));
  const owner = match?.[1];
  const name = match?.[2];
  return owner && name && owner !== "." && owner !== ".." && name !== "." && name !== ".."
    ? `${owner}/${name}`
    : null;
}

export function parseTanStackSourceRemote(value: string): string | null {
  const url = URL.parse(value.trim());
  return url?.protocol === "https:" &&
    url.host === TANSTACK_SOURCE_HOST &&
    /^\/(?:@|%40)/iu.test(url.pathname)
    ? tanStackSourceRepositoryPath(url.pathname)
    : null;
}

const TANSTACK_SOURCE_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "change-request",
  providerName: "TanStack Source",
  shortName: "PR",
  longName: "pull request",
  pluralLongName: "pull requests",
  providerLongName: "TanStack Source pull request",
  checkoutCommandExample: "src pr checkout 123",
  urlExample: "https://source.tanstack.com/@owner/repo/pull/42",
};

const CURSOR_ORIGIN_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "cursor-origin",
  providerName: "Cursor Origin",
  shortName: "PR",
  longName: "pull request",
  pluralLongName: "pull requests",
  providerLongName: "Cursor Origin pull request",
  checkoutCommandExample: "origin pr checkout 123",
  urlExample: "https://cursor.com/codebase/owner/repo/pull/42",
};

const AZURE_DEVOPS_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "azure-devops",
  providerName: "Azure DevOps",
  shortName: "PR",
  longName: "pull request",
  pluralLongName: "pull requests",
  providerLongName: "Azure DevOps pull request",
  checkoutCommandExample: "az repos pr checkout --id 123",
  urlExample: "https://dev.azure.com/org/project/_git/repo/pullrequest/42",
};

const BITBUCKET_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "bitbucket",
  providerName: "Bitbucket",
  shortName: "PR",
  longName: "pull request",
  pluralLongName: "pull requests",
  providerLongName: "Bitbucket pull request",
  urlExample: "https://bitbucket.org/workspace/repo/pull-requests/42",
};

const GENERIC_CHANGE_REQUEST_PRESENTATION: ChangeRequestPresentation = {
  icon: "change-request",
  providerName: "source control",
  shortName: "change request",
  longName: "change request",
  pluralLongName: "change requests",
  providerLongName: "change request",
  urlExample: "#42",
};

export function resolveChangeRequestPresentation(
  provider: SourceControlProviderInfo | null | undefined,
): ChangeRequestPresentation {
  switch (provider?.kind) {
    case "github":
    case undefined:
      return GITHUB_CHANGE_REQUEST_PRESENTATION;
    case "gitlab":
      return GITLAB_CHANGE_REQUEST_PRESENTATION;
    case "forgejo":
      return FORGEJO_CHANGE_REQUEST_PRESENTATION;
    case "gitcafe":
      return GITCAFE_CHANGE_REQUEST_PRESENTATION;
    case "tanstack-source":
      return TANSTACK_SOURCE_CHANGE_REQUEST_PRESENTATION;
    case "cursor-origin":
      return CURSOR_ORIGIN_CHANGE_REQUEST_PRESENTATION;
    case "azure-devops":
      return AZURE_DEVOPS_CHANGE_REQUEST_PRESENTATION;
    case "bitbucket":
      return BITBUCKET_CHANGE_REQUEST_PRESENTATION;
    case "unknown":
      return GENERIC_CHANGE_REQUEST_PRESENTATION;
  }
}

function resolveChangeRequestPresentationForKind(
  kind: SourceControlProviderKind,
): ChangeRequestPresentation {
  return resolveChangeRequestPresentation({ kind, name: "", baseUrl: "" });
}

export function getChangeRequestTerminology(
  provider: SourceControlProviderInfo | null | undefined,
): ChangeRequestTerminology {
  if (!provider) {
    return DEFAULT_CHANGE_REQUEST_TERMINOLOGY;
  }

  const presentation = resolveChangeRequestPresentation(provider);
  return {
    shortLabel: presentation.shortName,
    singular: presentation.longName,
  };
}

export function getChangeRequestTerminologyForKind(
  kind: SourceControlProviderKind,
): ChangeRequestTerminology {
  const presentation = resolveChangeRequestPresentationForKind(kind);
  return {
    shortLabel: presentation.shortName,
    singular: presentation.longName,
  };
}

const SCP_SSH_REMOTE_PATTERN = /^[a-zA-Z0-9._-]+@([^:/]+):/;

export function isSshRemoteUrl(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim();
  return SCP_SSH_REMOTE_PATTERN.test(trimmed) || trimmed.toLowerCase().startsWith("ssh://");
}

/**
 * Extracts the normalized host used for provider detection. SCP-style and SSH remotes return the
 * hostname only, while other URL schemes retain explicit ports for non-default web endpoints.
 */
function parseRemoteHost(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const scpMatch = SCP_SSH_REMOTE_PATTERN.exec(trimmed);
  if (scpMatch?.[1]) {
    return scpMatch[1].toLowerCase();
  }

  try {
    const url = new URL(trimmed);
    return (url.protocol === "ssh:" ? url.hostname : url.host).toLowerCase();
  } catch {
    return null;
  }
}

function parseHostName(host: string): string {
  try {
    return new URL(`https://${host}`).hostname.toLowerCase();
  } catch {
    return host.replace(/:\d+$/u, "").toLowerCase();
  }
}

function toBaseUrl(host: string): string {
  return `https://${host}`;
}

function hasDnsLabel(host: string, label: string): boolean {
  return host.split(".").includes(label);
}

function isGitHubHost(host: string): boolean {
  return host === "github.com" || hasDnsLabel(host, "github");
}

function isGitLabHost(host: string): boolean {
  return host === "gitlab.com" || hasDnsLabel(host, "gitlab");
}

function isAzureDevOpsHost(host: string): boolean {
  // `ssh.dev.azure.com` is the default Azure DevOps SSH clone host
  // (git@ssh.dev.azure.com:v3/org/project/repo), so match any `*.dev.azure.com`
  // subdomain, not just the bare `dev.azure.com`. Legacy hosts stay under
  // `.visualstudio.com` (including `vs-ssh.visualstudio.com`).
  return (
    host === "dev.azure.com" ||
    host.endsWith(".dev.azure.com") ||
    host.endsWith(".visualstudio.com")
  );
}

function isBitbucketHost(host: string): boolean {
  return host === "bitbucket.org" || hasDnsLabel(host, "bitbucket");
}

export function detectSourceControlProviderFromRemoteUrl(
  remoteUrl: string,
): SourceControlProviderInfo | null {
  const host = parseRemoteHost(remoteUrl);
  if (!host) {
    return null;
  }
  const hostname = parseHostName(host);

  if (host === TANSTACK_SOURCE_HOST && /^https:\/\//iu.test(remoteUrl.trim())) {
    return {
      kind: "tanstack-source",
      name: "TanStack Source",
      baseUrl: `https://${TANSTACK_SOURCE_HOST}`,
    };
  }

  if (hostname === "origin.cursor.com") {
    return {
      kind: "cursor-origin",
      name: "Cursor Origin",
      baseUrl: "https://cursor.com/codebase",
    };
  }

  if (hostname === "git.cafe" || hostname === "staging.git.cafe") {
    return { kind: "gitcafe", name: "GitCafe", baseUrl: `https://${hostname}` };
  }

  if (
    hostname === "codeberg.org" ||
    hasDnsLabel(hostname, "forgejo") ||
    hasDnsLabel(hostname, "gitea")
  ) {
    return {
      kind: "forgejo",
      name: "Forgejo",
      baseUrl: /^https?:/iu.test(remoteUrl.trim())
        ? new URL(remoteUrl.trim()).origin
        : toBaseUrl(host),
    };
  }

  if (isGitHubHost(hostname)) {
    return {
      kind: "github",
      name: hostname === "github.com" ? "GitHub" : "GitHub Self-Hosted",
      baseUrl: toBaseUrl(host),
    };
  }

  if (isGitLabHost(hostname)) {
    return {
      kind: "gitlab",
      name: hostname === "gitlab.com" ? "GitLab" : "GitLab Self-Hosted",
      baseUrl: toBaseUrl(host),
    };
  }

  if (isAzureDevOpsHost(hostname)) {
    return {
      kind: "azure-devops",
      name: "Azure DevOps",
      baseUrl: toBaseUrl(host),
    };
  }

  if (isBitbucketHost(hostname)) {
    return {
      kind: "bitbucket",
      name: hostname === "bitbucket.org" ? "Bitbucket" : "Bitbucket Self-Hosted",
      baseUrl: toBaseUrl(host),
    };
  }

  return {
    kind: "unknown",
    name: host,
    baseUrl: toBaseUrl(host),
  };
}

/**
 * The provider-native repository selector. `displayName` is the full path below the host, which
 * is what nested GitLab groups need; owner/name is the two-segment fallback for identities
 * recorded before that field existed.
 *
 * Azure DevOps is the exception: `az repos pr list --repository` takes a repository name, and
 * takes the organisation and project from the checkout it detects — so the recorded
 * `org/project/_git/repo` path is refused outright and the whole repository reads as
 * unavailable. Its name is the last segment, which is what this hands over.
 *
 * One function because everything downstream is keyed by what it answers: the rows' own
 * `repository`, the per-repository cursors, and the detail and diff reads a row leads to.
 */
export function sourceControlRepositorySelector(
  identity:
    | Pick<RepositoryIdentity, "provider" | "displayName" | "owner" | "name">
    | null
    | undefined,
): string | null {
  if (!identity) return null;
  if (identity.provider === "azure-devops") {
    const segments = (identity.displayName ?? "").split("/").filter((part) => part !== "_git");
    return identity.name || segments.at(-1) || null;
  }
  if (identity.provider === "tanstack-source") {
    return tanStackSourceRepositoryPath(
      identity.displayName ?? `${identity.owner ?? ""}/${identity.name ?? ""}`,
    );
  }
  if (identity.displayName) return identity.displayName;
  return identity.owner && identity.name ? `${identity.owner}/${identity.name}` : null;
}

export function canonicalRepositoryKey(key: string): string {
  return key
    .replace(/^source\.tanstack\.com\/(?:@|%40)/iu, `${TANSTACK_SOURCE_HOST}/`)
    .replace(
      /^(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)\/v3\/([^/]+)\/([^/]+)\/([^/]+)$/u,
      "dev.azure.com/$1/$2/_git/$3",
    )
    .replace(
      /^([^.]+)\.visualstudio\.com\/(?:defaultcollection\/)?([^/]+)\/_git\/([^/]+)$/u,
      "dev.azure.com/$1/$2/_git/$3",
    );
}

export const BITBUCKET_ACCOUNT_EMAIL_MAX_LENGTH = 320;

export interface BitbucketAccountEmailValidationResult {
  readonly valid: boolean;
  readonly normalized: string;
  readonly error: string | null;
}

const BITBUCKET_HEADER_SAFE_ASCII_PATTERN = /^[\x21-\x7e]+$/u;
const BITBUCKET_ACCOUNT_EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/iu;

/**
 * Validates an Atlassian account email used alongside a Bitbucket API token for
 * HTTP Basic authentication. An empty string clears the saved email; non-empty
 * values must be visible ASCII (header-safe for `BitbucketApi`) and a basic
 * `local@domain.tld` address.
 */
export function validateBitbucketAccountEmail(
  value: string,
): BitbucketAccountEmailValidationResult {
  const normalized = value.trim();
  if (normalized.length === 0) {
    return { valid: true, normalized: "", error: null };
  }
  if (normalized.length > BITBUCKET_ACCOUNT_EMAIL_MAX_LENGTH) {
    return {
      valid: false,
      normalized,
      error: `Atlassian account email must be ${BITBUCKET_ACCOUNT_EMAIL_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (!BITBUCKET_HEADER_SAFE_ASCII_PATTERN.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "Atlassian account email must use printable ASCII characters without spaces.",
    };
  }
  const atIndex = normalized.indexOf("@");
  const lastAtIndex = normalized.lastIndexOf("@");
  const domain = atIndex === -1 ? "" : normalized.slice(atIndex + 1);
  if (
    atIndex === -1 ||
    atIndex !== lastAtIndex ||
    !BITBUCKET_ACCOUNT_EMAIL_PATTERN.test(normalized) ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.split(".").some((label) => label.startsWith("-") || label.endsWith("-"))
  ) {
    return {
      valid: false,
      normalized,
      error: "Enter a valid Atlassian account email address (for example, name@company.com).",
    };
  }
  return { valid: true, normalized, error: null };
}
