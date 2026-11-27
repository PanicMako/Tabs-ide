import {
  EnvironmentId,
  PEER_WORKFLOW_INTERRUPT_PATH,
  PEER_WORKFLOW_RESULT_PATH,
  PEER_WORKFLOW_START_PATH,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { describe, expect, it, vi } from "vitest";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { make } from "./WorkflowAgentLinks.ts";

const environmentId = EnvironmentId.make("build-machine");
const origin = "https://build.example";
const time = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const turn = { threadId: "thread-1", turnId: "run-1" };
type Fetch = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
const request = {
  key: "source-run/step/attempt",
  origin: { runId: "source-run", workflow: "build", step: "step" },
  title: "Build",
  prompt: "Review the build",
  project: "/repos/build",
  outputSchema: undefined,
  model: undefined,
  thread: undefined,
  environment: environmentId,
};

function linked<T, E>(
  access: "operate" | "read",
  fetchPeer: Fetch,
  effect: Effect.Effect<T, E, PeerLinks>,
) {
  return Effect.runPromise(
    effect.pipe(
      Effect.provideService(FetchHttpClient.Fetch, fetchPeer as typeof fetch),
      Effect.provideService(
        PeerLinks,
        PeerLinks.of({
          resolve: () =>
            Effect.succeed({
              origin,
              token: Redacted.make("peer-token"),
              link: {
                environmentId,
                label: "Build machine",
                access,
                urls: [origin],
                linkedAt: time,
                expiresAt: time,
              },
            }),
          link: () => Effect.die("unused"),
          pairClient: () => Effect.die("unused"),
          list: Effect.die("unused"),
          names: Effect.die("unused"),
          unlink: () => Effect.die("unused"),
        }),
      ),
    ),
  );
}

describe("linked workflow steps", () => {
  it("starts, reads and interrupts the exact remote turn using the peer credential", async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    const fetchPeer = vi.fn<Fetch>(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(origin);
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer peer-token");
      calls.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
      if (url.pathname === PEER_WORKFLOW_START_PATH) return Response.json(turn);
      if (url.pathname === PEER_WORKFLOW_RESULT_PATH) {
        return Response.json({ ending: "completed", detail: "", reply: "ready", output: true });
      }
      return Response.json("stopped");
    });
    const actual = await linked(
      "operate",
      fetchPeer,
      Effect.gen(function* () {
        const agents = yield* make;
        const started = yield* agents.start(request, environmentId);
        const result = yield* agents.result(started, environmentId);
        const stopped = yield* agents.interrupt(started, environmentId);
        return { started, result, stopped };
      }),
    );
    expect(actual).toEqual({
      started: { ...turn, environment: environmentId },
      result: { ending: "completed", detail: "", reply: "ready", output: true },
      stopped: "stopped",
    });
    expect(calls).toEqual([
      { path: PEER_WORKFLOW_START_PATH, body: expect.objectContaining({ key: request.key }) },
      { path: PEER_WORKFLOW_RESULT_PATH, body: turn },
      { path: PEER_WORKFLOW_INTERRUPT_PATH, body: turn },
    ]);
  });

  it("refuses to start a turn with a read-only pairing", async () => {
    const fetchPeer = vi.fn<Fetch>();
    await expect(
      linked(
        "read",
        fetchPeer,
        Effect.flatMap(make, (agents) => agents.start(request, environmentId)),
      ),
    ).rejects.toThrow("This link is read-only");
    expect(fetchPeer).not.toHaveBeenCalled();
  });
});
