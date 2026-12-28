import { EnvironmentId, PeerRemoteChildCreateInput, ThreadId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { describe, expect, it } from "@effect/vitest";

import { PeerLinks } from "../PeerLinks.ts";
import * as PeerRemoteChildTransport from "./PeerRemoteChildTransport.ts";

const environmentId = EnvironmentId.make("environment:destination");
const input: PeerRemoteChildCreateInput = {
  requestId: "stable-retry-key",
  projectId: "project:destination" as never,
  providerInstanceId: "codex" as never,
  model: "model-a",
  title: "Remote child",
  prompt: "Please perform the task.",
};

describe("PeerRemoteChildTransport", () => {
  it.live("posts the idempotent child request with its operate credential", () =>
    Effect.gen(function* () {
      let requested: Request | undefined;
      const peerLinks = {
        resolve: () =>
          Effect.succeed({
            origin: "https://peer.example",
            token: Redacted.make("peer-secret"),
            link: { access: "operate" },
          }),
      } as unknown as PeerLinks["Service"];
      const fetchPeer = ((input: Request | URL, init?: RequestInit) => {
        requested = input instanceof Request ? input : new Request(input.toString(), init);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              threadId: ThreadId.make("thread:created"),
              createCommandId: "command:create" as never,
              dispatchCommandId: "command:dispatch" as never,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }) as unknown as typeof fetch;
      const transportLayer = PeerRemoteChildTransport.layerHttp.pipe(
        Layer.provide(Layer.succeed(PeerLinks, peerLinks)),
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchPeer)),
      );
      const result = yield* Effect.gen(function* () {
        const transport = yield* PeerRemoteChildTransport.PeerRemoteChildTransport;
        return yield* transport.create(environmentId, input);
      }).pipe(Effect.provide(transportLayer));

      expect(result.threadId).toBe("thread:created");
      expect(requested?.url).toBe("https://peer.example/api/links/inbound/remote-delegation/child");
      expect(requested?.method).toBe("POST");
      expect(requested?.headers.get("authorization")).toBe("Bearer peer-secret");
      const postedBody = yield* Effect.promise(() => requested!.json());
      expect(postedBody).toEqual(input);
    }),
  );

  it.live("refuses a read-only peer link before making a request", () =>
    Effect.gen(function* () {
      let fetchCalled = false;
      const peerLinks = {
        resolve: () =>
          Effect.succeed({
            origin: "https://peer.example",
            token: Redacted.make("peer-secret"),
            link: { access: "read" },
          }),
      } as unknown as PeerLinks["Service"];
      const fetchPeer = (() => {
        fetchCalled = true;
        return Promise.resolve(new Response(null, { status: 200 }));
      }) as unknown as typeof fetch;
      const transportLayer = PeerRemoteChildTransport.layerHttp.pipe(
        Layer.provide(Layer.succeed(PeerLinks, peerLinks)),
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchPeer)),
      );
      const exit = yield* Effect.gen(function* () {
        const transport = yield* PeerRemoteChildTransport.PeerRemoteChildTransport;
        return yield* Effect.exit(transport.create(environmentId, input));
      }).pipe(Effect.provide(transportLayer));

      expect(exit._tag).toBe("Failure");
      expect(fetchCalled).toBe(false);
    }),
  );
});
