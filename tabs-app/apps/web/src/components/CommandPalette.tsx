import { CustomerProfileSwitcher } from "./CustomerProfileSwitcher";
import { activeCustomerProfile } from "~/connection/customerProfiles";
import {
  projectScopeAtom,
  useCustomerProfiles,
  useMachineQueryKey,
} from "~/state/customerProfiles";
import {
  DEFAULT_MODEL,
  EnvironmentId,
  ThreadId,
  type FilesystemBrowseEntry,
  type ResolvedKeybindingsConfig,
  type SourceControlRepositoryInfo,
} from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { goToSetting, goToSettings } from "~/lib/settingsLayerStore";
import { isElectron } from "~/env";
import { useThreadHistorySearch } from "~/hooks/useThreadHistorySearch";
import { threadFindNavigationState } from "~/lib/threadFindNavigation";
import { SETTINGS_NAV } from "./settings/SettingsNavigation";
import { searchSettings } from "./settings/settingsSearch";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useParams, useRouter } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  CameraIcon,
  FolderIcon,
  FolderPlusIcon,
  SettingsIcon,
  SquarePenIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  LinkIcon,
  PuzzleIcon,
  BrushCleaningIcon,
  BugIcon,
  XIcon,
  PaletteIcon,
  SquareTerminalIcon,
  HistoryIcon,
  BotIcon,
} from "lucide-react";
import { captureDesktopToComposer } from "~/lib/desktopCapture";
import { useInstalledExtensions } from "~/state/extensions";
import { extensionPaletteCommands, summarizePaletteResult } from "~/extensionPaletteCommands";
import { useWorkspaceShellStore } from "~/workspaceShellStore";
import { requestOpenExtensionTool } from "~/extensionToolRequests";
import { useSettings } from "~/hooks/useSettings";
import { useStartEnvironmentTriage, useTriageEnvironment } from "~/hooks/useStartEnvironmentTriage";
import { openSessionSearch } from "./session-search/sessionSearchStore";
import {
  openNewTeammate,
  openTeammatesPanel,
  useTeammatesUiStore,
} from "./teammates/teammatesStore";
import { useTeammatesData } from "./teammates/useTeammates";
import { toastManager } from "./ui/toast";
import { useTerminalQuickCommands } from "~/hooks/useTerminalQuickCommands";
import { quickCommandTitle } from "~/lib/terminalQuickCommands";
import { runTerminalQuickCommand } from "~/terminalQuickCommandRunner";
import { reportQuickCommandFailure } from "./terminal-quick-commands/TerminalQuickCommandsMenu";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Button } from "~/components/ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "~/components/ui/select";
import { Badge } from "~/components/ui/badge";
import {
  GitHubIcon,
  GitLabIcon,
  AzureDevOpsIcon,
  BitbucketIcon,
  ForgejoIcon,
  GitCafeIcon,
  CursorOriginIcon,
  TanStackSourceIcon,
} from "~/components/Icons";
import {
  CommandPaletteFileSearchContext,
  CommandPaletteModeContext,
  CommandPaletteOpenContext,
  IssueIntakeContext,
  OpenAddProjectCommandPaletteProvider,
  type WorkspaceProjectSourceActions,
} from "../commandPaletteContext";
import {
  environmentApi,
  remoteEnvironmentConfigsAtom,
  useEnvironmentKind,
} from "../connection/environmentApiRegistry";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { composerDraftsAtom, scopedComposerThreadId } from "../state/composerDrafts";
import { serverConfigQueryOptions } from "../lib/serverReactQuery";
import {
  useSourceControlDiscovery,
  useSourceControlEnvironmentConfig,
} from "~/lib/sourceControlReactQuery";
import { listManualConnections } from "~/connection/manualConnections";
import { listPeerLinkNames, openLinkedThread } from "~/connection/peerLinks";
import { readNativeApi } from "../nativeApi";
import { projectsAtom } from "../state/threads";
import { tagVisibleThreadsAtom } from "../state/threadVisibility";
import { useKeybindings, useServerConfig } from "../state/settings";
import { useThreadTerminalState } from "../state/terminal";
import { useWorkspaceActiveProjectId } from "../state/workspaceShell";
import { cn, newCommandId, newProjectId } from "../lib/utils";
import { isTerminalFocused } from "../lib/terminalFocus";
import { makeAppModelSelection } from "../modelSelection";
import { resolveShortcutCommand } from "../keybindings";
import {
  ADDON_ICON_CLASS,
  buildBrowseGroups,
  buildProjectActionItems,
  buildRootGroups,
  buildThreadActionItems,
  filterBrowseEntries,
  filterCommandPaletteGroups,
  getCommandPaletteInputPlaceholder,
  getCommandPaletteMode,
  ITEM_ICON_CLASS,
  isProjectCloneProviderOffered,
  PROJECT_CLONE_PROVIDERS,
  type ProjectCloneProvider,
  RECENT_THREAD_LIMIT,
  reduceCommandPaletteUiState,
  resolveCommandPaletteWorkspaceContext,
  resolveEnvironmentLabel,
  resolveThreadSearchScope,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteOpenIntent,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
  type SearchOverlayMode,
  buildThemeSubmenuItem,
} from "./CommandPalette.logic";
import { useTheme } from "../hooks/useTheme";
import { useT } from "../i18n/I18nProvider";
import {
  PICKABLE_THEME_DEFINITIONS,
  THEME_DEFINITIONS,
  type ThemeId,
  type ThemePreference,
} from "../lib/themes";
import { CommandPaletteResults } from "./CommandPaletteResults";
import {
  defaultCloneParent,
  suggestCloneDestination,
  validateCloneSource,
} from "./cloneRepositoryValidation";
import "./project-source-picker.css";
import { ProjectFilePicker } from "./files/ProjectFilePicker";
import { ProjectContentSearchDialog } from "./search/ProjectContentSearchDialog";
import { WorkspaceProjectFavicon } from "./ProjectFavicon";
import { IssueIntakeDialog, type IssueIntakeProject } from "./chat/IssueIntakeDialog";
import { useAgentsPaletteGroups } from "./remoteMachines/agents/usePaletteGroups";
import {
  copyPromptLink,
  draftPromptLinks,
  openCopiedPromptLink,
} from "./promptLinks/copyPromptLink";
import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandInput,
  CommandPanel,
  CommandFooter,
} from "./ui/command";

export function CommandPalette({ children }: { children: ReactNode }) {
  const [issueProject, setIssueProject] = useState<IssueIntakeProject | null>(null);
  const [state, dispatch] = useReducer(reduceCommandPaletteUiState, {
    open: false,
    mode: "command",
    openIntent: null,
  });

  const profile = activeCustomerProfile(useCustomerProfiles());
  const previousProfile = useRef(profile);
  useEffect(() => {
    const previous = previousProfile.current;
    previousProfile.current = profile;
    if (
      previous.id === profile.id &&
      !previous.machineIds?.some((id) => !profile.machineIds?.includes(id)) &&
      !previous.localProjectIds?.some((id) => !profile.localProjectIds?.includes(id))
    )
      return;
    // Discard a previous customer's machine submenus, file lookups and typed query.
    setIssueProject(null);
    dispatch({ _tag: "SetOpen", open: false });
  }, [profile]);

  const toggleOpen = useCallback(() => dispatch({ _tag: "ToggleMode", mode: "command" }), []);
  const openFileSearch = useCallback(() => dispatch({ _tag: "ToggleMode", mode: "files" }), []);
  const openMode = useCallback(
    (mode: SearchOverlayMode) => dispatch({ _tag: "OpenMode", mode }),
    [],
  );
  const openAddProject = useCallback((workspace?: WorkspaceProjectSourceActions) => {
    dispatch({ _tag: "OpenAddProject", ...(workspace ? { workspace } : {}) });
  }, []);
  const clearOpenIntent = useCallback(() => dispatch({ _tag: "ClearOpenIntent" }), []);

  const keybindings = useKeybindings();

  // Track active terminal state from store if route has threadId
  const params = useParams({ strict: false });
  const activeThreadId = (params as any).threadId ?? null;
  const terminalOpen = useThreadTerminalState(activeThreadId)?.terminalOpen ?? false;

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!document.hasFocus()) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen,
          shellChromeFocus: true,
        },
      });
      if (command === "theme.select") {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ _tag: "OpenWithQuery", query: "Switch theme" });
        return;
      }

      if (command === "commandPalette.toggle") {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ _tag: "ToggleMode", mode: "command" });
      } else if (command === "filePicker.toggle") {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ _tag: "ToggleMode", mode: "files" });
      } else if (command === "projectSearch.toggle") {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ _tag: "ToggleMode", mode: "content" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keybindings, terminalOpen]);

  return (
    <OpenAddProjectCommandPaletteProvider openAddProject={openAddProject}>
      <CommandDialog
        open={state.open}
        onOpenChange={(open, eventDetails) => {
          if (!open && eventDetails?.reason === "escape-key" && state.mode !== "command") {
            eventDetails.cancel();
            dispatch({ _tag: "ToggleMode", mode: "command" });
            return;
          }
          dispatch({ _tag: "SetOpen", open });
        }}
      >
        <div className="contents" inert={state.open}>
          <CommandPaletteOpenContext value={state.open}>
            <CommandPaletteFileSearchContext value={openFileSearch}>
              <CommandPaletteModeContext value={openMode}>
                <IssueIntakeContext value={setIssueProject}>{children}</IssueIntakeContext>
              </CommandPaletteModeContext>
            </CommandPaletteFileSearchContext>
          </CommandPaletteOpenContext>
        </div>
        <CommandPaletteDialog
          open={state.open}
          mode={state.mode}
          openIntent={state.openIntent}
          setOpen={(open) => dispatch({ _tag: "SetOpen", open })}
          clearOpenIntent={clearOpenIntent}
          keybindings={keybindings}
          openIssueIntake={setIssueProject}
        />
      </CommandDialog>
      {issueProject ? (
        <IssueIntakeDialog project={issueProject} onClose={() => setIssueProject(null)} />
      ) : null}
    </OpenAddProjectCommandPaletteProvider>
  );
}

