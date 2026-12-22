import { ProviderDriverKind, ProviderInstanceId } from "@tabs/contracts";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@tabs/shared/promptLinks";
import { describe, expect, it, vi } from "vitest";
import {
  copyPromptLink,
  draftPromptLinks,
  openCopiedPromptLink,
  sentPromptLink,
} from "./promptLinks/copyPromptLink";
import { finishPromptLink, readPendingPromptLink } from "./promptLinks/promptLinkInbox";

import type { Project, Thread } from "../types";
import {
  buildCommandPaletteProjectMetadata,
  buildProjectActionItems,
  buildThreadActionItems,
  filterCommandPaletteGroups,
  resolveThreadSearchScope,
  resolveCommandPaletteWorkspaceContext,
  resolveEnvironmentLabel,
  isProjectCloneProviderOffered,
  LEGACY_PROJECT_CLONE_PROVIDERS,
  PROJECT_CLONE_PROVIDERS,
} from "./CommandPalette.logic";

describe("thread search on multiple machines", () => {
  it("only sends history queries to the active machine unless explicitly broadened", () => {
    const ids = ["home", "studio"];
    const local = resolveThreadSearchScope(ids, "home", "home");
    expect(local.environmentIds).toEqual(["home"]);
    expect(local.includes(undefined)).toBe(true);
    expect(local.includes("studio")).toBe(false);
    const remote = resolveThreadSearchScope(ids, "home", "studio");
    expect(remote.environmentIds).toEqual(["studio"]);
    expect(remote.includes(undefined)).toBe(false);
    expect(remote.includes("studio")).toBe(true);
    expect(resolveThreadSearchScope(ids, "home", null).environmentIds).toEqual(ids);
    expect(resolveThreadSearchScope(["home"], "home", "studio").environmentIds).toEqual([]);
    expect(resolveThreadSearchScope(["studio"], null, undefined).environmentIds).toEqual([]);
    expect(resolveThreadSearchScope([], null, undefined).includes("local")).toBe(true);
    expect(resolveThreadSearchScope([], null, "home").includes("studio")).toBe(false);
    expect(remote.includes("primary")).toBe(false);
    expect(local.includes("primary")).toBe(true);
  });

  it("keeps keyword shortcuts without duplicating regular results or sending action queries to search", () => {
    const item = (value: string, searchTerms: string[], searchResultValue?: string) => ({
      kind: "action" as const,
      value,
      title: value,
      icon: null,
      run: vi.fn(),
      searchTerms,
      ...(searchResultValue ? { searchResultValue } : {}),
    });
    const values = (query: string) =>
      filterCommandPaletteGroups({
        activeGroups: [
          {
            value: "agents-running",
            label: "Running",
            items: [item("work", ["review", "running"], "thread:home:t")],
          },
          {
            value: "agents-only",
            label: "Projects on one machine",
            items: [item("start", ["review", "only on"], "project:home:p")],
          },
          { value: "actions", label: "Actions", items: [item("review-action", ["review"])] },
        ],
        isInSubmenu: false,
        query,
        threadSearchItems: [item("thread:home:t", ["review"])],
        projectSearchItems: [item("project:home:p", ["review"])],
      }).flatMap((group) => group.items.map((item) => item.value));
    expect(values("")).toEqual(["work", "start", "review-action"]);
    expect(values("running")).toEqual(["work"]);
    expect(values("only on")).toEqual(["start"]);
    expect(values("review")).toEqual(["review-action", "project:home:p", "thread:home:t"]);
    expect(values("  > review")).toEqual(["review-action"]);
  });

  it("uses the owning machine for project names and the current thread marker", () => {
    const thread = {
      id: "t",
      projectId: "p",
      title: "Build",
      archivedAt: null,
      createdAt: "2026-01-01T00:00:00Z",
    };
    const items = buildThreadActionItems({
      threads: ["home", "studio"].map((environmentId) => ({ ...thread, environmentId }) as Thread),
      activeThreadId: "t" as Thread["id"],
      activeEnvironmentId: "studio",
      projects: [
        { id: "p", name: "Docs", environmentId: "home" } as Project,
        { id: "p", name: "API", environmentId: "studio" } as Project,
      ],
      sortOrder: "updated_at",
      icon: null,
      runThread: vi.fn(),
    });
    expect(items[0]?.description).toBe("Docs · home");
    expect(items[1]?.description).toBe("API · studio · Current thread");
  });
});

