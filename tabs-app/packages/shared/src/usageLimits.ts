/**
 * Selection and pace maths for the provider limits view, shared by web and
 * mobile so both agree on which providers show, what "ahead of pace" means,
 * and how a reset is phrased.
 *
 * @module usageLimits
 */
import {
  type EnvironmentId,
  type ModelSelection,
  type UsageLimitsReport,
  type ServerSettings,
  ProviderDriverKind,
  type UsageLimitSourceAccount,
  type ProviderInstanceEnvironment,
  type ProviderInstanceId,
  type ProviderConsumeResetCreditInput,
  type ServerProviderSlashCommand,
  isProviderAvailable,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshot,
  type UsageLimitSourceSnapshots,
} from "@tabs/contracts";

import * as DateTime from "effect/DateTime";
import { isLocalLoopbackHost, normalizeHostname } from "./hostClassification.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function parseQuotaEndpoint(raw: string): URL | null {
  const value = raw.trim();
  if (!/^https?:\/\/[^/]/i.test(value) || /[\\\s]/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (!url.host || url.username || url.password) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

/** Keep reverse-proxy paths. Panel fragments and query parameters never travel with the key. */
export function normalizeHubEndpoint(raw: string): string | null {
  const url = parseQuotaEndpoint(raw);
  if (!url) return null;
  const path = url.pathname.replace(/(?:\/management\.html|\/v0\/management)?\/*$/i, "");
  return url.origin + path;
}

/** URLs are public settings. Authentication belongs in the bearer token field. */
export function normalizeHttpQuotaEndpoint(raw: string): string | null {
  const url = parseQuotaEndpoint(raw);
  if (!url) return null;
  for (const key of url.searchParams.keys()) {
    if (
      /(?:key|token|auth|authorization|password|passwd|secret|signature|credential|^sig)$/i.test(
        key,
      )
    )
      return null;
  }
  return url.href;
}

/** A model-specific weekly window cannot block a different or unidentified model. */
export function windowLimitsModel(
  window: Pick<ServerProviderUsageWindow, "id">,
  model: string | null,
): boolean {
  if (!window.id.startsWith("seven_day_")) return true;
  const scope = window.id.slice("seven_day_".length);
  return (
    !!scope &&
    !!model &&
    model
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .includes(scope)
  );
}

/** Usage snapshots can outlive their reset. Only current, model-matching windows count. */
export function exhaustedUsageWindow(
  provider: ServerProvider | undefined,
  now: number,
  model: string,
) {
  const windows = provider?.usageLimits?.windows ?? [];
  const exhausted = windows.filter(
    (window) =>
      (window.usedPercent ?? 0) >= 100 &&
      (window.modelIds === undefined || window.modelIds.includes(model)) &&
      (window.providerIds === undefined ||
        window.providerIds.includes(model.split("/")[0] ?? "")) &&
      (!window.resetsAt ||
        !Number.isFinite(Date.parse(window.resetsAt)) ||
        Date.parse(window.resetsAt) > now),
  );
  switch (provider?.driver) {
    case "claudeAgent": {
      // Extra spend only applies after plan limits. A scoped weekly limit
      // cannot block other models on the same account.
      const rolling = windows.some(({ id }) => id === "five_hour" || id === "seven_day");
      return exhausted.find(
        (window) => !(rolling && window.id === "monthly_spend") && windowLimitsModel(window, model),
      );
    }
    case "cursor": {
      const api = exhausted.find((window) => window.id === "apiPercentUsed");
      const auto = exhausted.find((window) => window.id === "autoPercentUsed");
      return /^(auto|default|grok|composer)/.test(model) ? auto && api : api;
    }
    case "antigravity": {
      const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
      return exhausted.find((window) => {
        const pool = window.id.match(/^(gemini|claude|gpt|3p)-/)?.[1];
        return (
          pool === undefined ||
          family === undefined ||
          pool === family ||
          (pool === "3p" && (family === "claude" || family === "gpt"))
        );
      });
    }
    case "codex": {
      const hasPlanWindows = windows.some(
        (window) => window.id === "primary" || window.id === "secondary",
      );
      return exhausted.find((window) => window.id !== "individual" || !hasPlanWindows);
    }
    case "opencode":
      return exhausted.find(
        (window) => !window.id.startsWith("go_") || model.startsWith("opencode-go/"),
      );
    default:
      return exhausted[0];
  }
}

export function resolveUsageFallback(input: {
  defaultSelection: ModelSelection | null;
  fallbackSelection: ModelSelection | null;
  providers: readonly ServerProvider[];
  now: number;
}): ModelSelection | null {
  const { defaultSelection, fallbackSelection, providers, now } = input;
  if (!defaultSelection || !fallbackSelection) return null;
  const provider = providers.find((item) => item.instanceId === defaultSelection.instanceId);
  if (!exhaustedUsageWindow(provider, now, defaultSelection.model)) return null;
  const fallback = providers.find((item) => item.instanceId === fallbackSelection.instanceId);
  if (
    !fallback?.enabled ||
    !fallback.installed ||
    fallback.auth.status === "unauthenticated" ||
    !isProviderAvailable(fallback) ||
    exhaustedUsageWindow(fallback, now, fallbackSelection.model)
  )
    return null;
  return fallbackSelection;
}

export const CHATGPT_USAGE_URL = "https://chatgpt.com/#settings/Usage";

export function usesChatGptSharing(provider: ServerProvider | null | undefined): boolean {
  return provider?.auth.status === "authenticated" && provider.auth.subscriptionSharing === true;
}

export const CURSOR_USAGE_WINDOWS = [
  {
    id: "totalPercentUsed",
    label: "Overall",
    description: "Combined usage across both allowances, not a third quota.",
  },
  {
    id: "autoPercentUsed",
    label: "Cursor Models",
    description: "Grok and Composer use this first. Auto can use either pool.",
  },
  {
    id: "apiPercentUsed",
    label: "Other Models",
    description: "Claude, GPT, and Gemini use this pool. Grok and Composer fall back here.",
  },
] as const;

export function cursorUsageWindowDetails(id: string) {
  return CURSOR_USAGE_WINDOWS.find((window) => window.id === id);
}

export function cursorUsageWindowRank(id: string): number {
  const rank = CURSOR_USAGE_WINDOWS.findIndex((window) => window.id === id);
  return rank < 0 ? CURSOR_USAGE_WINDOWS.length : rank;
}

/**
 * Providers that belong on the Limits view: enabled, installed, and one whose
 * driver reports subscription usage at all. A driver with no notion of usage
 * never sets `usageLimits`, so it has no row rather than an empty one.
 */
export function providersWithLimits(
  providers: readonly ServerProvider[],
): readonly ServerProvider[] {
  return providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      isProviderAvailable(provider) &&
      provider.usageLimits !== undefined,
  );
}

export interface LimitsGroup {
  readonly environmentId: EnvironmentId;
  /** Null while only one environment is connected; there is nothing to tell apart. */
  readonly environmentLabel: string | null;
  readonly providers: readonly ServerProvider[];
}

/**
 * One group per connected environment with a provider reporting limits.
 * Provider snapshots come from the config stream every client already holds,
 * so opening the view costs no extra request.
 */
export function collectLimitsGroups(
  presentations: ReadonlyMap<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: {
        readonly providers?: readonly ServerProvider[] | undefined;
      } | null;
    }
  >,
): readonly LimitsGroup[] {
  const groups: LimitsGroup[] = [];
  for (const [environmentId, presentation] of presentations) {
    const providers = providersWithLimits(presentation.serverConfig?.providers ?? []);
    if (providers.length === 0) continue;
    groups.push({ environmentId, environmentLabel: presentation.entry.target.label, providers });
  }
  return groups.length > 1 ? groups : groups.map((group) => ({ ...group, environmentLabel: null }));
}

/**
 * Every usage-limit source across connected environments, keyed so two
 * environments pointing at the same hub still get their own rows. The label
 * carries the environment only when more than one environment has sources.
 * A native provider with usable limits takes precedence over the same account
 * in a source, even when it belongs to another connected environment.
 */
export function collectLimitSources(
  presentations: ReadonlyMap<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: {
        readonly providers?: readonly ServerProvider[] | undefined;
        readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
      } | null;
    }
  >,
): ReadonlyArray<
  UsageLimitSourceSnapshot & {
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly hiddenAccountCount: number;
  }
