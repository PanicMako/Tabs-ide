import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  TurnItemId,
  type ThreadHandoffOptionsResult,
  type ThreadHandoffRequestRecord,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppAtomRegistryProvider, resetAppAtomRegistryForTests } from "~/state/atomRegistry";
import { Dialog } from "../ui/dialog";
import {
  closeThreadHandoffDialog,
  fetchThreadHandoffOptions,
  openThreadHandoffDialog,
  registerThreadHandoffApi,
  resolveThreadHandoffSnapshot,
  resolveScopedThreadHandoffSnapshot,
  resolveThreadLinkOriginSnapshot,
  startThreadHandoff,
} from "~/state/threadHandoff";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { ThreadHandoffBanner, threadHandoffSendBlockReason } from "./ThreadHandoffBanner";
import { ThreadHandoffDialogBody } from "./ThreadHandoffDialog";

afterEach(() => {
  closeThreadHandoffDialog();
  resetAppAtomRegistryForTests();
  registerThreadHandoffApi(null);
});

const envId = EnvironmentId.make("env-workstation");
const threadId = ThreadId.make("thread-web-1");
const projectId = ProjectId.make("project-web-1");

describe("ThreadHandoff UI & state", () => {
  it("computes composer send block reasons accurately", () => {
    expect(threadHandoffSendBlockReason({ handoff: null })).toBeNull();
    expect(
      threadHandoffSendBlockReason({
        handoff: {
          state: "pending",
          handoffId: "h1",
          environmentId: envId,
          label: "Workstation",
        },
      }),
    ).toBeNull();
    expect(
      threadHandoffSendBlockReason({
        handoff: {
          state: "departing",
          handoffId: "h1",
          environmentId: envId,
          label: "Workstation",
        },
      }),
    ).toContain("Moving thread to Workstation");
    expect(
      threadHandoffSendBlockReason({
        handoff: {
          state: "departed",
          handoffId: "h1",
          environmentId: envId,
          label: "Workstation",
          threadId: ThreadId.make("thread:import:dest"),
        },
      }),
    ).toContain("moved to Workstation");
    expect(
      threadHandoffSendBlockReason({
        linkOrigin: { sessionId: "s1" as never, label: "Laptop", access: "operate" },
      }),
    ).toContain("Adopt this moved thread");
    expect(
      threadHandoffSendBlockReason({
        linkOrigin: {
          sessionId: "s1" as never,
          label: "Laptop",
          access: "operate",
          adopted: true,
        },
      }),
    ).toBeNull();
  });

  it("treats an empty live snapshot as authoritative over stale projected handoff data", () => {
    const staleHandoff = {
      state: "pending" as const,
      handoffId: "h-stale",
      environmentId: envId,
      label: "Workstation",
    };
    const staleLinkOrigin = {
      sessionId: "s1" as never,
      label: "Laptop",
      access: "operate" as const,
    };
    const snapshot = {
      threadId,
      handoff: null,
      linkOrigin: null,
      requests: [],
    };

    expect(resolveThreadHandoffSnapshot(snapshot, staleHandoff)).toBeNull();
    expect(resolveThreadLinkOriginSnapshot(snapshot, staleLinkOrigin)).toBeNull();
    expect(resolveThreadHandoffSnapshot(null, staleHandoff)).toEqual(staleHandoff);
  });

  it("rejects live snapshots from a previous environment or thread scope", () => {
    const snapshot = { threadId, handoff: null, linkOrigin: null, requests: [] };
    const previous = { scopeKey: JSON.stringify([envId, threadId]), snapshot };
    expect(
      resolveScopedThreadHandoffSnapshot(
        previous,
        JSON.stringify([envId, ThreadId.make("next")]),
        ThreadId.make("next"),
      ),
    ).toBeNull();
    expect(
      resolveScopedThreadHandoffSnapshot(
        previous,
        JSON.stringify([EnvironmentId.make("env-next"), threadId]),
        threadId,
      ),
    ).toBeNull();
    expect(resolveScopedThreadHandoffSnapshot(previous, previous.scopeKey, threadId)).toBe(
      snapshot,
    );
  });

  it("routes options and start calls through environment-scoped ThreadHandoffApi", async () => {
    const optionsMock = vi.fn(async () => ({
      options: [{ environmentId: envId, label: "Workstation", projectId, reason: null }],
    }));
    const startMock = vi.fn(async () => ({
      state: "departed" as const,
      handoffId: "h-1",
      environmentId: envId,
      label: "Workstation",
      threadId: ThreadId.make("thread:import:dest"),
    }));

    const unregister = registerThreadHandoffApi(
      {
        options: optionsMock,
        start: startMock,
        cancel: async () => undefined,
        adopt: async () => undefined,
      },
      envId,
    );

    const opts = await fetchThreadHandoffOptions(threadId, envId);
    expect(opts.options).toHaveLength(1);
    const result = await startThreadHandoff({ threadId, environmentId: envId, projectId }, envId);
    expect(result.state).toBe("departed");
    expect(optionsMock).toHaveBeenCalledWith({ threadId });
    expect(startMock).toHaveBeenCalledWith({ threadId, environmentId: envId, projectId });
    unregister();
  });

  it("renders ThreadHandoffBanner states and HandoffRequestCard cleanly", () => {
    const fencedHtml = renderToStaticMarkup(
      <AppAtomRegistryProvider>
        <ThreadHandoffBanner
          threadId={threadId}
          linkOrigin={{ sessionId: "s1" as never, label: "Laptop", access: "operate" }}
        />
      </AppAtomRegistryProvider>,
    );
    expect(fencedHtml).toContain("Adopt thread");
    expect(fencedHtml).toContain("Moved here from Laptop");

    const pendingHtml = renderToStaticMarkup(
      <AppAtomRegistryProvider>
        <ThreadHandoffBanner
          threadId={threadId}
          handoff={{
            state: "pending",
            handoffId: "h1",
            environmentId: envId,
            label: "Workstation",
          }}
        />
      </AppAtomRegistryProvider>,
    );
    expect(pendingHtml).toContain("Cancel move");

    const failedHtml = renderToStaticMarkup(
      <AppAtomRegistryProvider>
        <ThreadHandoffBanner
          threadId={threadId}
          handoff={{
            state: "failed",
            handoffId: "h2",
            environmentId: envId,
            label: "Workstation",
            lastError: "Peer unreachable",
          }}
        />
      </AppAtomRegistryProvider>,
    );
    expect(failedHtml).toContain("Peer unreachable");
    expect(failedHtml).toContain("Try again");

    const request: ThreadHandoffRequestRecord = {
      id: TurnItemId.makeUnsafe("turn-item:h1"),
      threadId,
      runId: null,
      nodeId: null,
      environmentId: envId,
      label: "Workstation",
      projectId,
      continuationPrompt: "Run final test suite",
      handoffStatus: "pending",
      createdAt: DateTime.makeUnsafe("2026-12-26T10:00:00Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-26T10:00:00Z"),
    };
    const cardHtml = renderToStaticMarkup(
      <AppAtomRegistryProvider>
        <HandoffRequestCard request={request} />
      </AppAtomRegistryProvider>,
    );
    expect(cardHtml).toContain("Continue this thread on Workstation?");
    expect(cardHtml).toContain("Run final test suite");
    expect(cardHtml).toContain("Move thread");
    expect(cardHtml).toContain("Stay here");

    const settledHtml = renderToStaticMarkup(
      <AppAtomRegistryProvider>
        <HandoffRequestCard request={{ ...request, handoffStatus: "declined" }} />
      </AppAtomRegistryProvider>,
    );
    expect(settledHtml).toContain("Stayed on this machine");
  });

  it("renders ThreadHandoffDialogContent options and unavailability reasons", () => {
    openThreadHandoffDialog({ threadId, environmentId: envId });
    const initialOptions: ThreadHandoffOptionsResult = {
      options: [
        { environmentId: envId, label: "Workstation", projectId, reason: null },
        {
          environmentId: EnvironmentId.make("env-ro"),
          label: "Read-only Box",
          projectId: null,
          reason: "This link only allows reading threads.",
        },
      ],
    };
    const dialogHtml = renderToStaticMarkup(
      <AppAtomRegistryProvider>
        <Dialog open>
          <ThreadHandoffDialogBody
            target={{ threadId, environmentId: envId }}
            initialOptions={initialOptions}
          />
        </Dialog>
      </AppAtomRegistryProvider>,
    );
    expect(dialogHtml).toContain("Continue on another machine");
    expect(dialogHtml).toContain("Workstation");
    expect(dialogHtml).toContain("Read-only Box");
    expect(dialogHtml).toContain("This link only allows reading threads.");
  });
});