describe("project clone provider visibility", () => {
  it("preserves legacy hosts and keeps newer hosts off by default for old servers and default settings", () => {
    for (const provider of PROJECT_CLONE_PROVIDERS) {
      const expected = (LEGACY_PROJECT_CLONE_PROVIDERS as readonly string[]).includes(provider);
      expect(isProjectCloneProviderOffered(provider, undefined)).toBe(expected);
      expect(isProjectCloneProviderOffered(provider, {})).toBe(expected);
    }
  });

  it("applies only the owning environment's explicit overrides", () => {
    const local = { github: false, bitbucket: true, forgejo: true, "tanstack-source": true };
    const remote = { bitbucket: false, gitlab: false, "cursor-origin": true, "another-host": true };
    expect(
      PROJECT_CLONE_PROVIDERS.filter((provider) => isProjectCloneProviderOffered(provider, local)),
    ).toEqual(["azure-devops", "bitbucket", "gitlab", "forgejo", "tanstack-source"]);
    expect(
      PROJECT_CLONE_PROVIDERS.filter((provider) => isProjectCloneProviderOffered(provider, remote)),
    ).toEqual(["github", "azure-devops", "cursor-origin"]);
  });
});

describe("resolveCommandPaletteWorkspaceContext", () => {
  it("does not select a same-id thread or project from another environment", () => {
    const localProject = { id: "project-1", environmentId: "local", cwd: "/local" } as Project;
    const remoteProject = { id: "project-1", environmentId: "remote", cwd: "/remote" } as Project;
    const localThread = {
      id: "thread-1",
      projectId: "project-1",
      environmentId: "local",
    } as Thread;
    const remoteThread = {
      id: "thread-1",
      projectId: "project-1",
      environmentId: "remote",
    } as Thread;

    expect(
      resolveCommandPaletteWorkspaceContext({
        projects: [localProject, remoteProject],
        threads: [localThread, remoteThread],
        threadId: "thread-1",
        environmentId: "remote",
      }),
    ).toEqual({ project: remoteProject, thread: remoteThread });
  });
});

describe("buildCommandPaletteProjectMetadata", () => {
  const locations = new Map([
    ["env-local", { label: "Local" }],
    ["env-buildbox", { label: "Build Box" }],
  ]);

  it("makes every member environment and path searchable", () => {
    const metadata = buildCommandPaletteProjectMetadata({
      projects: [
        {
          environmentId: "env-local",
          name: "Tabs",
          cwd: "/Users/dev/tabs",
        },
        {
          environmentId: "env-buildbox",
          name: "tabs-service",
          cwd: "/srv/tabs",
        },
      ],
      locationByEnvironmentId: locations,
    });

    expect(metadata.searchTerms).toEqual([
      "Tabs",
      "/Users/dev/tabs",
      "Local",
      "tabs-service",
      "/srv/tabs",
      "Build Box",
    ]);
    expect(metadata.environmentLabels).toEqual(["Local", "Build Box"]);
  });

  it("deduplicates distinct environments with the same label", () => {
    const metadata = buildCommandPaletteProjectMetadata({
      projects: [
        { environmentId: "env-1", name: "Tabs", cwd: "/srv/tabs-1" },
        { environmentId: "env-2", name: "Tabs 2", cwd: "/srv/tabs-2" },
      ],
      locationByEnvironmentId: new Map([
        ["env-1", { label: "Cloud Node" }],
        ["env-2", { label: "Cloud Node" }],
      ]),
    });

    expect(metadata.environmentLabels).toEqual(["Cloud Node"]);
  });

  it("falls back to human-readable label when presentation data is unavailable", () => {
    expect(resolveEnvironmentLabel(undefined)).toBe("Local");
    expect(resolveEnvironmentLabel("local")).toBe("Local");
    expect(resolveEnvironmentLabel("remote-box", new Map())).toBe("remote-box");
  });
});