> {
  const resolveKey = limitAccountKeyResolver(presentations);
  const nativeAccounts = new Set<string>();
  for (const presentation of presentations.values()) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const key = resolveKey(nativeReport(provider));
      if (
        key !== null &&
        provider.usageLimits?.windows.length &&
        !provider.usageLimits.unavailable
      ) {
        nativeAccounts.add(key);
      }
    }
  }
  const perEnvironment: Array<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
    readonly sources: UsageLimitSourceSnapshots;
  }> = [];
  for (const [environmentId, presentation] of presentations) {
    const sources = presentation.serverConfig?.usageLimitSources ?? [];
    if (sources.length === 0) continue;
    perEnvironment.push({
      environmentId,
      environmentLabel: presentation.entry.target.label,
      sources,
    });
  }
  const labelEnvironment = perEnvironment.length > 1;
  return perEnvironment.flatMap(({ environmentId, environmentLabel, sources }) =>
    sources.map((source) => {
      const accounts = source.accounts.filter((account) => {
        const key = resolveKey(account);
        return key === null || !nativeAccounts.has(key);
      });
      return {
        ...source,
        accounts,
        hiddenAccountCount: source.accounts.length - accounts.length,
        environmentId,
        key: `${environmentId}:${source.id}`,
        label: labelEnvironment ? `${environmentLabel} · ${source.label}` : source.label,
      };
    }),
  );
}

// Workspace and source identity adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
type LimitPresentations = Parameters<typeof collectLimitSources>[0];
type AccountReport = Pick<UsageLimitSourceAccount, "driver" | "email" | "workspaceId"> & {
  readonly usageLimits?: ServerProviderUsageLimits | undefined;
};

function nativeReport({ driver, auth, usageLimits }: ServerProvider): AccountReport {
  return {
    driver,
    email: auth.email,
    workspaceId:
      "workspaceId" in auth && typeof auth.workspaceId === "string" ? auth.workspaceId : undefined,
    usageLimits,
  };
}

function accountKey(report: AccountReport) {
  const email = report.email?.trim().toLowerCase();
  const fingerprint = report.usageLimits?.credentialFingerprint;
  if (email) return JSON.stringify([report.driver, "email", email]);
  return fingerprint ? JSON.stringify([report.driver, "credential", fingerprint]) : null;
}

/** Never attach an unqualified login or its credits to one of several workspaces.
 * A failed probe still counts when deciding whether the identity is ambiguous. */
function accountKeyResolver(
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
) {
  const workspaces = new Map<string, string | null>();
  const track = (report: AccountReport) => {
    if (!report.workspaceId) return;
    const key = accountKey(report);
    if (!key) return;
    const seen = workspaces.get(key);
    workspaces.set(
      key,
      seen === undefined || seen === report.workspaceId ? report.workspaceId : null,
    );
  };
  for (const provider of providers) if (provider.enabled) track(nativeReport(provider));
  for (const source of sources) if (source.kind === "cliproxy") source.accounts.forEach(track);
  return (report: AccountReport) => {
    const key = accountKey(report);
    if (!key) return null;
    const workspace = report.workspaceId ?? workspaces.get(key);
    return workspace === null ? null : JSON.stringify([key, workspace]);
  };
}

function limitAccountKeyResolver(presentations: LimitPresentations) {
  const hosts = [...presentations.values()];
  return accountKeyResolver(
    hosts.flatMap(({ serverConfig }) => serverConfig?.providers ?? []),
    hosts.flatMap(({ serverConfig }) => serverConfig?.usageLimitSources ?? []),
  );
}

/** IDs are local to the machine. Only an explicit remote endpoint can identify a shared source. */
function sourceIdentity(environmentId: EnvironmentId, source: UsageLimitSourceSnapshot) {
  const url = source.endpoint && parseQuotaEndpoint(source.endpoint);
  if (url && !url.search) {
    const host = normalizeHostname(url.hostname);
    if (
      !isLocalLoopbackHost(host) &&
      !host.endsWith(".localhost") &&
      host !== "0.0.0.0" &&
      host !== "::" &&
      !/^::ffff:(?:7f[\da-f]{2}:|0:0$)/i.test(host)
    ) {
      return JSON.stringify([source.kind, url.origin, url.pathname]);
    }
  }
  return JSON.stringify([source.kind, environmentId, source.id]);
}

const hubRowKey = (identity: string, account: UsageLimitSourceAccount) =>
  JSON.stringify(["hub", identity, account.driver, account.id, account.workspaceId]);

