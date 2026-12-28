import {
  EnvironmentAuthenticatedPrincipal,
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
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import { requirePeerSession } from "../PeerLinksHttp.ts";
import { RemoteChildTaskError, RemoteChildTaskService } from "./RemoteChildTask.ts";

const decodeInput = Schema.decodeUnknownEffect(PeerRemoteChildCreateInput);
const encodeResult = Schema.encodeUnknownEffect(PeerRemoteChildCreateResult);
const decodeStatusInput = Schema.decodeUnknownEffect(PeerRemoteChildStatusInput);
const encodeStatusResult = Schema.encodeUnknownEffect(PeerRemoteChildStatusResult);
const decodeAnswerInput = Schema.decodeUnknownEffect(PeerRemoteChildAnswerInput);
const encodeAnswerResult = Schema.encodeUnknownEffect(PeerRemoteChildAnswerResult);
const headers = {
  "cache-control": "no-store",
  "content-type": "application/json",
  "x-content-type-options": "nosniff",
} as const;

const errorResponse = (status: number, reason: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ reason, message }, { status, headers });

const createChildRoute = HttpRouter.add(
  "POST",
  PEER_REMOTE_CHILD_CREATE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) {
      return errorResponse(403, "refused", "Cross-origin browser requests are not allowed.");
    }
    const auth = yield* EnvironmentAuth;
    const authenticated = yield* auth.authenticateHttpRequest(request).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "Peer authentication is required.",
          }),
      ),
    );
    const session = yield* requirePeerSession("operate").pipe(
      Effect.provideService(EnvironmentAuthenticatedPrincipal, {
        ...authenticated,
        scopes: new Set(authenticated.scopes),
      }),
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "A valid Operate peer link session is required.",
          }),
      ),
    );
    const raw = yield* request.json.pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({ reason: "refused", message: "Expected a JSON request body." }),
      ),
    );
    const input = yield* decodeInput(raw).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({ reason: "refused", message: "Invalid remote child request." }),
      ),
    );
    const service = yield* RemoteChildTaskService;
    const result = yield* service.create(session.sessionId, input);
    const body = yield* encodeResult(result).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "Could not encode remote child result.",
          }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(body, { status: 200, headers });
  }).pipe(
    Effect.catchTag("RemoteChildTaskError", (error) =>
      Effect.succeed(
        errorResponse(
          error.reason === "refused" ? 403 : error.reason === "not_found" ? 404 : 500,
          error.reason,
          error.message,
        ),
      ),
    ),
  ),
);

const readChildStatusRoute = HttpRouter.add(
  "POST",
  PEER_REMOTE_CHILD_STATUS_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined)
      return errorResponse(403, "refused", "Cross-origin browser requests are not allowed.");
    const auth = yield* EnvironmentAuth;
    const authenticated = yield* auth.authenticateHttpRequest(request).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "Peer authentication is required.",
          }),
      ),
    );
    const session = yield* requirePeerSession("operate").pipe(
      Effect.provideService(EnvironmentAuthenticatedPrincipal, {
        ...authenticated,
        scopes: new Set(authenticated.scopes),
      }),
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "A valid Operate peer link session is required.",
          }),
      ),
    );
    const raw = yield* request.json.pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({ reason: "refused", message: "Expected a JSON request body." }),
      ),
    );
    const input = yield* decodeStatusInput(raw).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "Invalid remote child status request.",
          }),
      ),
    );
    const service = yield* RemoteChildTaskService;
    const result = yield* service.status(session.sessionId, input);
    const body = yield* encodeStatusResult(result).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "Could not encode remote child status.",
          }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(body, { status: 200, headers });
  }).pipe(
    Effect.catchTag("RemoteChildTaskError", (error) =>
      Effect.succeed(
        errorResponse(
          error.reason === "refused" ? 403 : error.reason === "not_found" ? 404 : 500,
          error.reason,
          error.message,
        ),
      ),
    ),
  ),
);

const answerChildRequestRoute = HttpRouter.add(
  "POST",
  PEER_REMOTE_CHILD_ANSWER_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined)
      return errorResponse(403, "refused", "Cross-origin browser requests are not allowed.");
    const auth = yield* EnvironmentAuth;
    const authenticated = yield* auth.authenticateHttpRequest(request).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "Peer authentication is required.",
          }),
      ),
    );
    const session = yield* requirePeerSession("operate").pipe(
      Effect.provideService(EnvironmentAuthenticatedPrincipal, {
        ...authenticated,
        scopes: new Set(authenticated.scopes),
      }),
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "A valid Operate peer link session is required.",
          }),
      ),
    );
    const raw = yield* request.json.pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({ reason: "refused", message: "Expected a JSON request body." }),
      ),
    );
    const input = yield* decodeAnswerInput(raw).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "refused",
            message: "Invalid remote child answer request.",
          }),
      ),
    );
    const service = yield* RemoteChildTaskService;
    const result = yield* service.answer(session.sessionId, input);
    const body = yield* encodeAnswerResult(result).pipe(
      Effect.mapError(
        () =>
          new RemoteChildTaskError({
            reason: "failed",
            message: "Could not encode remote child answer.",
          }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(body, { status: 200, headers });
  }).pipe(
    Effect.catchTag("RemoteChildTaskError", (error) =>
      Effect.succeed(
        errorResponse(
          error.reason === "refused" ? 403 : error.reason === "not_found" ? 404 : 500,
          error.reason,
          error.message,
        ),
      ),
    ),
  ),
);

/** Standalone linked-peer route. Server registration is intentionally separate. */
export const layerRoutes = Layer.mergeAll(
  createChildRoute,
  readChildStatusRoute,
  answerChildRequestRoute,
);