function CommandPaletteDialog(props: {
  readonly open: boolean;
  readonly mode: SearchOverlayMode;
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly clearOpenIntent: () => void;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly openIssueIntake: (project: IssueIntakeProject) => void;
}) {
  const t = useT();
  if (!props.open) {
    return null;
  }

  if (props.mode === "files") {
    return (
      <CommandDialogPopup
        aria-label={t("File picker")}
        className="overflow-hidden p-0"
        data-command-palette="true"
        data-palette-mode="files"
        data-testid="command-palette"
      >
        <ProjectFilePicker setOpen={props.setOpen} />
      </CommandDialogPopup>
    );
  }

  if (props.mode === "content") {
    return (
      <CommandDialogPopup
        aria-label={t("Search project contents")}
        className="h-105 overflow-hidden p-0"
        data-command-palette="true"
        data-palette-mode="content"
        data-testid="command-palette"
      >
        <ProjectContentSearchDialog onOpenChange={props.setOpen} />
      </CommandDialogPopup>
    );
  }

  return (
    <OpenCommandPaletteDialog
      openIntent={props.openIntent}
      setOpen={props.setOpen}
      clearOpenIntent={props.clearOpenIntent}
      keybindings={props.keybindings}
      openIssueIntake={props.openIssueIntake}
    />
  );
}

const PROJECT_CLONE_PROVIDER_DETAILS = {
  github: {
    name: "GitHub",
    searchTerms: ["github", "gh", "clone"],
    description: "Clone GitHub owner/repo",
    Icon: GitHubIcon,
  },
  "azure-devops": {
    name: "Azure DevOps",
    searchTerms: ["azure", "devops", "az", "clone"],
    description: "Clone Azure DevOps project/repository",
    Icon: AzureDevOpsIcon,
  },
  bitbucket: {
    name: "Bitbucket",
    searchTerms: ["bitbucket", "clone"],
    description: "Clone Bitbucket workspace/repository",
    Icon: BitbucketIcon,
  },
  gitlab: {
    name: "GitLab",
    searchTerms: ["gitlab", "glab", "clone"],
    description: "Clone GitLab group/project",
    Icon: GitLabIcon,
  },
  forgejo: {
    name: "Forgejo / Gitea",
    searchTerms: ["forgejo", "gitea", "clone"],
    description: "Clone Forgejo or Gitea owner/repo",
    Icon: ForgejoIcon,
  },
  gitcafe: {
    name: "GitCafe",
    searchTerms: ["gitcafe", "clone"],
    description: "Clone GitCafe owner/repo",
    Icon: GitCafeIcon,
  },
  "cursor-origin": {
    name: "Cursor Origin",
    searchTerms: ["cursor", "origin", "clone"],
    description: "Clone Cursor Origin owner/repo",
    Icon: CursorOriginIcon,
  },
  "tanstack-source": {
    name: "TanStack Source",
    searchTerms: ["tanstack", "source", "clone"],
    description: "Clone TanStack Source @owner/repo",
    Icon: TanStackSourceIcon,
  },
} as const satisfies Record<
  ProjectCloneProvider,
  {
    readonly name: string;
    readonly searchTerms: readonly string[];
    readonly description: string;
    readonly Icon: typeof GitHubIcon;
  }
>;