const hubAccountName = (account: UsageLimitSourceAccount) => account.id.replace(/\.json$/i, "");

/** Public HTTP endpoints can be shared across machines. The server omits endpoint for
 * private feeds, which may differ even when they use the same URL. */
export function collectHttpQuotaSources(presentations: LimitPresentations) {
  const readings = new Map<
    string,
    { source: UsageLimitSourceSnapshot; environment: string | null }
  >();
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.kind !== "http" || !source.quotaAccounts?.length) continue;
      const key = sourceIdentity(environmentId, source);
      const seen = readings.get(key);
      readings.set(key, {
        source:
          seen && Date.parse(seen.source.checkedAt) >= Date.parse(source.checkedAt)
            ? seen.source
            : source,
        environment: seen || presentations.size === 1 ? null : presentation.entry.target.label,
      });
    }
  }
  return [...readings].map(([key, { source, environment }]) => ({
    ...source,
    key,
    label: environment ? `${environment} · ${source.label}` : source.label,
  }));
}

/** Display group only. A quota source never creates a runnable provider or a reset action. */
export const HTTP_QUOTA_DRIVER = ProviderDriverKind.make("httpQuota");

/**
 * One subscription account as the pooled views see it, whichever way it was
 * reported. The same email signed in natively on two environments, or reported
 * by a hub as well as natively, is one account: its quota is one bucket, so
 * counting it twice would misstate what is left.
 */
export interface LimitAccount {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  /** The instance's configured name, which is not sensitive; null for hub accounts. */
  readonly displayName: string | null;
  /** The native instance behind the account; null for hub accounts. */
  readonly instanceId: string | null;
  /** 1 for a provider's first account (its default instance), 2 for the next, and so on. */
  readonly ordinal: number;
  /** How many accounts this provider has in view. */
  readonly accountCount: number;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  /** Environments the account is signed in on; empty when only a hub reports it. */
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  /** The hub that reported it, when no environment has it natively. */
  readonly sourceLabel: string | null;
  /** Where the displayed reset credit can be redeemed. */
  readonly redeem: {
    readonly environmentId: EnvironmentId;
    readonly input: ProviderConsumeResetCreditInput;
  } | null;
  readonly limits: ServerProviderUsageLimits;
}

/**
 * Every account with usable windows across the connected environments, one
 * entry per distinct account. The freshest reads supply windows and credits;
 * native instances supply names and environment labels.
 */
export function collectLimitAccounts(
  presentations: Parameters<typeof collectLimitSources>[0],
): readonly LimitAccount[] {
  const resolveKey = limitAccountKeyResolver(presentations);
  const accounts = new Map<string, LimitAccount>();
  const creditSources = new Map<string, LimitAccount>();
  const hubRedeems = new Map<string, LimitAccount>();
  const plans = new Map<string, LimitAccount>();
  const merge = (key: string, next: LimitAccount) => {
    // Redeeming through a hub also clears the routing cooldown that hub holds
    // for the account. Redeeming natively against the same subscription resets
    // it upstream but leaves the hub refusing to route to the account until
    // its own cooldown expires, so a hub target wins the redemption outright
    // while the displayed balance still follows the freshest read.
    const previousHub = hubRedeems.get(key);
    if (
      next.redeem &&
      "sourceId" in next.redeem.input &&
      (!previousHub || Date.parse(next.limits.checkedAt) > Date.parse(previousHub.limits.checkedAt))
    ) {
      hubRedeems.set(key, next);
    }
    const previousCredit = creditSources.get(key);
    if (
      next.limits.resetCredits &&
      (!previousCredit ||
        Date.parse(next.limits.checkedAt) > Date.parse(previousCredit.limits.checkedAt))
    ) {
      creditSources.set(key, next);
    }
    const plan = plans.get(key);
    if (
      next.plan &&
      (!plan || Date.parse(next.limits.checkedAt) > Date.parse(plan.limits.checkedAt))
    ) {
      plans.set(key, next);
    }
    const previous = accounts.get(key);
    if (!previous) {
      accounts.set(key, next);
      return;
    }
    const fresher = Date.parse(next.limits.checkedAt) > Date.parse(previous.limits.checkedAt);
    // Two instances on one machine sharing an account still name it once.
    const environments = [
      ...previous.environments,
      ...next.environments.filter(
        (candidate) =>
          !previous.environments.some((seen) => seen.environmentId === candidate.environmentId),
      ),
    ];
    const winner = fresher ? next : previous;
    // Credits and their redemption target travel together. A failed credit
    // probe must not erase a successful read from another environment.
    const creditSource = creditSources.get(key);
    accounts.set(key, {
      ...previous,
      displayName: previous.displayName ?? next.displayName,
      plan: plans.get(key)?.plan,
      accentColor: previous.accentColor ?? next.accentColor,
      environments,
      // A hub only names the account when no environment has it natively.
      sourceLabel: environments.length > 0 ? null : (previous.sourceLabel ?? next.sourceLabel),
      redeem:
        hubRedeems.get(key)?.redeem ??
        (creditSource ? creditSource.redeem : (winner.redeem ?? previous.redeem ?? next.redeem)),
      limits: {
        ...winner.limits,
        ...(creditSource?.limits.resetCredits
          ? { resetCredits: creditSource.limits.resetCredits }
          : { resetCredits: undefined }),
      },
    });
  };
  for (const [environmentId, presentation] of presentations) {
    const label = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      if (!provider.usageLimits || limitsNotice(provider.usageLimits) !== null) continue;
      merge(
        resolveKey(nativeReport(provider)) ??
          JSON.stringify(["instance", environmentId, provider.instanceId]),
        {
          key: `${environmentId}:${provider.instanceId}`,
          driver: provider.driver,
          displayName: provider.displayName?.trim() || null,
          instanceId: provider.instanceId,
          ordinal: 1,
          accountCount: 1,
          email: provider.auth.email,
          plan: provider.auth.label,
          accentColor: provider.accentColor,
          environments: [{ environmentId, label }],
          sourceLabel: null,
          redeem: { environmentId, input: { instanceId: provider.instanceId } },
          limits: provider.usageLimits,
        },
      );
    }
  }
  // Every hub account, including those a native instance also knows: the hub
  // may hold a fresher read of the same subscription, and the merge above
  // keeps the redeem target consistent with whichever snapshot wins.
  const labelEnvironment = presentations.size > 1;
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.kind !== "cliproxy") continue;
      const identity = sourceIdentity(environmentId, source);
      const sourceLabel = labelEnvironment
        ? `${presentation.entry.target.label} · ${source.label}`
        : source.label;
      for (const account of source.accounts) {
        if (limitsNotice(account.usageLimits) !== null) continue;
        merge(resolveKey(account) ?? hubRowKey(identity, account), {
          key:
            labelEnvironment || account.workspaceId
              ? JSON.stringify([environmentId, source.id, account.id, account.workspaceId])
              : `${source.id}:${account.id}`,
          driver: account.driver,
          displayName: account.email ? null : hubAccountName(account),
          instanceId: null,
          ordinal: 1,
          accountCount: 1,
          email: account.email,
          plan: account.plan,
          accentColor: undefined,
          environments: [],
          sourceLabel,
          redeem: account.usageLimits.resetCredits?.nextCreditId
            ? {
                environmentId,
                input: {
                  sourceId: source.id,
                  accountId: account.id,
                  creditId: account.usageLimits.resetCredits.nextCreditId,
                },
              }
            : null,
          limits: account.usageLimits,
        });
      }
    }
  }
  const result = [...numberAccounts([...accounts.values()])];
  for (const source of collectHttpQuotaSources(presentations)) {
    for (const account of source.quotaAccounts ?? []) {
      if (!account.windows.length) continue;
      result.push({
        key: JSON.stringify([source.key, account.id]),
        driver: HTTP_QUOTA_DRIVER,
        displayName: account.label,
        instanceId: null,
        ordinal: 1,
        accountCount: 1,
        email: undefined,
        plan: undefined,
        accentColor: undefined,
        environments: [],
        sourceLabel: source.label,
        redeem: null,
        limits: { checkedAt: source.checkedAt, windows: account.windows },
      });
    }
  }
  return result;
}

