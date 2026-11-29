import { selectWorkspaceBranch } from "./workspaceBranchSelection";
import { refreshVcsBranch, useVcsBranch } from "../hooks/useVcsBranch";
import type { GitBranch } from "@tabs/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDownIcon,
  CloudIcon,
  GitBranchIcon,
  GitForkIcon,
  GitPullRequestIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";

import {
  gitBranchesQueryOptions,
  gitQueryKeys,
  gitStatusQueryOptions,
  invalidateGitQueries,
} from "../lib/gitReactQuery";
import { toGitUserFacingErrorMessage } from "../lib/gitErrorMessages";
import { environmentApi } from "../connection/environmentApiRegistry";
import { parsePullRequestReference } from "../pullRequestReference";
import {
  dedupeRemoteBranchesWithLocalMatches,
  deriveLocalBranchNameFromRemoteRef,
  EnvMode,
  resolveBranchToolbarValue,
} from "./BranchToolbar.logic";
import { Button } from "./ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
} from "./ui/combobox";
import { toastManager } from "./ui/toast";
import { Switch } from "./ui/switch";

interface BranchToolbarBranchSelectorProps {
  activeProjectCwd: string;
  activeThreadBranch: string | null;
  activeWorktreePath: string | null;
  branchCwd: string | null;
  environmentId?: string | undefined;
  effectiveEnvMode: EnvMode;
  envLocked: boolean;
  onSetThreadBranch: (branch: string | null, worktreePath: string | null) => Promise<boolean>;
  onPrepareBranchChange: () => Promise<boolean>;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest?: () => void;
  /** "studio" is the Labs composer look; the logic is the same. */
  look?: "classic" | "studio";
}

function toBranchActionErrorMessage(error: unknown): string {
  return toGitUserFacingErrorMessage(error);
}

function getBranchTriggerLabel(input: {
  activeWorktreePath: string | null;
  effectiveEnvMode: EnvMode;
  resolvedActiveBranch: string | null;
}): string {
  const { activeWorktreePath, effectiveEnvMode, resolvedActiveBranch } = input;
  if (!resolvedActiveBranch) {
    return "Select branch";
  }
  if (effectiveEnvMode === "worktree" && !activeWorktreePath) {
    return `From ${resolvedActiveBranch}`;
  }
  return resolvedActiveBranch;
}

