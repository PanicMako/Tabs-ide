import {
  EnvironmentId,
  PEER_REMOTE_CHILD_CREATE_PATH,
  PEER_REMOTE_CHILD_STATUS_PATH,
  PEER_REMOTE_CHILD_ANSWER_PATH,
  PeerRemoteChildAnswerInput,
  PeerRemoteChildAnswerResult,
  PeerRemoteChildCreateInput,
  PeerRemoteChildCreateResult,
  PeerRemoteChildStatusInput,
  PeerRemoteChildStatusResult,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";

import { PeerLinks } from "../PeerLinks.ts";
import { RemoteChildTaskError } from "./RemoteChildTask.ts";

const decodeResult = Schema.decodeUnknownEffect(PeerRemoteChildCreateResult);
const encodeInput = Schema.encodeUnknownEffect(PeerRemoteChildCreateInput);
const decodeStatus = Schema.decodeUnknownEffect(PeerRemoteChildStatusResult);
const encodeStatusInput = Schema.encodeUnknownEffect(PeerRemoteChildStatusInput);
const decodeAnswer = Schema.decodeUnknownEffect(PeerRemoteChildAnswerResult);
const encodeAnswerInput = Schema.encodeUnknownEffect(PeerRemoteChildAnswerInput);

export class PeerRemoteChildTransport extends Context.Service<
  PeerRemoteChildTransport,
  {
    readonly create: (
      environmentId: EnvironmentId,
      input: PeerRemoteChildCreateInput,
    ) => Effect.Effect<PeerRemoteChildCreateResult, RemoteChildTaskError>;
    readonly status: (
      environmentId: EnvironmentId,
      input: PeerRemoteChildStatusInput,
    ) => Effect.Effect<PeerRemoteChildStatusResult, RemoteChildTaskError>;
    readonly answer: (
      environmentId: EnvironmentId,
      input: PeerRemoteChildAnswerInput,
    ) => Effect.Effect<PeerRemoteChildAnswerResult, RemoteChildTaskError>;
  }
>()("tabs/peer/remoteDelegation/PeerRemoteChildTransport") {}

const layerEffect = Effect.gen(function* () {
  const peerLinks = yield* PeerLinks;
  const fetchPeer = yield* FetchHttpClient.Fetch;
  const resolve = (environmentId: EnvironmentId) =>
    peerLinks.resolve(environmentId).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "Could not resolve the linked environment.",
          }),
      ),
      Effect.flatMap((resolved) =>
        resolved.link.access === "operate"
          ? Effect.succeed(resolved)
          : Effect.fail(
              new RemoteChildTaskError({ reason: "refused", message: "This link is read-only." }),
            ),
      ),
    );

  const create: PeerRemoteChildTransport["Service"]["create"] = (environmentId, input) =>
    Effect.gen(function* () {
      const resolved = yield* resolve(environmentId);
      const body = yield* encodeInput(input).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "refused",
              message: "Invalid remote child request.",
            }),
        ),
      );
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetchPeer(new URL(PEER_REMOTE_CHILD_CREATE_PATH, resolved.origin), {
            method: "POST",
            headers: {
              authorization: `Bearer ${Redacted.value(resolved.token)}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          }),
        catch: () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "Could not reach the linked environment.",
          }),
      });
      if (!response.ok) {
        return yield* new RemoteChildTaskError({
          reason:
            response.status === 403 ? "refused" : response.status === 404 ? "not_found" : "failed",
          message: `Remote child creation failed (HTTP ${response.status}).`,
        });
      }
      const raw = yield* Effect.tryPromise({
        try: () => response.json() as Promise<unknown>,
        catch: () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "The linked environment returned invalid JSON.",
          }),
      });
      return yield* decodeResult(raw).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "The linked environment returned an unexpected response.",
            }),
        ),
      );
    });

  const status: PeerRemoteChildTransport["Service"]["status"] = (environmentId, input) =>
    Effect.gen(function* () {
      const resolved = yield* resolve(environmentId);
      const body = yield* encodeStatusInput(input).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "refused",
              message: "Invalid remote child status request.",
            }),
        ),
      );
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetchPeer(new URL(PEER_REMOTE_CHILD_STATUS_PATH, resolved.origin), {
            method: "POST",
            headers: {
              authorization: `Bearer ${Redacted.value(resolved.token)}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          }),
        catch: () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "Could not reach the linked environment.",
          }),
      });
      if (!response.ok)
        return yield* new RemoteChildTaskError({
          reason:
            response.status === 403 ? "refused" : response.status === 404 ? "not_found" : "failed",
          message: `Remote child status failed (HTTP ${response.status}).`,
        });
      const raw = yield* Effect.tryPromise({
        try: () => response.json() as Promise<unknown>,
        catch: () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "The linked environment returned invalid JSON.",
          }),
      });
      return yield* decodeStatus(raw).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "The linked environment returned unexpected status.",
            }),
        ),
      );
    });

  const answer: PeerRemoteChildTransport["Service"]["answer"] = (environmentId, input) =>
    Effect.gen(function* () {
      const resolved = yield* resolve(environmentId);
      const body = yield* encodeAnswerInput(input).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "refused",
              message: "Invalid remote child answer request.",
            }),
        ),
      );
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetchPeer(new URL(PEER_REMOTE_CHILD_ANSWER_PATH, resolved.origin), {
            method: "POST",
            headers: {
              authorization: `Bearer ${Redacted.value(resolved.token)}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          }),
        catch: () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "Could not reach the linked environment.",
          }),
      });
      if (!response.ok)
        return yield* new RemoteChildTaskError({
          reason:
            response.status === 403 ? "refused" : response.status === 404 ? "not_found" : "failed",
          message: `Remote child answer failed (HTTP ${response.status}).`,
        });
      const raw = yield* Effect.tryPromise({
        try: () => response.json() as Promise<unknown>,
        catch: () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "The linked environment returned invalid JSON.",
          }),
      });
      return yield* decodeAnswer(raw).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "The linked environment returned an unexpected answer response.",
            }),
        ),
      );
    });

  return PeerRemoteChildTransport.of({ create, status, answer });
});

export const layerHttp = Layer.effect(PeerRemoteChildTransport, layerEffect);