/**
 * Numbers each provider's accounts so two logins of one provider can be told
 * apart: the default instance is 1, the rest follow in the order they appear.
 */
function numberAccounts(accounts: readonly LimitAccount[]): readonly LimitAccount[] {
  const byDriver = new Map<string, LimitAccount[]>();
  for (const account of accounts) {
    const list = byDriver.get(account.driver) ?? [];
    list.push(account);
    byDriver.set(account.driver, list);
  }
  const numbered = new Map<LimitAccount, LimitAccount>();
  for (const [driver, list] of byDriver) {
    const ordered = [
      ...list.filter((account) => account.instanceId === driver),
      ...list.filter((account) => account.instanceId !== driver),
    ];
    ordered.forEach((account, index) =>
      numbered.set(account, { ...account, ordinal: index + 1, accountCount: ordered.length }),
    );
  }
  return accounts.map((account) => numbered.get(account) ?? account);
}

/**
 * The name to show for an account: its own name, or the provider's, with a
 * quiet number when the provider has several ("Antigravity 1", "Antigravity 2").
 * A name that already carries a number is left alone.
 */
export function limitAccountName(
  account: Pick<LimitAccount, "displayName" | "ordinal" | "accountCount">,
  driverLabel: string,
): string {
  const base = account.displayName?.trim() || driverLabel;
  if (account.accountCount < 2 || /\d/.test(base)) return base;
  return `${base} ${account.ordinal}`;
}

/**
 * What the pooled views cannot draw as a bar: a hub that failed to read, a
 * provider whose probe failed. Accounts that can never report (API keys)
 * are left out; there is nothing for the user to act on. The environment
 * is named only when more than one is connected.
 */
export function collectLimitNotices(
  presentations: Parameters<typeof collectLimitSources>[0],
): readonly string[] {
  const label = (environmentLabel: string, subject: string) =>
    presentations.size > 1 ? `${environmentLabel} · ${subject}` : subject;
  const notices = new Set<string>();
  const resolveKey = limitAccountKeyResolver(presentations);
  const shown = new Set<string>();
  const failed = new Map<string, string>();
  for (const [environmentId, presentation] of presentations) {
    const environmentLabel = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      if (!limits || limits.unavailable?.reason === "unsupported") continue;
      const name = label(environmentLabel, provider.displayName?.trim() || String(provider.driver));
      const notice = limitsNotice(limits);
      if (notice) notices.add(`${name}: ${notice}`);
      else {
        const key = resolveKey(nativeReport(provider));
        if (key) shown.add(key);
        if (limits.zeroSpendCap) notices.add(`${name}: ${ZERO_SPEND_NOTICE}`);
      }
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      const name = label(environmentLabel, source.label);
      if (source.error) notices.add(`${name}: ${source.error}`);
      if (source.kind === "http") {
        if (!source.error && !source.quotaAccounts?.length)
          notices.add(`${name}: No accounts reported.`);
        for (const account of source.quotaAccounts ?? []) {
          if (!account.windows.length)
            notices.add(`${name} · ${account.label}: No limits reported.`);
        }
        continue;
      }
      if (!source.error && !source.accounts.length) {
        notices.add(
          source.unreadProviders?.length
            ? `${name}: No Codex, Claude or Grok accounts. Skipped ${source.unreadProviders.join(", ")}.`
            : `${name}: No accounts reported.`,
        );
      }
      const identity = sourceIdentity(environmentId, source);
      for (const account of source.accounts) {
        const key = resolveKey(account) ?? hubRowKey(identity, account);
        const limits = account.usageLimits;
        const notice = limitsNotice(limits);
        const title = hubAccountName(account);
        const subject = `${name} · ${title.includes("@") ? account.driver : title}`;
        if (!notice) {
          shown.add(key);
          if (limits.zeroSpendCap) notices.add(`${subject}: ${ZERO_SPEND_NOTICE}`);
        } else if (limits.unavailable?.reason !== "unsupported" && !failed.has(key)) {
          failed.set(key, `${subject}: ${notice}`);
        }
      }
    }
  }
  for (const [key, notice] of failed) if (!shown.has(key)) notices.add(notice);
  return [...notices];
}

export interface LimitPoolMember {
  readonly account: LimitAccount;
  readonly window: ServerProviderUsageWindow;
}

/**
 * One window id across every account that reports it: the pooled share left,
 * pace against the clock, and the resets in the order they will land, each
 * with the share of the pool it hands back.
 */