describe("buildProjectActionItems environment disambiguation", () => {
  it("disambiguates same-named projects across environments and avoids same-ID collision", async () => {
    const runProject = vi.fn(async () => {});
    const localProject = {
      id: "proj-1",
      name: "Tabs App",
      cwd: "/local/tabs",
      environmentId: "local",
    } as Project;
    const remoteProject = {
      id: "proj-1",
      name: "Tabs App",
      cwd: "/remote/tabs",
      environmentId: "remote-worker",
    } as Project;

    const items = buildProjectActionItems({
      projects: [localProject, remoteProject],
      valuePrefix: "project",
      icon: () => null,
      runProject,
      locationByEnvironmentId: new Map([
        ["local", { label: "Local Machine" }],
        ["remote-worker", { label: "Worker 1" }],
      ]),
    });

    expect(items).toHaveLength(2);
    // Unique scoped values prevent cmdk selection collision
    expect(items[0]?.value).toBe("project:local:proj-1");
    expect(items[1]?.value).toBe("project:remote-worker:proj-1");

    // Search terms include the environment label for easy search ranking
    expect(items[0]?.searchTerms).toContain("Local Machine");
    expect(items[1]?.searchTerms).toContain("Worker 1");

    // Descriptions clearly indicate which machine owns the project
    expect(items[0]?.description).toBe("/local/tabs · Local Machine");
    expect(items[1]?.description).toBe("/remote/tabs · Worker 1");

    await items[1]?.run();
    expect(runProject).toHaveBeenCalledWith(remoteProject);
  });
});

