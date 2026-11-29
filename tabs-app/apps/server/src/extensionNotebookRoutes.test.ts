import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { describe, expect, it } from "vitest";

import * as ServerConfig from "./config.ts";
import { handleExtensionNotebookRequest } from "./extensionNotebookRoutes.ts";
import { ProjectionSnapshotQuery } from "./orchestration-v2/ProjectionSnapshotQuery.ts";
import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import { RelayNotebookService } from "./relayNotebook/RelayNotebookService.ts";
import * as ServerSettings from "./serverSettings.ts";

const TOKEN = "a".repeat(48);
const PREFIX = "/internal/extension-notebook";

const item = (id: string, projectId: string | null) => ({ id, projectId, title: id });

function harness() {
  const applied: unknown[][] = [];
  const launched: Record<string, any>[] = [];
  const notebook = {
    items: [item("mine", "p1"), item("personal", null), item("theirs", "p2")],
    fired: [],
  };
  const services = {
    relay: {
      snapshot: Effect.succeed(notebook),
      apply: (ops: unknown[], context: unknown) => {
        applied.push([ops, context]);
        return Effect.succeed([]);
      },
    },
    providers: {
      getProviders: Effect.succeed([
        {
          instanceId: "claude",
          driver: "claude",
          displayName: "Claude",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "opus-5", name: "Opus 5", isCustom: false, capabilities: null }],
        },
      ]),
    },
    settings: {
      getSettings: Effect.succeed({
        defaultModelSelection: { instanceId: "claude", model: "opus-5" },
        defaultRuntimeMode: "approval-required",
      }),
    },
    launcher: {
      launch: (input: Record<string, any>) => {
        launched.push(input);
        return Effect.succeed({ threadId: "thread-9" });
      },
    },
  };
  async function call(
    path: string,
    body: unknown,
    options: { token?: string; address?: string; projectId?: string } = {},
  ): Promise<{ status: number; body: any }> {
    const request = HttpServerRequest.fromWeb(
      new Request(`http://127.0.0.1${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tabs-backend-token": options.token ?? TOKEN,
        },
        body: JSON.stringify({ projectId: options.projectId ?? "p1", ...(body as object) }),
      }),
    ).modify({ remoteAddress: Option.some(options.address ?? "127.0.0.1") });
    const response = await Effect.runPromise(
      handleExtensionNotebookRequest.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        Effect.provideService(ServerConfig.ServerConfig, {
          desktopBootstrapToken: TOKEN,
        } as unknown as ServerConfig.ServerConfig["Service"]),
        Effect.provideService(ProjectionSnapshotQuery, {
          getSnapshot: () =>
            Effect.succeed({
              projects: [
                { id: "p1", workspaceRoot: "/tmp/p1", deletedAt: null },
                { id: "gone", workspaceRoot: "/tmp/gone", deletedAt: "2026-11-01T00:00:00.000Z" },
              ],
            }),
        } as unknown as ProjectionSnapshotQuery["Service"]),
        Effect.provideService(RelayNotebookService, services.relay as never),
        Effect.provideService(ProviderRegistry.ProviderRegistry, services.providers as never),
        Effect.provideService(ServerSettings.ServerSettingsService, services.settings as never),
        Effect.provideService(ThreadLaunchService.ThreadLaunchService, services.launcher as never),
      ) as Effect.Effect<HttpServerResponse.HttpServerResponse>,
    );
    const web = HttpServerResponse.toWeb(response);
    return { status: web.status, body: await web.json() };
  }
  return { call, applied, launched };
}

describe("extension notebook routes", () => {
  it("only answers the local desktop with its token", async () => {
    const { call } = harness();
    expect((await call(`${PREFIX}/list`, {}, { token: "b".repeat(48) })).status).toBe(401);
    expect((await call(`${PREFIX}/list`, {}, { address: "10.0.0.5" })).status).toBe(404);
    expect((await call(`${PREFIX}/list`, {}, { projectId: "gone" })).status).toBe(404);
  });

  it("lists only the active project's items and personal ones", async () => {
    const { call } = harness();
    const result = await call(`${PREFIX}/list`, {});
    expect(result.status).toBe(200);
    expect(result.body.items.map((entry: { id: string }) => entry.id)).toEqual([
      "mine",
      "personal",
    ]);
  });

  it("applies as the user into the active project, and refuses out-of-scope ops", async () => {
    const { call, applied } = harness();
    const create = { op: "create", kind: "todo", title: "Ship" };
    expect((await call(`${PREFIX}/apply`, { ops: [create] })).status).toBe(200);
    expect(applied[0]?.[1]).toEqual({ author: "user", defaultProjectId: "p1", threadId: null });

    for (const ops of [
      [{ ...create, projectId: "p2" }],
      [{ op: "update", id: "theirs", title: "x" }],
      [{ op: "delete", id: "theirs" }],
    ]) {
      expect((await call(`${PREFIX}/apply`, { ops })).status).toBe(400);
    }
    expect(applied).toHaveLength(1);
    const tooMany = await call(`${PREFIX}/apply`, {
      ops: Array.from({ length: 101 }, () => create),
    });
    expect(tooMany.status).toBe(400);
    expect(applied).toHaveLength(1);
  });

  it("returns the curated model shape", async () => {
    const { call } = harness();
    expect((await call(`${PREFIX}/models`, {})).body).toEqual([
      {
        id: "claude:opus-5",
        label: "Opus 5",
        group: "Claude",
        selection: { instanceId: "claude", model: "opus-5" },
      },
    ]);
  });

  it("delegates a titled thread with the Relay note, on the default model", async () => {
    const { call, launched } = harness();
    const result = await call(`${PREFIX}/delegate`, { text: "Plan the release notes" });
    expect(result).toEqual({ status: 200, body: { threadId: "thread-9" } });
    const launch = launched[0]!;
    expect(launch.projectId).toBe("p1");
    expect(launch.title).toBe("Relay: Plan the release notes");
    expect(launch.modelSelection).toEqual({ instanceId: "claude", model: "opus-5" });
    expect(launch.initialMessage.text.startsWith("Plan the release notes\n\n(This message")).toBe(
      true,
    );
  });

  it("bounds delegate text and rejects unknown models", async () => {
    const { call, launched } = harness();
    expect((await call(`${PREFIX}/delegate`, { text: "x".repeat(8_000) })).status).toBe(200);
    expect((await call(`${PREFIX}/delegate`, { text: "x".repeat(8_001) })).status).toBe(400);
    expect((await call(`${PREFIX}/delegate`, { text: "  " })).status).toBe(400);
    expect(
      (
        await call(`${PREFIX}/delegate`, {
          text: "go",
          model: { instanceId: "nope", model: "m" },
        })
      ).status,
    ).toBe(400);
    expect(launched).toHaveLength(1);
  });
});