export interface LimitPoolWindow {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly members: readonly LimitPoolMember[];
  /** Fixed account positions across rows; a null window leaves a gap. */
  readonly columns: ReadonlyArray<{
    readonly account: LimitAccount;
    readonly window: ServerProviderUsageWindow | null;
  }>;
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly pace: LimitPace | null;
  readonly resets: ReadonlyArray<{
    readonly member: LimitPoolMember;
    readonly at: number;
    /** Percentage points the reset restores, weighted when every plan has a known capacity. */
    readonly restoresPercent: number;
  }>;
}

export interface LimitPool {
  readonly driver: ServerProvider["driver"];
  readonly accounts: readonly LimitAccount[];
  readonly windows: readonly LimitPoolWindow[];
}

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

/**
 * Pool matching windows by kind and id, except for Codex slots where the
 * same allowance can appear as primary or secondary. Keep supplementary
 * credit limits and independent HTTP budgets separate.
 *
 * Accounts and columns share the session reset order, soonest first. When
 * no account reports a session window, use the first window by kind instead.
 * Missing reset times sort last, with account names and keys breaking ties.
 * Each window's reset list still follows its own clock.
 */
export function collectLimitPools(
  accounts: readonly LimitAccount[],
  now: number,
): readonly LimitPool[] {
  const byDriver = new Map<ServerProvider["driver"], LimitAccount[]>();
  for (const account of accounts) {
    const list = byDriver.get(account.driver);
    if (list) list.push(account);
    else byDriver.set(account.driver, [account]);
  }
  return [...byDriver].map(([driver, members]) => {
    const orderWindow = members
      .flatMap((account) => account.limits.windows)
      .sort((left, right) => WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind])[0];
    const orderReset = (account: LimitAccount) => {
      const window = account.limits.windows.find(
        (window) => window.kind === orderWindow?.kind && window.id === orderWindow.id,
      );
      return (window ? resetMillis(window) : null) ?? Number.POSITIVE_INFINITY;
    };
    const sorted = [...members].sort(
      (left, right) =>
        orderReset(left) - orderReset(right) ||
        accountSortName(left).localeCompare(accountSortName(right)) ||
        left.key.localeCompare(right.key),
    );
    return { driver, accounts: sorted, windows: poolWindows(sorted, now) };
  });
}

function accountSortName(account: LimitAccount): string {
  return (account.displayName ?? account.email ?? account.key).toLowerCase();
}

// Pooling adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
// Tabs reports multipliers. Older hosts may use the equivalent tier names.
const CODEX_CAPACITY = new Map([
  ["ChatGPT Plus Subscription", 1],
  ["ChatGPT Pro 5x Subscription", 5],
  ["ChatGPT Pro 20x Subscription", 20],
  ["ChatGPT Pro 100 Subscription", 5],
  ["ChatGPT Pro 200 Subscription", 20],
]);

function poolKey(account: LimitAccount, window: ServerProviderUsageWindow) {
  if (account.driver === HTTP_QUOTA_DRIVER)
    return JSON.stringify([account.key, window.kind, window.id]);
  if (account.driver === "codex" && (window.id === "primary" || window.id === "secondary"))
    return window.kind;
  return `${window.kind}:${window.id}`;
}

function poolMember(account: LimitAccount, reported: ServerProviderUsageWindow, now: number) {
  const spent =
    reported.kind === "session" &&
    account.limits.windows.find(
      (item) =>
        item.usedPercent >= 100 &&
        (account.driver === "claudeAgent"
          ? item.id === "seven_day"
          : account.driver === "codex" &&
            item.kind === "weekly" &&
            (item.id === "primary" || item.id === "secondary")),
    );
  if (!spent) return { account, window: reported, refillPercent: reported.usedPercent };

  const cutoff = Math.max(now, Date.parse(account.limits.checkedAt));
  const session = resetMillis(reported);
  const weekly = resetMillis(spent);
  // If a weekly cap blocks the session, its next usable share depends on
  // which resets first. Missing or stale clocks cannot predict a refill.
  let resetsAt: string | undefined;
  let refillPercent = 0;
  if (session !== null && weekly !== null && session > cutoff && weekly > cutoff) {
    const stillEmpty = reported.usedPercent >= 100 && session > weekly;
    resetsAt = stillEmpty ? reported.resetsAt : spent.resetsAt;
    refillPercent = session <= weekly || stillEmpty ? 100 : 100 - reported.usedPercent;
  }
  return {
    account,
    window: { ...reported, usedPercent: 100, resetsAt, windowDurationMins: undefined },
    refillPercent,
  };
}

function poolWindows(accounts: readonly LimitAccount[], now: number): readonly LimitPoolWindow[] {
  const byKey = new Map<string, ReturnType<typeof poolMember>[]>();
  for (const account of accounts) {
    const seen = new Set<string>();
    for (const window of account.limits.windows) {
      const pooled = poolKey(account, window);
      // Some providers send two windows of the same duration for one account.
      const key = seen.has(pooled) ? `${window.kind}:${window.id}` : pooled;
      seen.add(pooled);
      const member = poolMember(account, window, now);
      const list = byKey.get(key);
      if (list) list.push(member);
      else byKey.set(key, [member]);
    }
  }
  const pools = [...byKey].map(([key, members]): LimitPoolWindow => {
    const memberByAccount = new Map(members.map((member) => [member.account.key, member]));
    const first = members[0]!.window;
    const driver = members[0]!.account.driver;
    const quota = driver === HTTP_QUOTA_DRIVER ? members[0]!.account : null;
    // Unknown plans make the comparison ambiguous. In that case give every
    // account the same weight, including when computing the pace and resets.
    const useCapacity =
      driver === "codex" &&
      (first.kind === "weekly" || first.kind === "session") &&
      members.every(({ account }) => account.plan && CODEX_CAPACITY.has(account.plan));
    const capacity = (account: LimitAccount) =>
      useCapacity ? CODEX_CAPACITY.get(account.plan!)! : 1;
    let used = 0;
    let totalWeight = 0;
    let timedUsed = 0;
    let timedElapsed = 0;
    let timedWeight = 0;
    for (const { account, window } of members) {
      const weight = capacity(account);
      totalWeight += weight;
      used += weight * window.usedPercent;
      const share = elapsedShare(window, now);
      if (share !== null) {
        timedWeight += weight;
        timedUsed += weight * window.usedPercent;
        timedElapsed += weight * share;
      }
    }
    const usedPercent = used / totalWeight;
    const resets = members
      .flatMap((member) => {
        const at = resetMillis(member.window);
        return at === null
          ? []
          : [
              {
                member,
                at,
                restoresPercent: Math.round(
                  (member.refillPercent * capacity(member.account)) / totalWeight,
                ),
              },
            ];
      })
      .sort((left, right) => left.at - right.at);
    return {
      id: quota || driver === "codex" ? key : first.id,
      kind: first.kind,
      label: quota ? `${quota.displayName} · ${first.label}` : first.label,
      members,
      columns: quota
        ? members
        : accounts.map((account) => memberByAccount.get(account.key) ?? { account, window: null }),
      usedPercent: Math.round(usedPercent),
      remainingPercent: Math.round(100 - usedPercent),
      pace: timedWeight ? paceOfShares(timedUsed / timedWeight, timedElapsed / timedWeight) : null,
      resets,
    };
  });
  return pools.sort((left, right) => WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind]);
}

