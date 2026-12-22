import { expect, it } from "@effect/vitest";
import { WS_METHODS } from "@tabs/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { type RpcMessage, RpcServer } from "effect/unstable/rpc";

import { withMobileSettings } from "./mobileSettingsProtocol.ts";

const harness = Effect.gen(function* () {
  const requests: RpcMessage.FromClientEncoded[] = [];
  const replies: RpcMessage.FromServerEncoded[] = [];
  const receive = yield* Deferred.make<Parameters<RpcServer.Protocol["Service"]["run"]>[0]>();
  const protocol = withMobileSettings(
    yield* RpcServer.Protocol.make((write) =>
      Effect.gen(function* () {
        yield* Deferred.succeed(receive, write);
        return {
          disconnects: yield* Queue.unbounded<number>(),
          send: (_, reply) =>
            Effect.sync(() => {
              replies.push(reply);
            }),
          end: () => Effect.void,
          clientIds: Effect.succeed(new Set([0, 1])),
          initialMessage: Effect.succeedNone,
          supportsAck: true,
          supportsTransferables: false,
          supportsSpanPropagation: true,
          supportsNotifications: true,
          codecFor: Schema.toCodecJson,
        };
      }),
    ),
  );
  yield* protocol
    .run((_, request) =>
      Effect.sync(() => {
        requests.push(request);
      }),
    )
    .pipe(Effect.forkScoped({ startImmediately: true }));
  const write = yield* Deferred.await(receive);
  return {
    requests,
    replies,
    write,
    send: protocol.send,
    request: (tag: string, id: string, payload: unknown = {}, client = 0) =>
      write(client, { _tag: "Request", id, tag, payload, headers: [] }),
  };
});

const settings = {
  agentFeedback: "on-request",
  responseStreamingMode: "token",
  projectSettingsOverrides: {
    a: { responseStreamingMode: "token", keep: true },
    b: { responseStreamingMode: "turn" },
  },
};
const expected = {
  agentFeedback: { mode: "on-request" },
  responseStreamingMode: "paragraph",
  projectSettingsOverrides: {
    a: { responseStreamingMode: "paragraph", keep: true },
    b: { responseStreamingMode: "turn" },
  },
};

it.effect("projects snapshots and live changes only for the mobile config request", () =>
  Effect.gen(function* () {
    const { request, write, replies, send } = yield* harness;
    yield* request(WS_METHODS.subscribeServerConfig, "1");
    yield* request("orchestration.subscribeThread", "1", {}, 1);
    const event = { type: "snapshot", config: { settings, providers: [] } };
    const unchanged = { type: "providerStatuses", payload: { providers: [] } };
    const update = { type: "settingsUpdated", payload: { settings } };
    const chunk = { _tag: "Chunk", requestId: "1", values: [event, unchanged, update] } as const;
    yield* send(0, chunk);
    yield* send(1, chunk);
    yield* write(0, { _tag: "Interrupt", requestId: "1" });
    yield* send(0, chunk);
    expect(replies[0]).toEqual({
      ...chunk,
      values: [
        { type: "snapshot", config: { settings: expected, providers: [] } },
        unchanged,
        { type: "settingsUpdated", payload: { settings: expected } },
      ],
    });
    expect(replies[1]).toBe(chunk);
    expect(replies[2]).toBe(chunk);
    expect(settings.responseStreamingMode).toBe("token");
    expect(settings.projectSettingsOverrides.a.responseStreamingMode).toBe("token");
  }),
);

it.effect(
  "translates the settings RPC wire values without changing an error or reusing a finished request",
  () =>
    Effect.gen(function* () {
      const { request, requests, replies, send } = yield* harness;
      yield* request(WS_METHODS.serverUpdateSettings, "1", {
        patch: { agentFeedback: { mode: "on-request" } },
      });
      expect(requests[0]).toMatchObject({ payload: { patch: { agentFeedback: "on-request" } } });
      const success = {
        _tag: "Exit",
        requestId: "1",
        exit: { _tag: "Success", value: settings },
      } as const;
      yield* send(0, success);
      yield* send(0, success);
      expect(replies[0]).toMatchObject({ exit: { value: expected } });
      expect(replies[1]).toBe(success);
      yield* request(WS_METHODS.serverGetConfig, "1");
      yield* send(0, { ...success, exit: { _tag: "Success", value: { settings } } });
      expect(replies[2]).toMatchObject({ exit: { value: { settings: expected } } });
      yield* request(WS_METHODS.serverGetSettings, "1");
      const failure = {
        _tag: "Exit",
        requestId: "1",
        exit: { _tag: "Failure", cause: [] },
      } as const;
      yield* send(0, failure);
      expect(replies[3]).toBe(failure);
    }),
);