function OpenCommandPaletteDialog(props: {
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly clearOpenIntent: () => void;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly openIssueIntake: (project: IssueIntakeProject) => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const router = useRouter();
  const sessionSearchEnabled = useSettings((settings) => settings.sessionSearchEnabled);
  const primaryConfig = useServerConfig();
  const peerLinksEnabled = primaryConfig?.environment.capabilities.peerLinks === true;
  const teammatesEnabled = useSettings((settings) => settings.teammatesEnabled);
  const { active: activeTeammate } = useTeammatesData();
  const teammateAvatarHidden = useTeammatesUiStore((state) => state.cornerHidden);
  const { clearOpenIntent, openIntent, setOpen, keybindings } = props;

  const workspaceSourceActions = useRef<WorkspaceProjectSourceActions | undefined>(undefined);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const resultRootId = useId();
  const resultListId = `${resultRootId}-list`;
  const resultsScroll = useRef<HTMLDivElement>(null);
  const {
    setTheme: setThemePreference,
    setAppearanceMode,
    setThemeHalf,
    activeThemeId,
    resolvedTheme,
  } = useTheme();
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);

  const projects = useAtomValue(projectsAtom);
  const allThreads = useAtomValue(tagVisibleThreadsAtom);
  const threads = useMemo(
    () => allThreads.filter((thread) => !thread.isSideChat && !thread.isTeammate),
    [allThreads],
  );

  const { handleNewThread, activeThread, activeDraftThread } = useHandleNewThread();

  const [viewStack, setViewStack] = useState<CommandPaletteView[]>([]);
  const currentView = viewStack.at(-1) ?? null;
  const [addProjectEnvironmentId, setAddProjectEnvironmentId] = useState<string | null>(null);

  const [addProjectCloneFlow, setAddProjectCloneFlow] = useState<{
    step: "repository" | "confirm";
    provider: ProjectCloneProvider | "git-url";
    repositoryInput?: string | undefined;
    remoteUrl?: string | undefined;
    repository?: SourceControlRepositoryInfo | undefined;
  } | null>(null);

  const addProjectConfig = useSourceControlEnvironmentConfig(
    addProjectEnvironmentId,
    primaryConfig,
  );
  const {
    offeredSourceControlProviders,
    addProjectBaseDirectory = "",
    ghqCloneLayout = false,
  } = addProjectConfig?.settings ?? {};
  const { data: sourceControlDiscovery } = useSourceControlDiscovery(
    addProjectEnvironmentId === primaryConfig?.environment.environmentId
      ? null
      : addProjectEnvironmentId,
    currentView?.addProjectSources === true,
  );

  const getProviderBadge = useCallback(
    (providerKind: string) => {
      if (!sourceControlDiscovery) return null;
      const provider = sourceControlDiscovery.sourceControlProviders.find(
        (p) => p.kind === providerKind,
      );
      if (!provider) return null;
      if (provider.status === "available" && provider.auth.status === "authenticated") return null;
      if (providerKind === "bitbucket" && provider.auth.status === "authenticated") return null;

      return (
        <Badge variant="warning" className="ml-2 py-0 h-4 text-[10px]">
          Setup Required
        </Badge>
      );
    },
    [sourceControlDiscovery],
  );

  // Filesystem browse states
  const [browseEntries, setBrowseEntries] = useState<FilesystemBrowseEntry[]>([]);
  const [parentPath, setParentPath] = useState("");
  const [isBrowsePending, setIsBrowsePending] = useState(false);

  const params = useParams({ strict: false });
  const currentThreadId = (params as any).threadId ?? null;
  const routeEnvironmentId = (params as any).environmentId ?? null;
  const promptLinkDraft = useAtomValue(composerDraftsAtom, (state) => {
    if (!currentThreadId || !routeEnvironmentId || (!activeThread && !activeDraftThread)) {
      return undefined;
    }
    const threadId = ThreadId.makeUnsafe(currentThreadId);
    const environmentId = EnvironmentId.makeUnsafe(routeEnvironmentId);
    return (
      state.draftsByThreadId[scopedComposerThreadId(environmentId, threadId)] ??
      (environmentId === primaryConfig?.environment.environmentId
        ? state.draftsByThreadId[threadId]
        : undefined)
    );
  });
  const promptLinkConfig = useSourceControlEnvironmentConfig(routeEnvironmentId, primaryConfig);
  const { project: currentProject } = resolveCommandPaletteWorkspaceContext({
    projects,
    threads,
    threadId: currentThreadId,
    environmentId: routeEnvironmentId,
  });
  const workspaceProjectId = useWorkspaceActiveProjectId();
  const primaryId = primaryConfig?.environment.environmentId ?? null;
  const matchingProjects = projects.filter(
    (project) =>
      project.id === (activeDraftThread?.projectId ?? workspaceProjectId) &&
      (routeEnvironmentId === null || project.environmentId === routeEnvironmentId),
  );
  const issueProject =
    currentProject ??
    (matchingProjects.length === 1
      ? matchingProjects[0]
      : matchingProjects.find((project) => project.environmentId === primaryId));
  const currentProjectCwd = currentProject?.cwd ?? null;
  const currentEnvironmentId = currentProject?.environmentId ?? routeEnvironmentId;
  const isT3Worker = useEnvironmentKind(currentEnvironmentId) === "t3";
  const triageEnvironment = useTriageEnvironment(currentEnvironmentId, true);
  const { start: startTriage } = useStartEnvironmentTriage(true);

  // Checks if the search query is a local path query
  const isFilesystemBrowseQuery = (val: string): boolean => {
    const trimmed = val.trim();
    return (
      trimmed.startsWith("./") ||
      trimmed.startsWith("../") ||
      trimmed.startsWith("~/") ||
      trimmed.startsWith("/") ||
      trimmed.startsWith(".\\") ||
      trimmed.startsWith("..\\")
    );
  };

  const isBrowsing = !currentView && isFilesystemBrowseQuery(query);
  const isProjectPicker = Boolean(workspaceSourceActions.current && currentView);
  const isSourceList = isProjectPicker && !addProjectCloneFlow;
  const virtualizeResults = !isProjectPicker && !isBrowsing;
  const readyForSearch = virtualizeResults && !currentView;
  const remoteConfigs = useAtomValue(remoteEnvironmentConfigsAtom);
  const projectScope = useAtomValue(projectScopeAtom);
  const connectedMachines = useMemo(() => {
    const ids = new Set<EnvironmentId>();
    if (primaryConfig?.environment.environmentId) ids.add(primaryConfig.environment.environmentId);
    for (const config of remoteConfigs.values()) {
      if (projectScope.allowsEnvironment(config.environment.environmentId))
        ids.add(config.environment.environmentId);
    }
    return [...ids];
  }, [primaryConfig, remoteConfigs, projectScope]);
  // Pin the initial owner until the palette closes. Losing its route on disconnect
  // must not resend the current text to the primary machine.
  const [machineChoice, setMachineChoice] = useState<string | null | undefined>(
    () => currentEnvironmentId ?? issueProject?.environmentId ?? primaryId ?? undefined,
  );
  const searchMachine = machineChoice === undefined ? (primaryId ?? undefined) : machineChoice;
  const scope = useMemo(
    () => resolveThreadSearchScope(connectedMachines, primaryId, searchMachine),
    [connectedMachines, primaryId, searchMachine],
  );
  const isActionsOnly = query.trimStart().startsWith(">");
  const searchHistory = readyForSearch && !isActionsOnly;
  const historySearch = useThreadHistorySearch(scope.environmentIds, searchHistory ? query : "");
  const disconnectedSelection =
    searchMachine != null && scope.environmentIds.length === 0 && connectedMachines.length > 0;
  const showMachineSelector =
    searchHistory &&
    (connectedMachines.length > 1 ||
      disconnectedSelection ||
      searchMachine === null ||
      (searchMachine === undefined && connectedMachines.length > 0));

  const getBrowseDirectoryPath = (val: string): string => {
    const trimmed = val.trim();
    if (trimmed.endsWith("/") || trimmed.endsWith("\\")) {
      return trimmed;
    }
    const parts = trimmed.split(/[/\\]/);
    parts.pop();
    const dir = parts.join("/");
    return dir.length === 0 ? "/" : dir;
  };

  const getBrowseLeafPathSegment = (val: string): string => {
    const trimmed = val.trim();
    const parts = trimmed.split(/[/\\]/);
    return parts.pop() ?? "";
  };

  const browseDirectoryPath = isBrowsing ? getBrowseDirectoryPath(query) : "";
  const browseMachine =
    searchMachine === null ? (currentEnvironmentId ?? primaryId) : searchMachine;
  const canBrowse = scope.includes(browseMachine ?? undefined);
  const browseCwd = browseMachine === currentEnvironmentId ? currentProjectCwd : null;
  const browseFilterQuery =
    isBrowsing && !query.trim().endsWith("/") && !query.trim().endsWith("\\")
      ? getBrowseLeafPathSegment(query)
      : "";

  useEffect(() => {
    if (!isBrowsing || !canBrowse || browseDirectoryPath.length === 0) {
      setBrowseEntries([]);
      setIsBrowsePending(false);
      return;
    }

    let active = true;
    setIsBrowsePending(true);

    void environmentApi(browseMachine)
      .then((api) =>
        api.projects.filesystemBrowse({
          partialPath: browseDirectoryPath,
          ...(browseCwd ? { cwd: browseCwd } : {}),
        }),
      )
      .then((res) => {
        if (!active) return;
        setBrowseEntries([...res.entries]);
        setParentPath(res.parentPath);
        setIsBrowsePending(false);
      })
      .catch(() => {
        if (!active) return;
        setBrowseEntries([]);
        setIsBrowsePending(false);
      });

    return () => {
      active = false;
    };
  }, [isBrowsing, canBrowse, browseDirectoryPath, browseMachine, browseCwd]);

  const addProjectFromPath = useCallback(
    async (cwd: string, environmentId = currentEnvironmentId) => {
      const api = await environmentApi(environmentId);

      const projectId = newProjectId();
      const createdAt = new Date().toISOString();
      const title = cwd.split(/[/\\]/).findLast((s) => s.trim().length > 0) ?? cwd;

      try {
        await api.orchestration.dispatchCommand({
          type: "project.create",
          commandId: newCommandId(),
          projectId,
          title,
          workspaceRoot: cwd,
          defaultModelSelection: makeAppModelSelection("codex", DEFAULT_MODEL),
          createdAt,
        });
        await handleNewThread(projectId, environmentId ? { environmentId } : undefined).catch(
          () => undefined,
        );
      } catch (error) {
        console.error("Failed to add project", error);
      }
    },
    [currentEnvironmentId, handleNewThread],
  );

  const openProjectFromSearch = useMemo(
    () => async (project: (typeof projects)[number]) => {
      // Find latest thread or create new
      const projectThreads = threads.filter(
        (thread) =>
          thread.projectId === project.id &&
          thread.environmentId === project.environmentId &&
          thread.archivedAt === null,
      );
      if (projectThreads.length > 0) {
        // Sort and select latest
        const sorted = [...projectThreads].sort(
          (a, b) => Date.parse(b.updatedAt ?? b.createdAt) - Date.parse(a.updatedAt ?? a.createdAt),
        );
        const latest = sorted[0];
        if (latest?.environmentId) {
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: latest.environmentId, threadId: latest.id },
          });
          return;
        }
      }
      await handleNewThread(project.id, { environmentId: project.environmentId });
    },
    [navigate, handleNewThread, threads],
  );

  const { data: manualConnections } = useQuery({
    queryKey: useMachineQueryKey(["manualConnections"]),
    queryFn: () => listManualConnections(),
    staleTime: 10_000,
  });

  const locationByEnvironmentId = useMemo(() => {
    const map = new Map<string, { label: string }>();
    if (manualConnections) {
      for (const conn of manualConnections) {
        map.set(conn.environmentId, { label: conn.label });
      }
    }
    for (const [id, config] of remoteConfigs) {
      if (projectScope.allowsEnvironment(id)) map.set(id, { label: config.environment.label });
    }
    if (primaryId) map.set(primaryId, { label: t("This machine") });
    return map;
  }, [manualConnections, remoteConfigs, primaryId, projectScope, t]);

  const projectSearchItems = useMemo(
    () =>
      buildProjectActionItems({
        projects: projects.filter((project) => scope.includes(project.environmentId)),
        valuePrefix: "project",
        locationByEnvironmentId,
        icon: (project) => (
          <WorkspaceProjectFavicon project={project} className={ITEM_ICON_CLASS} />
        ),
        runProject: openProjectFromSearch,
      }),
    [locationByEnvironmentId, openProjectFromSearch, projects, scope],
  );

  const projectThreadItems = useMemo(
    () =>
      projects.map((project) => {
        const envId = project.environmentId ?? "local";
        const envLabel =
          locationByEnvironmentId.get(envId)?.label ?? (envId === "local" ? "Local" : "Remote");
        const hasMultipleEnvironments =
          new Set(projects.map((p) => p.environmentId ?? "local")).size > 1;
        const isAmbiguous =
          hasMultipleEnvironments ||
          projects.filter((p) => p.name === project.name).length > 1 ||
          (envId !== "local" && envId !== "default");

        return {
          kind: "action" as const,
          value: `new-thread-in:${envId}:${project.id}`,
          searchTerms: [project.name, project.cwd, envLabel],
          title: project.name,
          description: isAmbiguous ? `${project.cwd} · ${envLabel}` : project.cwd,
          icon: <WorkspaceProjectFavicon project={project} className={ITEM_ICON_CLASS} />,
          run: async () => {
            await handleNewThread(project.id, { environmentId: project.environmentId });
          },
        };
      }),
    [handleNewThread, locationByEnvironmentId, projects],
  );

  const allThreadItems = useMemo(
    () =>
      buildThreadActionItems({
        threads: threads.filter((thread) => scope.includes(thread.environmentId)),
        activeThreadId: currentThreadId,
        activeEnvironmentId: currentEnvironmentId,
        projects,
        locationByEnvironmentId,
        sortOrder: "updated_at",
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        runThread: async (thread) => {
          if (thread.environmentId) {
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: thread.environmentId, threadId: thread.id },
            });
          }
        },
      }),
    [
      threads,
      projects,
      locationByEnvironmentId,
      navigate,
      currentThreadId,
      currentEnvironmentId,
      scope,
    ],
  );

  const agentsPaletteGroups = useAgentsPaletteGroups(scope, locationByEnvironmentId);
  const recentThreadItems = useMemo(() => {
    const working = new Set(
      agentsPaletteGroups
        .find((group) => group.value === "agents-running")
        ?.items.map((item) => item.searchResultValue),
    );
    return allThreadItems.filter((item) => !working.has(item.value)).slice(0, RECENT_THREAD_LIMIT);
  }, [allThreadItems, agentsPaletteGroups]);

  const openAddProjectFlow = useCallback(async () => {
    const api = readNativeApi();
    if (!api) return;
    const pickedPath = await api.dialogs.pickFolder();
    if (pickedPath) {
      setOpen(false);
      await addProjectFromPath(pickedPath);
    }
  }, [addProjectFromPath, setOpen]);

  const repositoryLookup = useRef<symbol | null>(null);
  const [isRemoteProjectLookingUp, setIsRemoteProjectLookingUp] = useState(false);
  const [isRemoteProjectCloning, setIsRemoteProjectCloning] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const cancelCloneSource = () => {
    repositoryLookup.current = null;
    setIsRemoteProjectLookingUp(false);
    setAddProjectCloneFlow(null);
    setLookupError(null);
    setQuery("");
  };

  const getProviderIcon = (provider: string) => {
    switch (provider) {
      case "github":
        return <GitHubIcon className={ITEM_ICON_CLASS} />;
      case "gitlab":
        return <GitLabIcon className={ITEM_ICON_CLASS} />;
      case "azure-devops":
        return <AzureDevOpsIcon className={ITEM_ICON_CLASS} />;
      case "bitbucket":
        return <BitbucketIcon className={ITEM_ICON_CLASS} />;
      case "forgejo":
        return <ForgejoIcon className={ITEM_ICON_CLASS} />;
      case "gitcafe":
        return <GitCafeIcon className={ITEM_ICON_CLASS} />;
      case "cursor-origin":
        return <CursorOriginIcon className={ITEM_ICON_CLASS} />;
      case "tanstack-source":
        return <TanStackSourceIcon className={ITEM_ICON_CLASS} />;
      default:
        return <FolderIcon className={ITEM_ICON_CLASS} />;
    }
  };

  const remoteProjectContext = useMemo(() => {
    if (!addProjectCloneFlow || addProjectCloneFlow.step !== "confirm") {
      return null;
    }
    return {
      title: addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.repositoryInput,
      description: addProjectCloneFlow.remoteUrl ?? addProjectCloneFlow.repositoryInput,
      icon: getProviderIcon(addProjectCloneFlow.provider),
    };
  }, [addProjectCloneFlow]);

  const handleLookupRepository = useCallback(async () => {
    if (
      !addProjectCloneFlow ||
      addProjectCloneFlow.step !== "repository" ||
      repositoryLookup.current !== null
    ) {
      return;
    }
    const trimmedQuery = query.trim();
    if (trimmedQuery.length === 0) return;

    if (addProjectCloneFlow.provider === "git-url") {
      const validationError = validateCloneSource(trimmedQuery);
      if (validationError) {
        setLookupError(validationError);
        return;
      }
      setAddProjectCloneFlow({
        step: "confirm",
        provider: "git-url",
        repositoryInput: trimmedQuery,
        remoteUrl: trimmedQuery,
      });
      setQuery(
        suggestCloneDestination(
          defaultCloneParent(addProjectBaseDirectory),
          trimmedQuery,
          ghqCloneLayout,
        ),
      );
      setLookupError(null);
      return;
    }

    const lookup = Symbol();
    repositoryLookup.current = lookup;
    setIsRemoteProjectLookingUp(true);
    setLookupError(null);
    try {
      const api = await environmentApi(addProjectEnvironmentId);
      const result = await api.server.lookupRepository({
        provider: addProjectCloneFlow.provider,
        repository: trimmedQuery,
      });
      if (repositoryLookup.current !== lookup) return;
      const remoteUrl = result.sshUrl || result.url;
      setAddProjectCloneFlow({
        step: "confirm",
        provider: addProjectCloneFlow.provider,
        repositoryInput: trimmedQuery,
        remoteUrl,
        repository: result,
      });
      setQuery(
        suggestCloneDestination(
          defaultCloneParent(addProjectBaseDirectory),
          remoteUrl,
          ghqCloneLayout,
          result.nameWithOwner,
        ),
      );
    } catch (err: any) {
      if (repositoryLookup.current !== lookup) return;
      setLookupError(
        err?.message ||
          "Repository lookup failed. Make sure the repository exists and you are authenticated.",
      );
    } finally {
      if (repositoryLookup.current === lookup) {
        repositoryLookup.current = null;
        setIsRemoteProjectLookingUp(false);
      }
    }
  }, [
    addProjectBaseDirectory,
    addProjectCloneFlow,
    addProjectEnvironmentId,
    ghqCloneLayout,
    query,
  ]);

  const triggerClone = useCallback(
    async (
      provider: ProjectCloneProvider | "git-url",
      repository: string | undefined,
      destinationPath: string,
      remoteUrl?: string,
    ) => {
      if (isRemoteProjectCloning) return;
      setIsRemoteProjectCloning(true);
      setLookupError(null);
      try {
        const api = await environmentApi(addProjectEnvironmentId);
        const input = {
          provider: provider === "git-url" ? ("unknown" as const) : provider,
          repository: provider === "git-url" ? undefined : repository,
          remoteUrl: remoteUrl || (provider === "git-url" ? repository : undefined),
          destinationPath,
        };
        const result = await api.server.cloneRepository(input);
        if (result && result.cwd) {
          const workspace = workspaceSourceActions.current;
          if (workspace) await workspace.openClonedProject(result.cwd, addProjectEnvironmentId);
          else await addProjectFromPath(result.cwd, addProjectEnvironmentId);
          setOpen(false);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Clone failed. Please try again.";
        setLookupError(message);
      } finally {
        setIsRemoteProjectCloning(false);
      }
    },
    [addProjectEnvironmentId, addProjectFromPath, isRemoteProjectCloning, setOpen],
  );

  const openAddProjectSourcesView = useCallback(
    (workspace?: WorkspaceProjectSourceActions) => {
      workspaceSourceActions.current = workspace;
      setAddProjectEnvironmentId(
        workspace ? (workspace.environmentId ?? null) : currentEnvironmentId,
      );
      const startItems: CommandPaletteGroup["items"] = [
        ...(workspace
          ? [
              {
                kind: "action" as const,
                value: "action:add-project:new",
                searchTerms: ["new", "project", "create", "git", "initialize"],
                title: "New project",
                description: "Start with a new Git repository",
                icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
                run: () => workspace.openLocalProject(true),
              },
            ]
          : []),
        {
          kind: "action" as const,
          value: "action:add-project:local-folder",
          searchTerms: ["local", "folder", "open", "directory", "disk"],
          title: "Local folder",
          description: "Open a folder on disk",
          icon: <FolderIcon className={ITEM_ICON_CLASS} />,
          run: workspace ? () => workspace.openLocalProject(false) : openAddProjectFlow,
        },
        {
          kind: "action" as const,
          value: "action:add-project:git-url",
          searchTerms: ["git", "url", "clone", "remote"],
          title: "Git URL",
          description: "Paste an HTTPS or SSH clone URL",
          icon: <LinkIcon className={ITEM_ICON_CLASS} />,
          keepOpen: true,
          run: async () => {
            setAddProjectCloneFlow({ step: "repository", provider: "git-url" });
            setQuery("");
          },
        },
      ];
      setViewStack((prev) => [
        ...prev,
        {
          addonIcon: <GitBranchIcon className={ADDON_ICON_CLASS} />,
          addProjectSources: true,
          groups: [{ value: "sources", label: "Start here", items: startItems }],
        },
      ]);
      setQuery("");
    },
    [currentEnvironmentId, openAddProjectFlow],
  );

  useEffect(() => {
    if (openIntent?.kind === "add-project") {
      clearOpenIntent();
      openAddProjectSourcesView(openIntent.workspace);
    } else if (openIntent?.kind === "search") {
      clearOpenIntent();
      setQuery(openIntent.query);
    }
  }, [clearOpenIntent, openAddProjectSourcesView, openIntent]);

  const installedExtensions = useInstalledExtensions();
  const { visible: terminalQuickCommands } = useTerminalQuickCommands();
  // Commands run for the project in front of the user, read when chosen.
  // An active empty New Tab means no project is in front of the user.
  const activeExtensionProjectId = () => {
    const { session } = useWorkspaceShellStore.getState();
    return session.activePendingTabId ? null : (session.activeProjectId ?? null);
  };
  const actionItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [];

  const promptLinkProjectId = activeThread?.projectId ?? activeDraftThread?.projectId;
  const promptLinks = promptLinkDraft
    ? draftPromptLinks({
        draft: promptLinkDraft,
        project: projects.find(
          (project) =>
            project.id === promptLinkProjectId && project.environmentId === routeEnvironmentId,
        ),
        thread: activeThread,
        providers: promptLinkConfig?.providers ?? [],
        defaultModelSelection: promptLinkConfig?.settings.defaultModelSelection ?? null,
      })
    : null;
  if (promptLinks) {
    const { plain, contextual } = promptLinks;
    actionItems.push({
      kind: "action",
      value: "action:copy-prompt-link",
      searchTerms: ["copy", "share", "prompt", "link"],
      title: t("Copy prompt link"),
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      run: () => copyPromptLink(plain, t),
    });
    if (contextual) {
      actionItems.push({
        kind: "action",
        value: "action:copy-prompt-link-with-context",
        searchTerms: ["copy", "share", "prompt", "link", "repository", "model"],
        title: t("Copy prompt link with repo and model"),
        icon: <LinkIcon className={ITEM_ICON_CLASS} />,
        run: () => copyPromptLink(contextual, t),
      });
    }
  }

  const readClipboardText = window.desktopBridge?.readClipboardText;
  if (readClipboardText) {
    actionItems.push({
      kind: "action",
      value: "action:open-copied-prompt-link",
      searchTerms: ["open", "paste", "clipboard", "prompt", "link"],
      title: t("Open copied prompt link"),
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      run: () => openCopiedPromptLink(readClipboardText, t),
    });
  }

  if (projects.length > 0) {
    const activeProject = currentProject;
    if (activeProject) {
      actionItems.push({
        kind: "action",
        value: "action:new-thread",
        searchTerms: ["new thread", "chat", "create", "draft"],
        title: (
          <>
            New thread in <span className="font-semibold">{activeProject.name}</span>
          </>
        ),
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        shortcutCommand: "chat.new",
        run: async () => {
          await handleNewThread(activeProject.id, {
            environmentId: activeProject.environmentId,
          });
        },
      });
    }

    const issueEnvironment = issueProject?.environmentId;
    if (issueProject && issueEnvironment) {
      const title = t("Start from an issue");
      actionItems.push({
        kind: "action",
        value: "action:new-thread-from-issue",
        searchTerms: [title, "issue", "ticket", "acceptance criteria", "review plan"],
        title,
        icon: <LinkIcon className={ITEM_ICON_CLASS} />,
        run: async () =>
          props.openIssueIntake({
            id: issueProject.id,
            name: issueProject.name,
            environmentId: issueEnvironment,
          }),
      });
    }

    actionItems.push({
      kind: "submenu",
      value: "action:new-thread-in",
      searchTerms: ["new thread", "project", "pick", "choose", "select"],
      title: t("New thread in..."),
      icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
      groups: [{ value: "projects", label: t("Projects"), items: projectThreadItems }],
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:add-project",
    searchTerms: [
      "add project",
      "folder",
      "directory",
      "browse",
      "clone",
      "remote",
      "repository",
      "repo",
      "git",
    ],
    title: t("Add project"),
    icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    run: async () => {
      openAddProjectSourcesView();
    },
  });

  actionItems.push(
    buildThemeSubmenuItem({
      themes: PICKABLE_THEME_DEFINITIONS.map((definition) => ({
        id: definition.id,
        name: definition.name,
        description: definition.description,
      })),
      activeThemeId,
      onSelect: (themeId) => {
        if (themeId === "system") {
          setThemePreference("system");
          return;
        }
        const selected = themeId as ThemeId;
        const half = THEME_DEFINITIONS[selected]?.baseVariant;
        if (half) {
          setThemeHalf(half, selected);
          if (resolvedTheme !== half) {
            setAppearanceMode(half);
          }
          return;
        }
        setThemePreference(selected as ThemePreference);
      },
      icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
      itemIcon: <PaletteIcon className={ITEM_ICON_CLASS} />,
    }),
  );

  actionItems.push({
    kind: "action",
    value: "action:settings",
    searchTerms: ["settings", "preferences", "configuration", "keybindings", t("Open settings")],
    title: t("Open settings"),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      goToSettings(navigate);
    },
  });

  if (triageEnvironment) {
    actionItems.push({
      kind: "action",
      value: "action:triage",
      searchTerms: ["triage", "bug", "issue", "debug", "help", "support", triageEnvironment.label],
      title: t("Triage an issue"),
      description: t("Open a troubleshooting draft on {environment}.", {
        environment: triageEnvironment.label,
      }),
      icon: <BugIcon className={ITEM_ICON_CLASS} />,
      run: () => startTriage(triageEnvironment.environmentId),
    });
  }

  if (peerLinksEnabled) {
    actionItems.push({
      kind: "action",
      value: "action:linked-threads",
      searchTerms: ["linked", "peer", "environment", "remote", "threads"],
      title: t("Open linked threads"),
      icon: <HistoryIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const links = await listPeerLinkNames();
        if (links.length > 0) {
          openLinkedThread({ environmentId: links[0]!.environmentId });
        } else {
          toastManager.add({
            type: "info",
            title: t("No linked environments"),
            description: t("Pair another Tabs server in Settings → Remote Machines."),
          });
        }
      },
    });
  }

  if (sessionSearchEnabled) {
    actionItems.push({
      kind: "action",
      value: "action:session-search",
      searchTerms: ["search", "past", "agent", "sessions", "history", "claude", "codex", "resume"],
      title: t("Search past agent sessions"),
      description: t("Claude Code, Codex, Gemini and OpenCode on this machine"),
      icon: <HistoryIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openSessionSearch();
      },
    });
  }

  if (teammatesEnabled && !isT3Worker) {
    const teammateName = activeTeammate?.name ?? "Notch";
    actionItems.push(
      {
        kind: "action",
        value: "action:teammates-open",
        searchTerms: ["teammates", "notch", "panel", "suggestions", "up next", "memory"],
        title: "Open Teammates",
        description: "What your teammates are doing and what they need from you",
        icon: <BotIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          openTeammatesPanel();
        },
      },
      {
        kind: "action",
        value: "action:teammates-ask",
        searchTerms: ["ask", "chat", "teammate", "notch", teammateName.toLowerCase()],
        title: `Ask ${teammateName}`,
        description: "Open its home chat",
        icon: <BotIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          useTeammatesUiStore.getState().requestHome();
        },
      },
      {
        kind: "action",
        value: "action:teammates-new",
        searchTerms: ["new", "add", "teammate", "notch", "create"],
        title: "New teammate",
        description: "Pick a starting point, a name and a finish",
        icon: <BotIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          openNewTeammate();
        },
      },
      ...(teammateAvatarHidden
        ? [
            {
              kind: "action" as const,
              value: "action:teammates-show-avatar",
              searchTerms: ["show", "avatar", "notch", "teammate", "unhide"],
              title: `Show ${teammateName}'s avatar`,
              description: "Bring the floating avatar back",
              icon: <BotIcon className={ITEM_ICON_CLASS} />,
              run: async () => {
                useTeammatesUiStore.getState().setCornerHidden(false);
              },
            },
          ]
        : []),
    );
  }

  actionItems.push({
    kind: "action",
    value: "action:clean-up-worktrees",
    searchTerms: ["clean", "cleanup", "worktree", "worktrees", "stale", "prune", "disk", "remove"],
    title: t("Clean up worktrees"),
    description: t("Review and remove finished worktrees"),
    icon: <BrushCleaningIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      goToSettings(navigate, "maintenance");
    },
  });

  if (
    currentThreadId &&
    typeof window !== "undefined" &&
    window.desktopBridge?.captureDesktopScreen
  ) {
    actionItems.push({
      kind: "action",
      value: "action:capture-screen",
      searchTerms: ["capture", "screenshot", "screen", "composer", "snapshot"],
      title: "Capture screen to composer",
      icon: <CameraIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await captureDesktopToComposer(currentThreadId, {
          environmentId: currentEnvironmentId ?? undefined,
        });
      },
    });
  }

  // Entries contributed by installed extensions: open one of their tools, or
  // run one of their pure commands and show the result.
  for (const command of extensionPaletteCommands(installedExtensions)) {
    actionItems.push({
      kind: "action",
      value: command.value,
      searchTerms: command.searchTerms,
      title: command.title,
      description: command.description,
      icon: <PuzzleIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const fail = (error: unknown) =>
          toastManager.add({
            type: "error",
            title: `Could not run ${command.title}`,
            description: error instanceof Error ? error.message : String(error),
          });
        if (command.target.kind === "tool") {
          await requestOpenExtensionTool(command.target.toolbarToolId).catch(fail);
          return;
        }
        const projectId = activeExtensionProjectId();
        const runCommand = window.desktopBridge?.runExtensionPaletteCommand;
        if (!projectId || !runCommand) {
          fail(new Error("Open a project first."));
          return;
        }
        await runCommand({
          projectId,
          extensionId: command.target.extensionId,
          paletteCommandId: command.target.paletteCommandId,
        }).then(
          (result) =>
            toastManager.add({
              type: "success",
              title: command.title,
              description: summarizePaletteResult(result),
            }),
          fail,
        );
      },
    });
  }

  // Saved terminal commands: typed into the terminal that was focused last.
  for (const command of terminalQuickCommands) {
    actionItems.push({
      kind: "action",
      value: `terminal-command:${command.id}`,
      searchTerms: ["terminal", "command", "run", "quick", command.command.toLowerCase()],
      title: `Run: ${quickCommandTitle(command)}`,
      description: command.command.split(/\r?\n/, 1)[0] ?? "",
      icon: <SquareTerminalIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await runTerminalQuickCommand(command).catch((error) =>
          reportQuickCommandFailure(command, error),
        );
      },
    });
  }

  const rootGroups = [
    ...agentsPaletteGroups,
    ...buildRootGroups({ actionItems, recentThreadItems }),
  ];

  const activeGroups = useMemo(() => {
    if (addProjectCloneFlow) {
      return [];
    }
    if (currentView?.addProjectSources) {
      const workspace = workspaceSourceActions.current;
      const hostItems = PROJECT_CLONE_PROVIDERS.filter((provider) =>
        isProjectCloneProviderOffered(provider, offeredSourceControlProviders),
      ).map((provider): CommandPaletteActionItem => {
        const host = PROJECT_CLONE_PROVIDER_DETAILS[provider];
        return {
          kind: "action",
          value: `action:add-project:${provider}`,
          searchTerms: host.searchTerms,
          title: workspace ? host.name : `${host.name} repository`,
          description: host.description,
          icon: <host.Icon className={ITEM_ICON_CLASS} />,
          titleTrailingContent: getProviderBadge(provider),
          keepOpen: true,
          run: async () => {
            setAddProjectCloneFlow({ step: "repository", provider });
            setQuery("");
          },
        };
      });
      return hostItems.length > 0
        ? [...currentView.groups, { value: "git-hosts", label: "Git hosts", items: hostItems }]
        : currentView.groups;
    }
    if (currentView) {
      // Machine submenus must respect live visibility changes and disconnects.
      if (currentView.value?.startsWith("agents:machine:")) {
        const machine = agentsPaletteGroups
          .find((group) => group.value === "agents-machines")
          ?.items.find((item) => item.value === currentView.value);
        return machine?.kind === "submenu" && !machine.disabled ? machine.groups : [];
      }
      return currentView.groups;
    }
    if (isBrowsing) {
      const { filteredEntries } = filterBrowseEntries({
        browseEntries,
        browseFilterQuery,
        highlightedItemValue,
      });
      return buildBrowseGroups({
        browseEntries: filteredEntries,
        browseQuery: query,
        canBrowseUp: query.trim() !== "/" && parentPath.length > 0,
        upIcon: <ArrowLeftIcon className={ITEM_ICON_CLASS} />,
        directoryIcon: <FolderIcon className={ITEM_ICON_CLASS} />,
        browseUp: () => {
          setQuery(parentPath + "/");
        },
        browseTo: (name) => {
          const sep = query.endsWith("/") || query.endsWith("\\") ? "" : "/";
          setQuery(query + sep + name + "/");
        },
      });
    }
    return rootGroups;
  }, [
    currentView,
    agentsPaletteGroups,
    getProviderBadge,
    offeredSourceControlProviders,
    isBrowsing,
    browseEntries,
    browseFilterQuery,
    highlightedItemValue,
    query,
    parentPath,
    rootGroups,
  ]);

  const filterQuery = readyForSearch ? deferredQuery : query;
  const baseFilteredGroups = useMemo(() => {
    if (addProjectCloneFlow) {
      return [];
    }
    return filterCommandPaletteGroups({
      activeGroups,
      query: filterQuery,
      isInSubmenu: currentView !== null,
      projectSearchItems,
      threadSearchItems: allThreadItems,
    });
  }, [
    activeGroups,
    filterQuery,
    currentView,
    projectSearchItems,
    allThreadItems,
    addProjectCloneFlow,
  ]);

  const filteredGroups = useMemo(() => {
    if (!readyForSearch || !filterQuery.trim()) return baseFilteredGroups;
    const groups = [...baseFilteredGroups];
    const settingItems = searchSettings(filterQuery.replace(/^>/, ""), t, isElectron).map(
      ({ entry, title }): CommandPaletteActionItem => ({
        kind: "action",
        value: `setting:${entry.id}`,
        title,
        description: t(SETTINGS_NAV.find((page) => page.id === entry.section)?.label ?? "Settings"),
        searchTerms: [title],
        icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
        run: async () =>
          goToSetting(
            navigate,
            entry,
            router.state.location.pathname === "/settings" ? false : undefined,
          ),
      }),
    );
    if (settingItems.length)
      groups.push({ value: "settings-search", label: t("Settings"), items: settingItems });
    if (historySearch.query !== filterQuery.trim() || filterQuery.trimStart().startsWith(">"))
      return groups;
    const threadTitleByScope = new Map(
      threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread.title] as const),
    );
    const messageItems: CommandPaletteActionItem[] = historySearch.matches.map(
      ({ environmentId, match }) => ({
        kind: "action",
        value: `message-match:${environmentId}:${match.threadId}`,
        title:
          match.threadTitle ??
          threadTitleByScope.get(`${environmentId}:${match.threadId}`) ??
          t("Conversation"),
        description:
          scope.environmentIds.length > 1
            ? `${resolveEnvironmentLabel(environmentId, locationByEnvironmentId)} · ${match.snippet}`
            : match.snippet,
        searchTerms: [match.snippet],
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: match.threadId },
            state: threadFindNavigationState(environmentId, match, historySearch.query),
          });
        },
      }),
    );
    for (const { environmentId, match } of historySearch.titles) {
      if (threadTitleByScope.has(`${environmentId}:${match.threadId}`)) continue;
      messageItems.push({
        kind: "action",
        value: `older-thread-match:${environmentId}:${match.threadId}`,
        title: match.title,
        description:
          scope.environmentIds.length > 1
            ? resolveEnvironmentLabel(environmentId, locationByEnvironmentId)
            : undefined,
        searchTerms: [match.title],
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: match.threadId },
          });
        },
      });
    }
    if (messageItems.length)
      groups.push({
        value: "transcript-search",
        label: t("Conversation history"),
        items: messageItems,
      });
    return groups;
  }, [
    baseFilteredGroups,
    filterQuery,
    historySearch,
    locationByEnvironmentId,
    navigate,
    readyForSearch,
    router,
    scope,
    t,
    threads,
  ]);

  const flatItems = useMemo(
    () => filteredGroups.flatMap((g) => g.items.filter((item) => !item.disabled)),
    [filteredGroups],
  );
  const itemValues = useMemo(() => flatItems.map((item) => item.value), [flatItems]);
  const highlightedIndex = itemValues.indexOf(highlightedItemValue ?? "");
  const queryPending = readyForSearch && filterQuery !== query;

  // Sync highlighting
  useEffect(() => {
    if (flatItems.length === 0) {
      setHighlightedItemValue(null);
      return;
    }
    const currentIdx = flatItems.findIndex((item) => item.value === highlightedItemValue);
    if (currentIdx === -1) {
      setHighlightedItemValue(flatItems[0]?.value ?? null);
    }
  }, [flatItems, highlightedItemValue]);

  const handleExecuteItem = useCallback(
    async (item: CommandPaletteActionItem | CommandPaletteSubmenuItem) => {
      if (item.kind === "submenu") {
        setViewStack((prev) => [...prev, item]);
        setQuery("");
        setHighlightedItemValue(null);
        return;
      }
      if (!item.keepOpen) {
        setOpen(false);
      }
      await item.run();
    },
    [setOpen],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      const idx = flatItems.findIndex((item) => item.value === highlightedItemValue);
      const nextIdx = idx === -1 || idx === flatItems.length - 1 ? 0 : idx + 1;
      setHighlightedItemValue(flatItems[nextIdx]?.value ?? null);
    } else if (event.key === "ArrowUp") {
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      const idx = flatItems.findIndex((item) => item.value === highlightedItemValue);
      const prevIdx = idx === -1 || idx === 0 ? flatItems.length - 1 : idx - 1;
      setHighlightedItemValue(flatItems[prevIdx]?.value ?? null);
    } else if (event.key === "Enter") {
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      if (queryPending) return;
      if (addProjectCloneFlow) {
        const trimmedQuery = query.trim();
        if (trimmedQuery.length === 0) return;
        if (addProjectCloneFlow.step === "repository") {
          void handleLookupRepository();
        } else {
          void triggerClone(
            addProjectCloneFlow.provider,
            addProjectCloneFlow.repositoryInput,
            trimmedQuery,
            addProjectCloneFlow.remoteUrl,
          );
        }
        return;
      }

      // If browsing filesystem and press Enter on an exact match or query path, add it as project
      if (isBrowsing && (!canBrowse || isBrowsePending)) return;
      if (isBrowsing) {
        const exactMatch = flatItems.find(
          (item) => item.value.startsWith("browse:") && item.title === browseFilterQuery,
        );
        if (exactMatch) {
          void handleExecuteItem(exactMatch);
          return;
        }
        // Fallback: Add query directory directly as project
        setOpen(false);
        void addProjectFromPath(query, browseMachine);
        return;
      }

      const highlightedItem = flatItems.find((item) => item.value === highlightedItemValue);
      if (highlightedItem) {
        void handleExecuteItem(highlightedItem);
      }
    } else if (event.key === "Escape" && isRemoteProjectCloning) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key === "Backspace" && query.length === 0) {
      if (addProjectCloneFlow) {
        event.preventDefault();
        if (addProjectCloneFlow.step === "confirm") {
          setAddProjectCloneFlow({
            step: "repository",
            provider: addProjectCloneFlow.provider,
          });
          setQuery(addProjectCloneFlow.repositoryInput ?? "");
        } else {
          cancelCloneSource();
        }
        return;
      }
      if (currentView) {
        event.preventDefault();
        setViewStack((prev) => prev.slice(0, -1));
        setQuery("");
        setHighlightedItemValue(null);
      }
    }
  };

  const mode = getCommandPaletteMode({ currentView, isBrowsing });
  let placeholder = getCommandPaletteInputPlaceholder(mode);
  const cloneProviderName =
    addProjectCloneFlow && addProjectCloneFlow.provider !== "git-url"
      ? PROJECT_CLONE_PROVIDER_DETAILS[addProjectCloneFlow.provider].name
      : null;
  if (addProjectCloneFlow) {
    if (addProjectCloneFlow.step === "repository") {
      placeholder =
        addProjectCloneFlow.provider === "git-url"
          ? "Enter Git repository clone URL..."
          : `Enter repository (${addProjectCloneFlow.provider === "tanstack-source" ? "e.g. @owner/repo" : "e.g. owner/repo"}) for ${cloneProviderName ?? addProjectCloneFlow.provider}...`;
    } else if (addProjectCloneFlow.step === "confirm") {
      placeholder = "Enter absolute clone destination path (e.g. ~/projects/my-app)...";
    }
  }

  const pickerTitle = isSourceList
    ? "Choose a project source"
    : addProjectCloneFlow?.step === "confirm"
      ? "Choose a destination"
      : "Find a repository";

  return (
    <CommandDialogPopup
      data-command-palette
      className={isProjectPicker ? "project-source-picker" : undefined}
      aria-label={isProjectPicker ? t("Project sources") : t("Command palette")}
    >
      {isProjectPicker && (
        <header className="project-source-heading">
          <div>
            <h1>{pickerTitle}</h1>
            <p>
              {isSourceList
                ? "Your selection opens in this tab."
                : "Clone a repository into this tab."}
            </p>
          </div>
          <Button
            aria-label="Close project picker"
            size="icon-sm"
            variant="ghost"
            disabled={isRemoteProjectCloning}
            onClick={() => setOpen(false)}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </header>
      )}
      <Command
        {...(virtualizeResults
          ? {
              virtualized: true,
              id: resultRootId,
              mode: "none" as const,
              filter: null,
              items: itemValues,
              autoHighlight: false,
              highlightItemOnHover: false,
            }
          : {})}
      >
        <div
          className={isProjectPicker ? "project-source-search" : "flex min-w-0 items-center px-3"}
        >
          {!isSourceList && (currentView || addProjectCloneFlow) && (
            <button
              onClick={() => {
                if (addProjectCloneFlow) {
                  if (addProjectCloneFlow.step === "confirm") {
                    setAddProjectCloneFlow({
                      step: "repository",
                      provider: addProjectCloneFlow.provider,
                      repositoryInput: addProjectCloneFlow.repositoryInput,
                    });
                    setQuery(addProjectCloneFlow.repositoryInput ?? "");
                    setLookupError(null);
                  } else {
                    cancelCloneSource();
                  }
                } else {
                  setViewStack((prev) => prev.slice(0, -1));
                  setQuery("");
                  setHighlightedItemValue(null);
                }
              }}
              type="button"
              disabled={isRemoteProjectCloning}
              aria-label="Back"
              className="mr-2 flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-muted"
            >
              <ArrowLeftIcon className="size-4" />
            </button>
          )}
          <CommandInput
            placeholder={isSourceList ? "Filter sources…" : placeholder}
            aria-label={
              addProjectCloneFlow?.step === "confirm"
                ? "Clone destination"
                : addProjectCloneFlow?.step === "repository"
                  ? "Repository"
                  : "Search"
            }
            value={query}
            {...(virtualizeResults
              ? {
                  "aria-controls": filteredGroups.length ? resultListId : undefined,
                  "aria-activedescendant":
                    highlightedIndex >= 0 ? `${resultRootId}-${highlightedIndex}` : undefined,
                  "aria-busy": queryPending || historySearch.pending,
                }
              : {})}
            disabled={isRemoteProjectCloning}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlightedItemValue(null);
              if (lookupError) setLookupError(null);
            }}
            onKeyDown={handleKeyDown}
            {...(addProjectCloneFlow?.step === "repository" && query.trim().length > 0
              ? {
                  endAddon: (
                    <button
                      type="button"
                      disabled={isRemoteProjectLookingUp}
                      className="flex items-center gap-1.5 rounded-full bg-accent border border-border/40 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-accent/80 transition-colors pointer-events-auto"
                      onClick={() => void handleLookupRepository()}
                    >
                      {isRemoteProjectLookingUp
                        ? "Looking up..."
                        : addProjectCloneFlow.provider === "git-url"
                          ? "Continue"
                          : "Lookup"}
                      <kbd className="opacity-75 text-[9px] font-sans">Enter</kbd>
                    </button>
                  ),
                }
              : {})}
          />
          {showMachineSelector && (
            <Select
              value={searchMachine === null ? "" : (searchMachine ?? null)}
              onValueChange={(value) => {
                if (value === null) return;
                setMachineChoice(value || null);
                setHighlightedItemValue(null);
              }}
            >
              <SelectTrigger
                size="sm"
                variant="ghost"
                aria-label={t("Search projects and threads on")}
                className="min-w-0 max-w-[42%] text-xs"
              >
                <span className="truncate">
                  {searchMachine === null
                    ? t("All machines")
                    : searchMachine === undefined
                      ? t("This machine")
                      : resolveEnvironmentLabel(searchMachine, locationByEnvironmentId)}
                  {disconnectedSelection && ` · ${t("Offline")}`}
                </span>
              </SelectTrigger>
              <SelectPopup align="end">
                {connectedMachines.map((id) => (
                  <SelectItem key={id} value={id}>
                    {resolveEnvironmentLabel(id, locationByEnvironmentId)}
                  </SelectItem>
                ))}
                <SelectItem value="">{t("All machines")}</SelectItem>
              </SelectPopup>
            </Select>
          )}
        </div>
        <CommandPanel
          ref={resultsScroll}
          className={cn(
            isProjectPicker && "project-source-panel",
            isSourceList ? "project-source-options" : "max-h-[360px] overflow-y-auto",
          )}
        >
          {remoteProjectContext ? (
            <div className="p-2 pb-0">
              <div className="px-2.5 pt-2 pb-1 text-[11px] text-muted-foreground [font-family:var(--font-section,var(--font-display))]">
                Repository
              </div>
              <div className="flex min-h-8 items-center gap-2 rounded-lg px-2 py-1.5 bg-accent/30 border border-border/40">
                {remoteProjectContext.icon}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="cmd-name truncate font-medium">
                    {remoteProjectContext.title}
                  </span>
                  <span className="cmd-support truncate">{remoteProjectContext.description}</span>
                </span>
              </div>
            </div>
          ) : null}

          {isRemoteProjectLookingUp ? (
            <div className="py-12 text-center text-sm text-muted-foreground flex flex-col items-center justify-center gap-2">
              <span className="animate-spin text-lg">⌛</span>
              <span>
                Looking up repository on {cloneProviderName ?? addProjectCloneFlow?.provider}...
              </span>
            </div>
          ) : isRemoteProjectCloning ? (
            <div className="py-12 text-center text-sm text-muted-foreground flex flex-col items-center justify-center gap-2">
              <LoaderCircleIcon className="size-6 animate-spin text-foreground" />
              <span>Cloning repository to destination...</span>
            </div>
          ) : isBrowsePending ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              Loading directories...
            </div>
          ) : lookupError ? (
            <div className="p-6 text-center">
              <p className="text-sm font-medium text-destructive">{lookupError}</p>
              <p className="mt-2 text-xs text-muted-foreground">
                Press Backspace or Esc to go back and try again.
              </p>
            </div>
          ) : (
            <CommandPaletteResults
              groups={filteredGroups}
              highlightedItemValue={highlightedItemValue}
              neutralHighlight={isSourceList}
              isActionsOnly={isActionsOnly}
              keybindings={keybindings}
              onExecuteItem={handleExecuteItem}
              {...(virtualizeResults
                ? {
                    virtual: {
                      listId: resultListId,
                      scroll: resultsScroll,
                      onHighlight: setHighlightedItemValue,
                    },
                  }
                : {})}
              {...(isSourceList
                ? { emptyStateMessage: "No matching project sources." }
                : addProjectCloneFlow?.step === "repository"
                  ? {
                      emptyStateMessage:
                        addProjectCloneFlow.provider === "git-url"
                          ? "Enter a Git clone URL and press Enter to continue."
                          : `Enter a repository path (${addProjectCloneFlow.provider === "tanstack-source" ? "e.g. @owner/repo" : "e.g. owner/repo"}) and press Enter to look it up on ${cloneProviderName ?? addProjectCloneFlow.provider}.`,
                    }
                  : addProjectCloneFlow?.step === "confirm"
                    ? { emptyStateMessage: "Choose a destination path and press Enter to clone." }
                    : disconnectedSelection && !isActionsOnly && !currentView
                      ? {
                          emptyStateMessage: t(
                            "This machine is offline. Choose another machine to search.",
                          ),
                        }
                      : historySearch.pending
                        ? { emptyStateMessage: t("Searching conversations…") }
                        : {})}
            />
          )}
        </CommandPanel>
        {addProjectCloneFlow?.step === "confirm" && (
          <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
            <Button
              size="sm"
              variant="outline"
              disabled={isRemoteProjectCloning}
              onClick={() => {
                void readNativeApi()
                  ?.dialogs.pickFolder()
                  .then((folder) => {
                    if (!folder) return;
                    setQuery(
                      suggestCloneDestination(
                        folder,
                        addProjectCloneFlow.remoteUrl ?? "",
                        ghqCloneLayout,
                        addProjectCloneFlow.repository?.nameWithOwner,
                      ),
                    );
                    setLookupError(null);
                  })
                  .catch(() =>
                    setLookupError(
                      "Could not open the folder picker. Enter the destination path instead.",
                    ),
                  );
              }}
            >
              Choose parent folder…
            </Button>
            <Button
              size="sm"
              disabled={isRemoteProjectCloning || !query.trim()}
              onClick={() =>
                void triggerClone(
                  addProjectCloneFlow.provider,
                  addProjectCloneFlow.repositoryInput,
                  query.trim(),
                  addProjectCloneFlow.remoteUrl,
                )
              }
            >
              Clone project
            </Button>
          </div>
        )}
        <CommandFooter className={isProjectPicker ? "project-source-footer border-t" : undefined}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="flex items-center gap-1 text-xs">
              <kbd className="font-sans">↑↓</kbd> {t("Navigate")}
            </span>
            {addProjectCloneFlow?.step === "repository" ? (
              <span className="flex items-center gap-1 text-xs">
                <kbd className="font-sans">Enter</kbd>{" "}
                {addProjectCloneFlow.provider === "git-url" ? t("Continue") : t("Lookup")}
              </span>
            ) : addProjectCloneFlow?.step === "confirm" ? (
              <span className="flex items-center gap-1 text-xs">
                <kbd className="font-sans">Enter</kbd> {t("Clone")}
              </span>
            ) : (
              <span className="flex items-center gap-1 text-xs">
                <kbd className="font-sans">Enter</kbd> {t("Select")}
              </span>
            )}
            <span className="flex items-center gap-1 text-xs">
              <kbd className="font-sans">Esc</kbd> {t("Close")}
            </span>
          </div>
          {!isProjectPicker && <CustomerProfileSwitcher onSwitch={() => setOpen(false)} />}
        </CommandFooter>
      </Command>
    </CommandDialogPopup>
  );
}