const ZERO_SPEND_NOTICE = "Monthly spend cap is zero.";

/** The one-line status under a provider heading when there are no bars to draw. */
export function limitsNotice(limits: ServerProviderUsageLimits): string | null {
  if (limits.unavailable?.reason === "unsupported") {
    return limits.unavailable.message ?? "This account has no subscription limits.";
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return limits.unavailable.message ?? "Could not read limits.";
  }
  if (limits.windows.length) return null;
  return limits.zeroSpendCap ? ZERO_SPEND_NOTICE : "No limits reported.";
}

/** Quota left in the window, 0..100. Bars and labels show what remains, as Codex does. */
export function remainingPercent(window: ServerProviderUsageWindow): number {
  return Math.round(100 - Math.max(0, Math.min(100, window.usedPercent)));
}

function resetMillis(window: ServerProviderUsageWindow): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

/** Elapsed share of the window, 0..1, or null when its length or reset is unknown. */
export function elapsedShare(window: ServerProviderUsageWindow, now: number): number | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null || window.windowDurationMins === undefined) return null;
  const length = window.windowDurationMins * MINUTE;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
}

export type LimitPace = "ahead" | "on" | "under";

/**
 * Usage against the clock. Spending evenly leaves the same share of quota as
 * there is time left in the window; within five points of that counts as on
 * pace, further ahead means the window may run dry first.
 */
export function paceOf(window: ServerProviderUsageWindow, now: number): LimitPace | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : paceOfShares(window.usedPercent, elapsed);
}