describe("buildThreadActionItems environment disambiguation", () => {
  it("scopes thread values and disambiguates threads with identical titles across environments", async () => {
    const runThread = vi.fn(async () => {});
    const localThread = {
      id: "thread-abc",
      projectId: "proj-1",
      title: "Fix crash on launch",
      environmentId: "local",
      messages: [],
      archivedAt: null,
      createdAt: "2026-03-01T00:00:00.000Z",
    } as unknown as Thread;
    const remoteThread = {
      id: "thread-abc",
      projectId: "proj-2",
      title: "Fix crash on launch",
      environmentId: "remote-cluster",
      messages: [],
      archivedAt: null,
      createdAt: "2026-03-01T00:00:00.000Z",
    } as unknown as Thread;

    const items = buildThreadActionItems({
      threads: [localThread, remoteThread],
      projects: [
        { id: "proj-1", name: "Local Tabs", environmentId: "local" } as Project,
        { id: "proj-2", name: "Cluster Tabs", environmentId: "remote-cluster" } as Project,
      ],
      sortOrder: "updated_at",
      icon: null,
      locationByEnvironmentId: new Map([
        ["local", { label: "Local" }],
        ["remote-cluster", { label: "Cloud Cluster" }],
      ]),
      runThread,
    });

    expect(items).toHaveLength(2);
    expect(items[0]?.value).toBe("thread:local:thread-abc");
    expect(items[1]?.value).toBe("thread:remote-cluster:thread-abc");

    expect(items[0]?.searchTerms).toContain("Local");
    expect(items[1]?.searchTerms).toContain("Cloud Cluster");

    expect(items[0]?.description).toContain("Local");
    expect(items[1]?.description).toContain("Cloud Cluster");

    await items[1]?.run();
    expect(runThread).toHaveBeenCalledWith(remoteThread);
  });

  it("includes linked pull request search terms, URLs, numbers, and stack indicators", () => {
    const threadWithPrs = {
      id: "thread-pr-1",
      projectId: "proj-1",
      title: "Feature branch work",
      environmentId: "local",
      messages: [],
      archivedAt: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      pullRequests: [
        {
          host: "github.com",
          repository: "tabs/ide",
          number: 240,
          url: "https://github.com/tabs/ide/pull/240",
          source: "created",
          linkedAt: "2026-03-01T00:00:00.000Z",
          snapshot: {
            state: "open",
            title: "Add tabs support",
            headBranch: "feat/tabs",
            baseBranch: "main",
            isDraft: false,
            updatedAt: "2026-03-01T00:00:00.000Z",
            syncedAt: "2026-03-01T00:00:00.000Z",
          },
          stack: null,
        },
      ],
    } as unknown as Thread;

    const threadWithStack = {
      id: "thread-pr-2",
      projectId: "proj-1",
      title: "Stack branch work",
      environmentId: "remote-cluster",
      messages: [],
      archivedAt: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      pullRequests: [
        {
          host: "github.com",
          repository: "tabs/ide",
          number: 241,
          url: "https://github.com/tabs/ide/pull/241",
          source: "created",
          linkedAt: "2026-03-01T00:00:00.000Z",
          snapshot: {
            state: "open",
            title: "Layer 1",
            headBranch: "feat/layer-1",
            baseBranch: "main",
            isDraft: false,
            updatedAt: "2026-03-01T00:00:00.000Z",
            syncedAt: "2026-03-01T00:00:00.000Z",
          },
          stack: {
            kind: "native",
            id: "stack-1",
            number: 1,
            url: "https://github.com/tabs/ide/stacks/1",
            base: "main",
            layers: [
              { number: 241, headBranch: "feat/layer-1", state: "open" },
              { number: 242, headBranch: "feat/layer-2", state: "open" },
            ],
          },
        },
        {
          host: "github.com",
          repository: "tabs/ide",
          number: 242,
          url: "https://github.com/tabs/ide/pull/242",
          source: "created",
          linkedAt: "2026-03-01T01:00:00.000Z",
          snapshot: {
            state: "open",
            title: "Layer 2",
            headBranch: "feat/layer-2",
            baseBranch: "feat/layer-1",
            isDraft: false,
            updatedAt: "2026-03-01T01:00:00.000Z",
            syncedAt: "2026-03-01T01:00:00.000Z",
          },
          stack: {
            kind: "native",
            id: "stack-1",
            number: 1,
            url: "https://github.com/tabs/ide/stacks/1",
            base: "main",
            layers: [
              { number: 241, headBranch: "feat/layer-1", state: "open" },
              { number: 242, headBranch: "feat/layer-2", state: "open" },
            ],
          },
        },
      ],
    } as unknown as Thread;

    const items = buildThreadActionItems({
      threads: [threadWithPrs, threadWithStack],
      projects: [
        { id: "proj-1", name: "Tabs Repo", environmentId: "local" } as Project,
        { id: "proj-1", name: "Tabs Repo", environmentId: "remote-cluster" } as Project,
      ],
      sortOrder: "updated_at",
      icon: null,
      locationByEnvironmentId: new Map([
        ["local", { label: "Local" }],
        ["remote-cluster", { label: "Cloud Cluster" }],
      ]),
      runThread: vi.fn(),
    });

    expect(items).toHaveLength(2);
    const item1 = items.find((i) => i.value.includes("thread-pr-1"));
    const item2 = items.find((i) => i.value.includes("thread-pr-2"));
    expect(item1).toBeDefined();
    expect(item2).toBeDefined();

    // Verify threadWithPrs search terms and description
    expect(item1?.searchTerms).toContain("#240");
    expect(item1?.searchTerms).toContain("240");
    expect(item1?.searchTerms).toContain("https://github.com/tabs/ide/pull/240");
    expect(item1?.searchTerms).toContain("github");
    expect(item1?.searchTerms).toContain("tabs/ide");
    expect(item1?.searchTerms).toContain("feat/tabs");
    expect(item1?.searchTerms).toContain("Add tabs support");
    expect(item1?.description).toContain("#240");

    // Verify stack search terms and description
    expect(item2?.searchTerms).toContain("#242");
    expect(item2?.searchTerms).toContain("#241");
    expect(item2?.description).toContain("#242 (2 in stack)");
  });
});

