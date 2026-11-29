import "../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EnvironmentId, ProjectId, ThreadId, TurnId } from "@tabs/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { appAtomRegistry, AppAtomRegistryProvider } from "../state/atomRegistry";
import { readModelStateAtom } from "../state/readModel";
import type { Thread } from "../types";
import DiffPanel from "./DiffPanel";

const fixture = vi.hoisted(() => ({
  kind: "t3",
  diff: vi.fn(async (_input: unknown) => ({
    diff: "diff --git a/remote.ts b/remote.ts\n--- a/remote.ts\n+++ b/remote.ts\n@@ -1 +1 @@\n-old text\n+new T3 result\n",
    ...(fixture.kind === "t3"
      ? {
          repositories: [
            {
              name: "Addon repo",
              relativePath: "packages/addon",
              repositoryPath: "/remote/addon",
              diff: "diff --git a/remote.ts b/remote.ts\n--- a/remote.ts\n+++ b/remote.ts\n@@ -1 +1 @@\n-old addon\n+new addon result\n",
            },
          ],
        }
      : {}),
  })),
  openEditor: vi.fn(),
  localApi: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useParams: ({ select }: { select: (params: unknown) => unknown }) =>
    select({ environmentId: "fixture-env", threadId: "fixture-thread" }),
  useSearch: ({ select }: { select: (search: unknown) => unknown }) => select({ diff: "1" }),
}));

vi.mock("../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../connection/environmentApiRegistry")>()),
  environmentApi: async () => ({
    orchestration: { getFullThreadDiff: fixture.diff },
    shell: { openInEditor: fixture.openEditor },
  }),
}));

vi.mock("../connection/environmentKind", async (original) => ({
  ...(await original<typeof import("../connection/environmentKind")>()),
  useEnvironmentKind: () => fixture.kind,
}));

vi.mock("../nativeApi", async (original) => ({
  ...(await original<typeof import("../nativeApi")>()),
  readNativeApi: fixture.localApi,
}));

vi.mock("../state/vcs", () => ({ useVcs: () => ({ branches: { isRepo: true } }) }));

beforeEach(() => {
  fixture.diff.mockClear();
  fixture.openEditor.mockClear();
  fixture.localApi.mockClear();
});

it.each(["t3", "tabs"])(
  "renders the %s checkpoint with the appropriate diff actions",
  async (kind) => {
    fixture.kind = kind;
    const initial = appAtomRegistry.get(readModelStateAtom);
    const id = ThreadId.make("fixture-thread");
    appAtomRegistry.set(readModelStateAtom, {
      ...initial,
      threads: [
        {
          id,
          environmentId: EnvironmentId.make("fixture-env"),
          projectId: ProjectId.make("fixture-project"),
          worktreePath: "/remote/worktree",
          turnDiffSummaries: [
            {
              turnId: TurnId.make("fixture-turn"),
              checkpointTurnCount: 1,
              completedAt: "2026-11-30T00:00:00.000Z",
              files: [],
            },
          ],
        } as unknown as Thread,
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = await render(
      <AppAtomRegistryProvider>
        <QueryClientProvider client={client}>
          <div className="flex h-96 w-[640px]">
            <DiffPanel />
          </div>
        </QueryClientProvider>
      </AppAtomRegistryProvider>,
    );
    try {
      await expect.element(page.getByText("new T3 result", { exact: true })).toBeVisible();
      expect(fixture.diff).toHaveBeenCalledWith({ threadId: id, toTurnCount: 1 });
      const comment = page.getByRole("button", { name: "Comment on lines" });
      if (kind === "t3") {
        await expect.element(comment).not.toBeInTheDocument();
        await expect.element(page.getByText("new addon result", { exact: true })).toBeVisible();
        await page.getByText("remote.ts", { exact: true }).first().click();
        expect(fixture.openEditor).not.toHaveBeenCalled();
        expect(fixture.localApi).not.toHaveBeenCalled();
      } else {
        await expect.element(comment).toBeVisible();
      }
    } finally {
      await view.unmount();
      appAtomRegistry.set(readModelStateAtom, initial);
    }
  },
);