function paceOfShares(usedPercent: number, elapsed: number): LimitPace {
  const gap = usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

/**
 * Where a window is heading if spending carries on at its average rate so far.
 * `runsOut` windows run dry before they reset; `tight` ones finish with under
 * 15% to spare. Very early in a window the rate is noise, so it reads `early`.
 */
export type RunwayVerdict = "exhausted" | "runsOut" | "tight" | "spare" | "early" | "unknown";

export interface WindowRunway {
  readonly verdict: RunwayVerdict;
  readonly remainingPercent: number;
  /** Quota left at reset at the current rate, 0..100; null without a rate. */
  readonly projectedLeftPercent: number | null;
  /** Until the window runs dry at the current rate; only for `runsOut`. */
  readonly runsOutInMs: number | null;
  /** Until the window resets; null without a reset time. */
  readonly resetsInMs: number | null;
}

const RUNWAY_EARLY_SHARE = 0.03;
const RUNWAY_TIGHT_PERCENT = 15;

export function windowRunway(window: ServerProviderUsageWindow, now: number): WindowRunway {
  const used = Math.max(0, Math.min(100, window.usedPercent));
  const remaining = remainingPercent(window);
  const resetsAt = resetMillis(window);
  const resetsInMs = resetsAt === null ? null : Math.max(0, resetsAt - now);
  const base = { remainingPercent: remaining, resetsInMs };
  if (used >= 100) {
    return { ...base, verdict: "exhausted", projectedLeftPercent: 0, runsOutInMs: 0 };
  }
  const elapsed = elapsedShare(window, now);
  if (elapsed === null || window.windowDurationMins === undefined) {
    return { ...base, verdict: "unknown", projectedLeftPercent: null, runsOutInMs: null };
  }
  if (used === 0) {
    return { ...base, verdict: "spare", projectedLeftPercent: 100, runsOutInMs: null };
  }
  if (elapsed < RUNWAY_EARLY_SHARE) {
    return { ...base, verdict: "early", projectedLeftPercent: null, runsOutInMs: null };
  }
  const projectedUsed = used / elapsed;
  if (projectedUsed <= 100) {
    const projectedLeftPercent = Math.round(100 - projectedUsed);
    return {
      ...base,
      verdict: projectedLeftPercent < RUNWAY_TIGHT_PERCENT ? "tight" : "spare",
      projectedLeftPercent,
      runsOutInMs: null,
    };
  }
  const length = window.windowDurationMins * MINUTE;
  const usedPerMs = used / (elapsed * length);
  return {
    ...base,
    verdict: "runsOut",
    projectedLeftPercent: 0,
    runsOutInMs: Math.round((100 - used) / usedPerMs),
  };
}

const RUNWAY_SEVERITY: Record<RunwayVerdict, number> = {
  exhausted: 0,
  runsOut: 1,
  tight: 2,
  early: 3,
  unknown: 3,
  spare: 4,
};

/**
 * Orders runways most urgent first: empty windows, then those running dry
 * soonest, then the least quota left.
 */
export function compareRunways(left: WindowRunway, right: WindowRunway): number {
  return (
    RUNWAY_SEVERITY[left.verdict] - RUNWAY_SEVERITY[right.verdict] ||
    (left.runsOutInMs ?? Infinity) - (right.runsOutInMs ?? Infinity) ||
    left.remainingPercent - right.remainingPercent
  );
}

/** `2h 13m`, `3d 4h`, `12m`. */
export function formatDuration(ms: number): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${remaining > 0 ? Math.max(1, minutes) : 0}m`;
}

/** `resets in 2h 13m`, or null when the window has no reset. */
export function formatResetsIn(window: ServerProviderUsageWindow, now: number): string | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null) return null;
  return resetsAt <= now ? "resets now" : `resets in ${formatDuration(resetsAt - now)}`;
}

/** The command reads the same snapshots as Usage → Limits. */
export const USAGE_LIMITS_COMMAND = {
  name: "usage-limits",
  description: "Show this provider's usage limits",
} satisfies ServerProviderSlashCommand;

/** Handled by the client without sending a turn; anything with arguments stays an ordinary prompt. */
export function isUsageLimitsCommand(prompt: string): boolean {
  return prompt.trim().toLowerCase() === "/usage-limits";
}

type ProviderInstances = ServerSettings["providerInstances"];

// A hub that failed before listing accounts may serve any driver. A failed HTTP
// feed has no such routing authority, even when its accounts are empty.
const unreadableHub = (source: UsageLimitSourceSnapshot) =>
  source.kind === "cliproxy" && source.error !== undefined && !source.accounts.length;

/** Undefined means no override. Null means a route exists but cannot be matched safely. */
export function configuredUsageEndpoint(
  driver: ProviderDriverKind,
  environment: ProviderInstanceEnvironment | undefined,
  config: unknown,
): string | null | undefined {
  const name =
    driver === "claudeAgent"
      ? "ANTHROPIC_BASE_URL"
      : driver === "codex"
        ? "OPENAI_BASE_URL"
        : undefined;
  if (!name) return undefined;
  const entry = environment?.findLast((item) => item.name.toUpperCase() === name);
  if (!entry) return undefined;
  if (
    entry.name !== name ||
    entry.sensitive ||
    entry.valueRedacted ||
    typeof entry.value !== "string"
  )
    return null;
  if (config && typeof config === "object") {
    if (driver === "codex" && "setupMode" in config && config.setupMode === "managed") return null;
    // Native settings or profiles passed at launch can replace the environment's route.
    const args =
      "launchArgs" in config && typeof config.launchArgs === "string" ? config.launchArgs : "";
    if (
      driver === "codex"
        ? /(?:^|\s)["']?(?:--profile|-p|--config|-c)(?:[\s="']|$)/.test(args)
        : /(?:^|\s)["']?--(?:settings|setting-sources)(?:[\s="']|$)/.test(args)
    )
      return null;
  }
  const url = parseQuotaEndpoint(entry.value);
  if (
    !url ||
    url.search ||
    entry.value.includes("#") ||
    /^(?:api\.anthropic\.com|api\.openai\.com|chatgpt\.com)\.?$/i.test(url.hostname)
  )
    return null;
  return normalizeHubEndpoint(url.href);
}

function providerEndpoint(
  instanceId: ProviderInstanceId | undefined,
  driver: ServerProvider["driver"],
  instances: ProviderInstances | undefined,
) {
  const instance = instanceId && instances?.[instanceId];
  return instance && instance.driver === driver
    ? configuredUsageEndpoint(driver, instance.environment, instance.config)
    : undefined;
}

/** Match both stored connections and live snapshots. Prefer an exact route over a /v1 alias. */
export function matchingHubs<
  Source extends {
    readonly kind: string;
    readonly endpoint?: string | undefined;
    readonly origin?: string | undefined;
  },
>(sources: readonly Source[], endpoint: string | null): Source[] {
  if (!endpoint) return [];
  const matching = (url: string) =>
    sources.filter(
      (source) => source.kind === "cliproxy" && (source.endpoint ?? source.origin) === url,
    );
  const exact = matching(endpoint);
  return exact.length || !endpoint.endsWith("/v1") ? exact : matching(endpoint.slice(0, -3));
}

export function instanceHubs(
  provider: ServerProvider,
  sources: UsageLimitSourceSnapshots,
  instances?: ProviderInstances,
) {
  return matchingHubs(
    sources,
    providerEndpoint(provider.instanceId, provider.driver, instances) ?? null,
  );
}

/** The proxy strips context and thinking suffixes when looking up its model.
 * A failed model lookup is inconclusive. A successful empty list serves no requests. */
export function hubRoutes(
  hubs: UsageLimitSourceSnapshots,
  driver: ServerProvider["driver"],
  model: string | null,
  purpose: "display" | "recovery" = "display",
): (account: UsageLimitSourceAccount) => boolean {
  const full = model?.replace(/\[1m\]$/i, "");
  const base = full?.replace(/\([^)]*\)$/, "");
  const accounts = hubs.flatMap((hub) => hub.accounts);
  const slug = base && accounts.some((account) => account.models?.includes(base)) ? base : full;
  const serves = (account: UsageLimitSourceAccount) =>
    !!slug && account.models?.includes(slug) === true;
  const serving = new Set(accounts.filter(serves).map((account) => account.driver));
  // An alias can still show same-driver accounts in a report. Do not schedule
  // work against a deadline for an explicitly different model.
  if (!serving.size) {
    return (account) =>
      account.driver === driver &&
      (purpose === "recovery" && !!model
        ? account.models === undefined
        : account.models?.length !== 0);
  }
  return (account) =>
    account.models ? serves(account) : serving.has(account.driver) || account.driver === driver;
}

function providerRoute(
  driver: ServerProvider["driver"],
  sources: UsageLimitSourceSnapshots,
  instanceId: ProviderInstanceId | undefined,
  model: string | null,
  instances: ProviderInstances | undefined,
) {
  const endpoint = providerEndpoint(instanceId, driver, instances);
  const explicit = endpoint !== undefined;
  const hubs = explicit
    ? matchingHubs(sources, endpoint)
    : sources.filter((source) => source.kind === "cliproxy");
  const matches = explicit
    ? hubRoutes(hubs, driver, model)
    : (account: UsageLimitSourceAccount) => account.driver === driver;
  return { hubs, matches, explicit };
}

export function hasProviderUsageLimits(
  driver: ServerProvider["driver"],
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  instanceId?: ProviderInstanceId,
  model: string | null = null,
  instances?: ProviderInstances,
): boolean {
  if (
    instanceId &&
    sources.some(
      (source) =>
        source.kind === "http" &&
        source.quotaAccounts?.some((account) => account.providerInstanceId === instanceId),
    )
  )
    return true;
  const { hubs, matches, explicit } = providerRoute(driver, sources, instanceId, model, instances);
  if (hubs.some((source) => unreadableHub(source) || source.accounts.some(matches))) return true;
  if (explicit && hubs.length) return false;
  return providersWithLimits(providers).some(
    (provider) => provider.driver === driver && (!explicit || provider.instanceId === instanceId),
  );
}

/** A quota change alone should not republish the model catalog. HTTP coverage
 * names specific instances, even if several use the same driver. */
function commandCoverage(sources: UsageLimitSourceSnapshots) {
  const keys = new Set<string>();
  for (const source of sources) {
    if (source.kind === "http") {
      for (const account of source.quotaAccounts ?? []) {
        if (account.providerInstanceId) keys.add("instance:" + account.providerInstanceId);
      }
    } else if (unreadableHub(source)) keys.add("*");
    else for (const account of source.accounts) keys.add(account.driver);
  }
  return keys;
}

export function sameUsageLimitCommandCoverage(
  previous: UsageLimitSourceSnapshots,
  next: UsageLimitSourceSnapshots,
): boolean {
  const before = commandCoverage(previous);
  const after = commandCoverage(next);
  return before.size === after.size && [...before].every((key) => after.has(key));
}

/** Advertise on workspace catalogs too, which replace the global command list. */
export function withUsageLimitsCommands(
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): ServerProvider[] {
  const coverage = commandCoverage(sources);
  for (const provider of providersWithLimits(providers)) coverage.add(provider.driver);
  return providers.map((provider) => {
    if (
      !coverage.has("*") &&
      !coverage.has(provider.driver) &&
      !coverage.has("instance:" + provider.instanceId)
    )
      return provider;
    const commands = (items: readonly ServerProviderSlashCommand[]) => [
      ...items.filter((command) => command.name !== USAGE_LIMITS_COMMAND.name),
      USAGE_LIMITS_COMMAND,
    ];
    return {
      ...provider,
      slashCommands: commands(provider.slashCommands),
      ...(provider.workspaceSnapshots
        ? {
            workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
              ...snapshot,
              slashCommands: commands(snapshot.slashCommands),
            })),
          }
        : {}),
    };
  });
}

type ReportAccount = UsageLimitsReport["accounts"][number];

function latestReport(current: ReportAccount | undefined, next: ReportAccount) {
  if (!current) return next;
  const usable = !limitsNotice(next.limits);
  if (usable !== !limitsNotice(current.limits)) return usable ? next : current;
  return Date.parse(next.limits.checkedAt) > Date.parse(current.limits.checkedAt) ? next : current;
}

/** A point-in-time report. Restrict a routed instance to accounts on its
 * matching hub, including local readings only for those same subscriptions. */
export function collectProviderUsageLimits(
  instanceId: ProviderInstanceId,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
  model: string | null = null,
  instances?: ProviderInstances,
): UsageLimitsReport | null {
  const selected = providers.find((provider) => provider.instanceId === instanceId);
  if (!selected) return null;
  const { hubs, matches, explicit } = providerRoute(
    selected.driver,
    sources,
    instanceId,
    model,
    instances,
  );
  const resolveKey = accountKeyResolver(providers, sources);
  const native = new Map<string, ReportAccount>();
  const proxied = new Map<string, ReportAccount>();
  const credits = new Map<string, ReportAccount>();
  const redeem = new Map<string, ReportAccount>();
  const notices: string[] = [];
  const record = (rows: Map<string, ReportAccount>, key: string, account: ReportAccount) => {
    rows.set(key, latestReport(rows.get(key), account));
    if (account.limits.resetCredits && !limitsNotice(account.limits)) {
      credits.set(key, latestReport(credits.get(key), account));
      if (account.resetCreditInput && "sourceId" in account.resetCreditInput)
        redeem.set(key, latestReport(redeem.get(key), account));
    }
  };

  for (const source of hubs) {
    const matching = source.accounts.filter(matches);
    for (const account of matching) {
      const key = resolveKey(account) ?? hubRowKey(source.id, account);
      const creditId = account.usageLimits.resetCredits?.nextCreditId;
      record(proxied, key, {
        id: `${source.id}:${account.id}`,
        driver: account.driver,
        label: `${source.label} · ${hubAccountName(account)}`,
        sourceLabel: "CLI Proxy",
        ...(creditId
          ? { resetCreditInput: { sourceId: source.id, accountId: account.id, creditId } }
          : {}),
        ...(account.plan ? { plan: account.plan } : {}),
        ...(account.email ? { email: account.email } : {}),
        limits: account.usageLimits,
      });
    }
    if (source.error && (matching.length || unreadableHub(source)))
      notices.push(`${source.label}: ${source.error}`);
  }

  for (const provider of providersWithLimits(providers)) {
    if (!provider.usageLimits) continue;
    const key = resolveKey(nativeReport(provider)) ?? "instance:" + provider.instanceId;
    if (
      explicit && hubs.length
        ? !proxied.has(key)
        : provider.driver !== selected.driver || (explicit && provider.instanceId !== instanceId)
    )
      continue;
    record(native, key, {
      id: provider.instanceId,
      driver: provider.driver,
      label: `${provider.displayName?.trim() || String(provider.driver)} [${provider.instanceId}]`,
      ...(provider.auth.label ? { plan: provider.auth.label } : {}),
      instanceId: provider.instanceId,
      resetCreditInput: { instanceId: provider.instanceId },
      ...(provider.displayName ? { displayName: provider.displayName } : {}),
      ...(provider.accentColor ? { accentColor: provider.accentColor } : {}),
      ...(provider.auth.email ? { email: provider.auth.email } : {}),
      limits: provider.usageLimits,
    });
  }

  const accounts: ReportAccount[] = [];
  const append = (key: string, row: ReportAccount) => {
    // A native redemption leaves a hub's cooldown intact. Prefer its pinned
    // credit id while showing the most recent balance from either path.
    const balance = credits.get(key);
    const target = redeem.get(key) ?? balance;
    accounts.push(
      balance
        ? {
            ...row,
            limits: { ...row.limits, resetCredits: balance.limits.resetCredits },
            resetCreditInput: target?.resetCreditInput ?? row.resetCreditInput,
          }
        : row,
    );
    if (row.limits.zeroSpendCap && row.limits.windows.length)
      notices.push(`${row.label.includes("@") ? row.driver : row.label}: ${ZERO_SPEND_NOTICE}`);
  };
  for (const [key, row] of native) {
    if (limitsNotice(row.limits)) {
      accounts.push(row);
      continue;
    }
    const hub = proxied.get(key);
    append(key, hub ? { ...row, limits: latestReport(row, hub).limits } : row);
    proxied.delete(key);
  }
  for (const [key, row] of proxied) append(key, row);
  for (const source of sources) {
    if (source.kind !== "http") continue;
    for (const account of source.quotaAccounts ?? []) {
      if (account.providerInstanceId !== instanceId) continue;
      accounts.push({
        id: JSON.stringify(["http", source.id, account.id]),
        driver: selected.driver,
        label: `${source.label} · ${account.label}`,
        sourceLabel: "HTTP",
        limits: { checkedAt: source.checkedAt, windows: account.windows },
      });
    }
  }
  if (!accounts.length && !notices.length) return null;
  return { createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)), accounts, notices };
}