export function BranchToolbarBranchSelector({
  activeProjectCwd,
  activeThreadBranch,
  activeWorktreePath,
  branchCwd,
  environmentId,
  effectiveEnvMode,
  envLocked,
  onSetThreadBranch,
  onPrepareBranchChange,
  onCheckoutPullRequestRequest,
  onComposerFocusRequest,
  look = "classic",
}: BranchToolbarBranchSelectorProps) {
  const studio = look === "studio";
  const queryClient = useQueryClient();
  const [isBranchMenuOpen, setIsBranchMenuOpen] = useState(false);
  const [branchQuery, setBranchQuery] = useState("");
  const deferredBranchQuery = useDeferredValue(branchQuery);

  const branchesQuery = useQuery(gitBranchesQueryOptions(branchCwd, environmentId));
  const liveBranch = useVcsBranch(branchCwd, environmentId);
  const branchStatusQuery = useQuery(
    gitStatusQueryOptions(liveBranch === null ? branchCwd : null, environmentId),
  );
  const startFromRemote = activeThreadBranch?.startsWith("refs/remotes/") ?? false;
  const rawBranches = branchesQuery.data?.branches ?? [];
  const branches = useMemo(
    () =>
      startFromRemote
        ? rawBranches.filter((branch) => branch.isRemote)
        : dedupeRemoteBranchesWithLocalMatches(rawBranches),
    [rawBranches, startFromRemote],
  );
  const currentGitBranch =
    liveBranch !== null
      ? liveBranch.refName
      : (branchStatusQuery.data?.branch ?? branches.find((branch) => branch.current)?.name ?? null);
  const selectingWorktreeBase = effectiveEnvMode === "worktree" && activeWorktreePath === null;
  const unavailableWorktree = activeWorktreePath !== null && liveBranch?.isRepo === false;
  const detachedHead = liveBranch?.isRepo === true && liveBranch.refName === null;
  const canonicalActiveBranch =
    (detachedHead && !selectingWorktreeBase) || unavailableWorktree
      ? null
      : resolveBranchToolbarValue({
          envMode: effectiveEnvMode,
          activeWorktreePath,
          activeThreadBranch: activeThreadBranch?.replace(/^refs\/remotes\//, "") ?? null,
          currentGitBranch,
        });
  const branchNames = useMemo(() => branches.map((branch) => branch.name), [branches]);
  const branchByName = useMemo(
    () => new Map(branches.map((branch) => [branch.name, branch] as const)),
    [branches],
  );
  const trimmedBranchQuery = branchQuery.trim();
  const deferredTrimmedBranchQuery = deferredBranchQuery.trim();
  const normalizedDeferredBranchQuery = deferredTrimmedBranchQuery.toLowerCase();
  const prReference = parsePullRequestReference(trimmedBranchQuery);
  const isSelectingWorktreeBase =
    effectiveEnvMode === "worktree" && !envLocked && !activeWorktreePath;
  const checkoutPullRequestItemValue =
    prReference && onCheckoutPullRequestRequest ? `__checkout_pull_request__:${prReference}` : null;
  const canCreateBranch = !isSelectingWorktreeBase && trimmedBranchQuery.length > 0;
  const hasExactBranchMatch = branchByName.has(trimmedBranchQuery);
  const createBranchItemValue = canCreateBranch
    ? `__create_new_branch__:${trimmedBranchQuery}`
    : null;
  const branchPickerItems = useMemo(() => {
    // The studio look lists the current branch first, then local, then remote, and offers
    // "create" at the top as soon as a new name is typed.
    const items = studio
      ? [
          ...branches.filter((branch) => branch.current).map((branch) => branch.name),
          ...branches
            .filter((branch) => !branch.current && !branch.isRemote)
            .map((branch) => branch.name),
          ...branches
            .filter((branch) => !branch.current && branch.isRemote)
            .map((branch) => branch.name),
        ]
      : [...branchNames];
    if (createBranchItemValue && !hasExactBranchMatch) {
      if (studio) items.unshift(createBranchItemValue);
      else items.push(createBranchItemValue);
    }
    if (checkoutPullRequestItemValue) {
      items.unshift(checkoutPullRequestItemValue);
    }
    return items;
  }, [
    branchNames,
    branches,
    checkoutPullRequestItemValue,
    createBranchItemValue,
    hasExactBranchMatch,
    studio,
  ]);
  const filteredBranchPickerItems = useMemo(
    () =>
      normalizedDeferredBranchQuery.length === 0
        ? branchPickerItems
        : branchPickerItems.filter((itemValue) => {
            if (createBranchItemValue && itemValue === createBranchItemValue) return true;
            return itemValue.toLowerCase().includes(normalizedDeferredBranchQuery);
          }),
    [branchPickerItems, createBranchItemValue, normalizedDeferredBranchQuery],
  );
  const [resolvedActiveBranch, setOptimisticBranch] = useOptimistic(
    canonicalActiveBranch,
    (_currentBranch: string | null, optimisticBranch: string | null) => optimisticBranch,
  );
  const [isBranchActionPending, startBranchActionTransition] = useTransition();
  const shouldVirtualizeBranchList = filteredBranchPickerItems.length > 40;

  const runBranchAction = (action: () => Promise<void>) => {
    startBranchActionTransition(async () => {
      await action().catch(() => undefined);
      await invalidateGitQueries(queryClient).catch(() => undefined);
    });
  };

  const selectBranch = (branch: GitBranch) => {
    if (!branchCwd || isBranchActionPending) return;

    // In new-worktree mode, selecting a branch sets the base branch.
    if (isSelectingWorktreeBase) {
      onSetThreadBranch(branch.name, null);
      setIsBranchMenuOpen(false);
      onComposerFocusRequest?.();
      return;
    }

    setIsBranchMenuOpen(false);
    onComposerFocusRequest?.();
    runBranchAction(async () => {
      const next = await selectWorkspaceBranch({
        branch,
        projectCwd: activeProjectCwd,
        activeWorktreePath,
        environmentId,
        prepare: onPrepareBranchChange,
        setThreadBranch: onSetThreadBranch,
      });
      if (next) setOptimisticBranch(next);
    });
  };

  const createBranch = (rawName: string) => {
    const name = rawName.trim();
    if (!branchCwd || !name || isBranchActionPending) return;

    setIsBranchMenuOpen(false);
    onComposerFocusRequest?.();

    runBranchAction(async () => {
      if (!(await onPrepareBranchChange())) return;
      const api = await environmentApi(environmentId);
      setOptimisticBranch(name);

      try {
        await api.git.createBranch({ cwd: branchCwd, branch: name });
        try {
          await api.git.checkout({ cwd: branchCwd, branch: name });
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Failed to checkout branch.",
            description: toBranchActionErrorMessage(error),
          });
          return;
        }
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Failed to create branch.",
          description: toBranchActionErrorMessage(error),
        });
        return;
      }

      if (!(await onSetThreadBranch(name, activeWorktreePath))) return;
      setOptimisticBranch(name);
      setBranchQuery("");
    });
  };

  useEffect(() => {
    if (
      effectiveEnvMode !== "worktree" ||
      activeWorktreePath ||
      activeThreadBranch ||
      !currentGitBranch
    ) {
      return;
    }
    onSetThreadBranch(currentGitBranch, null);
  }, [
    activeThreadBranch,
    activeWorktreePath,
    currentGitBranch,
    effectiveEnvMode,
    onSetThreadBranch,
  ]);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      setIsBranchMenuOpen(open);
      if (!open) {
        setBranchQuery("");
        return;
      }
      refreshVcsBranch(branchCwd, environmentId);
      void queryClient.invalidateQueries({
        queryKey: gitQueryKeys.branches(branchCwd),
      });
    },
    [branchCwd, environmentId, queryClient],
  );

  const branchListScrollElementRef = useRef<HTMLDivElement | null>(null);
  const branchListVirtualizer = useVirtualizer({
    count: filteredBranchPickerItems.length,
    estimateSize: (index) =>
      filteredBranchPickerItems[index] === checkoutPullRequestItemValue ? 44 : 28,
    getScrollElement: () => branchListScrollElementRef.current,
    overscan: 12,
    enabled: isBranchMenuOpen && shouldVirtualizeBranchList,
    initialRect: {
      height: 224,
      width: 0,
    },
  });
  const virtualBranchRows = branchListVirtualizer.getVirtualItems();
  const setBranchListRef = useCallback(
    (element: HTMLDivElement | null) => {
      branchListScrollElementRef.current =
        (element?.parentElement as HTMLDivElement | null) ?? null;
      if (element) {
        branchListVirtualizer.measure();
      }
    },
    [branchListVirtualizer],
  );

  useEffect(() => {
    if (!isBranchMenuOpen || !shouldVirtualizeBranchList) return;
    queueMicrotask(() => {
      branchListVirtualizer.measure();
    });
  }, [
    branchListVirtualizer,
    filteredBranchPickerItems.length,
    isBranchMenuOpen,
    shouldVirtualizeBranchList,
  ]);

  const triggerLabel = unavailableWorktree
    ? "Worktree unavailable"
    : detachedHead && !selectingWorktreeBase && resolvedActiveBranch === null
      ? "Detached HEAD"
      : getBranchTriggerLabel({
          activeWorktreePath,
          effectiveEnvMode,
          resolvedActiveBranch,
        });

  function renderPickerItem(itemValue: string, index: number, style?: CSSProperties) {
    if (checkoutPullRequestItemValue && itemValue === checkoutPullRequestItemValue) {
      return (
        <ComboboxItem
          hideIndicator
          key={itemValue}
          index={index}
          value={itemValue}
          style={style}
          onClick={() => {
            if (!prReference || !onCheckoutPullRequestRequest) {
              return;
            }
            setIsBranchMenuOpen(false);
            setBranchQuery("");
            onComposerFocusRequest?.();
            onCheckoutPullRequestRequest(prReference);
          }}
        >
          <div className="flex min-w-0 items-center gap-2 py-1">
            {studio && <GitPullRequestIcon className="size-3.5 shrink-0 text-muted-foreground" />}
            <div className="flex min-w-0 flex-col items-start">
              <span className="truncate font-medium">
                {studio ? "Check out this pull request" : "Checkout Pull Request"}
              </span>
              <span className="truncate text-muted-foreground text-xs">{prReference}</span>
            </div>
          </div>
        </ComboboxItem>
      );
    }
    if (createBranchItemValue && itemValue === createBranchItemValue) {
      return (
        <ComboboxItem
          hideIndicator
          key={itemValue}
          index={index}
          value={itemValue}
          style={style}
          onClick={() => createBranch(trimmedBranchQuery)}
        >
          {studio ? (
            <span className="branch-studio-create">
              <PlusIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Create <strong>{trimmedBranchQuery}</strong>
              </span>
              {resolvedActiveBranch && (
                <span className="shrink-0 text-muted-foreground">from {resolvedActiveBranch}</span>
              )}
            </span>
          ) : (
            <span className="truncate">Create new branch "{trimmedBranchQuery}"</span>
          )}
        </ComboboxItem>
      );
    }

    const branch = branchByName.get(itemValue);
    if (!branch) return null;

    const hasSecondaryWorktree = branch.worktreePath && branch.worktreePath !== activeProjectCwd;
    const badge = branch.current
      ? "current"
      : hasSecondaryWorktree
        ? "worktree"
        : branch.isRemote
          ? "remote"
          : branch.isDefault
            ? "default"
            : null;
    return (
      <ComboboxItem
        hideIndicator
        key={itemValue}
        index={index}
        value={itemValue}
        className={itemValue === resolvedActiveBranch ? "bg-accent text-foreground" : undefined}
        style={style}
        onClick={() => selectBranch(branch)}
      >
        {studio ? (
          <div className="flex w-full min-w-0 items-center gap-2">
            {hasSecondaryWorktree ? (
              <GitForkIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : branch.isRemote ? (
              <CloudIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : (
              <GitBranchIcon
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            )}
            <span className="min-w-0 flex-1 truncate">{itemValue}</span>
            {badge && <span className="branch-studio-badge">{badge}</span>}
          </div>
        ) : (
          <div className="flex w-full items-center justify-between gap-2">
            <span className="truncate">{itemValue}</span>
            {badge && (
              <span className="shrink-0 text-[10px] text-muted-foreground/45">{badge}</span>
            )}
          </div>
        )}
      </ComboboxItem>
    );
  }

  return (
    <Combobox
      items={branchPickerItems}
      filteredItems={filteredBranchPickerItems}
      autoHighlight
      virtualized={shouldVirtualizeBranchList}
      onItemHighlighted={(_value, eventDetails) => {
        if (!isBranchMenuOpen || eventDetails.index < 0) return;
        branchListVirtualizer.scrollToIndex(eventDetails.index, { align: "auto" });
      }}
      onOpenChange={handleOpenChange}
      open={isBranchMenuOpen}
      value={resolvedActiveBranch}
    >
      <ComboboxTrigger
        render={<Button aria-label="Branch or worktree" variant="ghost" size="xs" />}
        className={
          studio ? "branch-studio-chip" : "text-muted-foreground/70 hover:text-foreground/80"
        }
        disabled={(branchesQuery.isLoading && branches.length === 0) || isBranchActionPending}
      >
        {studio && <GitBranchIcon className="size-3.5" aria-hidden="true" />}
        <span className="max-w-[240px] truncate">{triggerLabel}</span>
        <ChevronDownIcon />
      </ComboboxTrigger>
      <ComboboxPopup
        align={studio ? "start" : "end"}
        side="top"
        className={studio ? "branch-studio-popup w-96" : "w-80"}
      >
        <div className={studio ? "branch-studio-search" : "flex items-center gap-1 border-b p-1"}>
          {studio && (
            <SearchIcon
              className="ml-2 size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          )}
          <ComboboxInput
            className="flex-1 rounded-control [&_input]:font-sans"
            inputClassName="ring-0"
            placeholder={studio ? "Find a branch, or type a new name" : "Search branches..."}
            showTrigger={false}
            size="sm"
            value={branchQuery}
            onChange={(event) => setBranchQuery(event.target.value)}
          />
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Close branch picker"
            onClick={() => {
              setIsBranchMenuOpen(false);
              setBranchQuery("");
              onComposerFocusRequest?.();
            }}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
        <ComboboxEmpty>
          {studio
            ? isSelectingWorktreeBase
              ? "No branch by that name to start the worktree from."
              : "No branch by that name."
            : "No branches found."}
        </ComboboxEmpty>

        <ComboboxList ref={setBranchListRef} className="max-h-56">
          {shouldVirtualizeBranchList ? (
            <div
              className="relative"
              style={{
                height: `${branchListVirtualizer.getTotalSize()}px`,
              }}
            >
              {virtualBranchRows.map((virtualRow) => {
                const itemValue = filteredBranchPickerItems[virtualRow.index];
                if (!itemValue) return null;
                return renderPickerItem(itemValue, virtualRow.index, {
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                });
              })}
            </div>
          ) : (
            filteredBranchPickerItems.map((itemValue, index) => renderPickerItem(itemValue, index))
          )}
        </ComboboxList>
        {isSelectingWorktreeBase && rawBranches.some((branch) => branch.isRemote) && (
          <label className="flex items-center justify-between gap-3 border-t border-border/50 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-2 font-medium">
              <RefreshCwIcon className="size-3.5 text-muted-foreground/70" aria-hidden="true" />
              Start from remote
            </span>
            <Switch
              aria-label="Start from remote"
              checked={startFromRemote}
              disabled={isBranchActionPending}
              onCheckedChange={(enabled) => {
                const current = canonicalActiveBranch ?? currentGitBranch;
                const remote =
                  rawBranches.find(
                    (branch) =>
                      branch.isRemote &&
                      deriveLocalBranchNameFromRemoteRef(branch.name, branch.remoteName) ===
                        current,
                  ) ?? rawBranches.find((branch) => branch.isRemote);
                if (enabled && remote) {
                  runBranchAction(async () => {
                    await onSetThreadBranch(`refs/remotes/${remote.name}`, null);
                  });
                } else if (!enabled) {
                  runBranchAction(async () => {
                    await onSetThreadBranch(
                      current ? deriveLocalBranchNameFromRemoteRef(current) : currentGitBranch,
                      null,
                    );
                  });
                }
              }}
            />
          </label>
        )}
        {studio && (
          <div className="branch-studio-hint">
            {isSelectingWorktreeBase
              ? "Pick the branch the new worktree starts from."
              : "Enter switches · type a new name to create it · paste a PR link to check it out"}
          </div>
        )}
      </ComboboxPopup>
    </Combobox>
  );
}