describe("prompt link copy actions", () => {
  const instanceId = ProviderInstanceId.makeUnsafe("company-claude");
  const selection = { instanceId, model: "claude-model" };
  const draft = {
    prompt: "  Review & summarize\uFFFC  ",
    activeProvider: instanceId,
    modelSelectionByProvider: { [instanceId]: selection },
  };
  const project = {
    repositoryIdentity: {
      canonicalKey: "github.com/upstream/widgets",
      locator: {
        source: "git-remote",
        remoteName: "upstream",
        remoteUrl: "git@github.com:upstream/widgets.git",
      },
      origin: { canonicalKey: "github.com/fork-owner/widgets" },
    },
    defaultModelSelection: null,
  } satisfies Pick<Project, "repositoryIdentity" | "defaultModelSelection">;
  const config = {
    draft,
    project,
    thread: undefined,
    providers: [{ instanceId, driver: ProviderDriverKind.makeUnsafe("claudeAgent") }],
    defaultModelSelection: null,
  } satisfies Parameters<typeof draftPromptLinks>[0];

  it("puts only text in the plain link and uses the fork and portable driver in the contextual link", () => {
    const { plain, contextual } = draftPromptLinks(config)!;
    const plainUrl = new URL(plain);
    expect(plainUrl.origin + plainUrl.pathname).toBe("https://buildwithtabs.com/new");
    expect(Object.fromEntries(new URLSearchParams(plainUrl.hash.slice(1)))).toEqual({
      prompt: "Review & summarize",
    });

    const contextualUrl = new URL(contextual!);
    expect(Object.fromEntries(new URLSearchParams(contextualUrl.hash.slice(1)))).toEqual({
      prompt: "Review & summarize",
      repo: "fork-owner/widgets",
      provider: "claudeAgent",
      model: "claude-model",
    });
  });

  it("requires a GitHub repository and a model from the owning environment", () => {
    expect(draftPromptLinks({ ...config, providers: [] })?.contextual).toBeNull();
    expect(draftPromptLinks({ ...config, project: undefined })?.contextual).toBeNull();
    const gitlabProject = {
      ...project,
      repositoryIdentity: {
        canonicalKey: "gitlab.com/team/widgets",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@gitlab.com:team/widgets.git",
        },
      },
    } satisfies Pick<Project, "repositoryIdentity" | "defaultModelSelection">;
    expect(draftPromptLinks({ ...config, project: gitlabProject })?.contextual).toBeNull();
  });

  it("keeps a started thread on its provider when the draft has a different active provider", () => {
    const lockedInstanceId = ProviderInstanceId.makeUnsafe("company-codex");
    const link = draftPromptLinks({
      ...config,
      thread: {
        session: null,
        latestTurn: null,
        visibleItemCount: 2,
        messages: [],
        modelSelection: { instanceId: lockedInstanceId, model: "codex-model" },
      },
      providers: [
        ...config.providers,
        { instanceId: lockedInstanceId, driver: ProviderDriverKind.makeUnsafe("codex") },
      ],
    })?.contextual;
    const params = new URLSearchParams(new URL(link!).hash.slice(1));
    expect(params.get("provider")).toBe("codex");
    expect(params.get("model")).toBe("codex-model");
  });

  it("copies the generated link through the native clipboard fallback", async () => {
    const writeClipboardText = vi.fn(async () => {});
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Clipboard denied")) },
    });
    vi.stubGlobal("window", { desktopBridge: { writeClipboardText } });
    try {
      const link = draftPromptLinks(config)!.plain;
      await copyPromptLink(link, (message) => message);
      expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(link);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["  ", "\uFFFC", "\u200B", "x".repeat(PROMPT_LINK_MAX_PROMPT_LENGTH + 1)])(
    "omits an unusable prompt",
    (prompt) => {
      expect(draftPromptLinks({ ...config, draft: { ...draft, prompt } })).toBeNull();
    },
  );

  it("queues only trusted prompt links from the desktop clipboard", async () => {
    const t = (message: string) => message;
    await openCopiedPromptLink(async () => "https://example.com/new?prompt=invalid", t);
    expect(readPendingPromptLink()).toBeNull();

    const link = draftPromptLinks(config)!.plain;
    const readClipboardText = vi.fn(async () => ` ${link} `);
    await openCopiedPromptLink(readClipboardText, t);
    expect(readClipboardText).toHaveBeenCalledExactlyOnceWith("clipboard");
    const target = readPendingPromptLink();
    try {
      expect(target).toEqual({ kind: "new", search: new URL(link).hash.slice(1) });
    } finally {
      if (target) finishPromptLink(target);
    }
  });

  it("links the sent prompt without generated terminal or preview context", () => {
    const sent = [
      "Check this",
      "",
      "<terminal_context>",
      "- Terminal 1 lines 1-5:",
      "  private shell output",
      "</terminal_context>",
      "",
      "<preview_annotation>",
      "private page context",
      "</preview_annotation>",
    ].join("\n");
    const link = sentPromptLink(sent);
    expect(new URLSearchParams(new URL(link!).hash.slice(1)).get("prompt")).toBe("Check this");
  });

  it.each(["images", "files"])("omits attachment-only messages for %s", (attachmentType) => {
    const suffix = attachmentType === "images" ? "image(s)" : "files";
    const sent = `[User attached one or more ${attachmentType} without additional text. Respond using the conversation context and the attached ${suffix}.]`;
    expect(sentPromptLink(sent)).toBeNull();
  });
});
