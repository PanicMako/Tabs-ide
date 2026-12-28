import {
  type EnvironmentId,
  PEER_HANDOFF_DISCARD_UPLOAD_PATH,
  PEER_HANDOFF_IMPORT_PATH,
  PEER_HANDOFF_PREPARE_UPLOAD_PATH,
  PEER_HANDOFF_PROJECTS_PATH,
  PEER_RECEIVE_THREAD_PATH,
  ThreadHandoffDiscardUploadInput,
  ThreadHandoffError,
  ThreadHandoffImportInput,
  ThreadHandoffImportResult,
  ThreadHandoffPeerProjectsResult,
  ThreadHandoffPrepareUploadInput,
  ThreadHandoffPrepareUploadResult,
  type ThreadId,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";

import { PeerLinks } from "../PeerLinks.ts";

const METADATA_TIMEOUT_MS = 30_000;
const TRANSFER_TIMEOUT_MS = 120_000;

const HandoffErrorPayload = Schema.Struct({
  reason: Schema.Literals(["not_found", "refused", "failed", "project_required"]),
  message: Schema.String,
});

const decodeErrorPayload = Schema.decodeUnknownOption(HandoffErrorPayload);
const decodeProjectsResult = Schema.decodeUnknownEffect(ThreadHandoffPeerProjectsResult);
const decodePrepareUploadResult = Schema.decodeUnknownEffect(ThreadHandoffPrepareUploadResult);
const decodeImportResult = Schema.decodeUnknownEffect(ThreadHandoffImportResult);
const encodePrepareUploadInput = Schema.encodeUnknownEffect(ThreadHandoffPrepareUploadInput);
const encodeDiscardUploadInput = Schema.encodeUnknownEffect(ThreadHandoffDiscardUploadInput);
const encodeImportInput = Schema.encodeUnknownEffect(ThreadHandoffImportInput);

/** Transport client used by `ThreadHandoff` to reach a peer environment's handoff HTTP endpoints. */
export class PeerHandoffTransport extends Context.Service<
  PeerHandoffTransport,
  {
    readonly listProjects: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ThreadHandoffPeerProjectsResult, ThreadHandoffError>;
    readonly prepareUpload: (
      environmentId: EnvironmentId,
      input: ThreadHandoffPrepareUploadInput,
    ) => Effect.Effect<ThreadHandoffPrepareUploadResult, ThreadHandoffError>;
    readonly uploadBytes: (
      environmentId: EnvironmentId,
      relativeUrl: string,
      bytes: Uint8Array,
      mimeType: string,
    ) => Effect.Effect<void, ThreadHandoffError>;
    readonly discardUpload: (
      environmentId: EnvironmentId,
      attachmentId: string,
    ) => Effect.Effect<void, ThreadHandoffError>;
    readonly importThread: (
      environmentId: EnvironmentId,
      input: ThreadHandoffImportInput,
    ) => Effect.Effect<ThreadHandoffImportResult, ThreadHandoffError>;
    readonly hasInboundThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean, ThreadHandoffError>;
  }
>()("tabs/peer/handoff/PeerHandoffTransport") {}

const combineSignal = (fiberSignal: AbortSignal, timeoutMs: number): AbortSignal => {
  const timer = AbortSignal.timeout(timeoutMs);
  return typeof AbortSignal.any === "function" ? AbortSignal.any([fiberSignal, timer]) : timer;
};

const responseError = async (
  response: Response,
  fallbackMessage: string,
): Promise<ThreadHandoffError> => {
  const text = await response.text().catch(() => "");
  if (text !== "") {
    try {
      const parsed = JSON.parse(text) as unknown;
      const decoded = decodeErrorPayload(parsed);
      if (decoded._tag === "Some") {
        return new ThreadHandoffError({
          reason: decoded.value.reason,
          message: decoded.value.message,
        });
      }
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "message" in parsed &&
        typeof parsed.message === "string" &&
        parsed.message.trim() !== ""
      ) {
        return new ThreadHandoffError({
          reason: response.status === 401 || response.status === 403 ? "refused" : "failed",
          message: parsed.message,
        });
      }
    } catch {
      // Plain text error body falls through below.
    }
  }
  return new ThreadHandoffError({
    reason:
      response.status === 401 || response.status === 403
        ? "refused"
        : response.status === 404
          ? "not_found"
          : "failed",
    message: text.trim() || `${fallbackMessage} (HTTP ${response.status})`,
  });
};

const makeHttp = Effect.gen(function* () {
  const peerLinks = yield* PeerLinks;
  const fetchPeer = yield* FetchHttpClient.Fetch;

  const resolveOperateLink = (environmentId: EnvironmentId) =>
    peerLinks.resolve(environmentId).pipe(
      Effect.mapError((error) => {
        const message =
          typeof error === "object" &&
          error !== null &&
          "message" in error &&
          typeof error.message === "string"
            ? error.message
            : "Could not reach the linked environment.";
        return new ThreadHandoffError({
          reason: "refused",
          message,
          cause: error,
        });
      }),
      Effect.flatMap((resolved) =>
        resolved.link.access === "operate"
          ? Effect.succeed(resolved)
          : Effect.fail(
              new ThreadHandoffError({
                reason: "refused",
                message:
                  "This link is read-only. Re-link with Operate access to move threads here.",
              }),
            ),
      ),
    );

  const requestJson = <A, R>(
    environmentId: EnvironmentId,
    options: {
      readonly method: "GET" | "POST";
      readonly path: string;
      readonly body?: unknown;
      readonly timeoutMs: number;
      readonly decode: (raw: unknown) => Effect.Effect<A, unknown, R>;
      readonly fallbackMessage: string;
    },
  ): Effect.Effect<A, ThreadHandoffError, R> =>
    Effect.gen(function* () {
      const resolved = yield* resolveOperateLink(environmentId);
      const targetUrl = new URL(options.path, resolved.origin);
      const payload = yield* Effect.tryPromise({
        try: async (signal) => {
          const response = await fetchPeer(targetUrl, {
            method: options.method,
            headers: {
              authorization: `Bearer ${Redacted.value(resolved.token)}`,
              ...(options.body === undefined ? {} : { "content-type": "application/json" }),
            },
            ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
            signal: combineSignal(signal, options.timeoutMs),
          });
          if (!response.ok) {
            throw await responseError(response, options.fallbackMessage);
          }
          if (response.status === 204) {
            return undefined;
          }
          return (await response.json()) as unknown;
        },
        catch: (error) =>
          error instanceof ThreadHandoffError
            ? error
            : new ThreadHandoffError({
                reason: "failed",
                message: options.fallbackMessage,
                cause: error,
              }),
      });
      return yield* options.decode(payload).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadHandoffError({
              reason: "failed",
              message: "The linked environment returned an unexpected response.",
              cause,
            }),
        ),
      );
    });

  const listProjects: PeerHandoffTransport["Service"]["listProjects"] = (environmentId) =>
    requestJson(environmentId, {
      method: "GET",
      path: PEER_HANDOFF_PROJECTS_PATH,
      timeoutMs: METADATA_TIMEOUT_MS,
      decode: decodeProjectsResult,
      fallbackMessage: "Could not list projects on the linked environment.",
    });

  const prepareUpload: PeerHandoffTransport["Service"]["prepareUpload"] = (environmentId, input) =>
    encodePrepareUploadInput(input).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "refused",
            message: "Invalid upload metadata.",
            cause,
          }),
      ),
      Effect.flatMap((encoded) =>
        requestJson(environmentId, {
          method: "POST",
          path: PEER_HANDOFF_PREPARE_UPLOAD_PATH,
          body: encoded,
          timeoutMs: METADATA_TIMEOUT_MS,
          decode: decodePrepareUploadResult,
          fallbackMessage: "Could not prepare bundle upload on the linked environment.",
        }),
      ),
    );

  const uploadBytes: PeerHandoffTransport["Service"]["uploadBytes"] = (
    environmentId,
    relativeUrl,
    bytes,
    mimeType,
  ) =>
    Effect.gen(function* () {
      const resolved = yield* resolveOperateLink(environmentId);
      const originUrl = new URL(resolved.origin);
      const targetUrl = new URL(relativeUrl, originUrl);
      if (
        targetUrl.origin !== originUrl.origin ||
        !targetUrl.pathname.startsWith("/api/attachments/upload/")
      ) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "The linked environment returned an invalid upload URL.",
        });
      }
      const buffer = new Uint8Array(bytes.byteLength);
      buffer.set(bytes);
      yield* Effect.tryPromise({
        try: async (signal) => {
          const response = await fetchPeer(targetUrl, {
            method: "POST",
            headers: {
              "content-type": mimeType,
              "content-length": String(buffer.byteLength),
            },
            body: buffer,
            signal: combineSignal(signal, TRANSFER_TIMEOUT_MS),
          });
          if (!response.ok) {
            throw await responseError(
              response,
              "Could not upload bundle to the linked environment.",
            );
          }
        },
        catch: (error) =>
          error instanceof ThreadHandoffError
            ? error
            : new ThreadHandoffError({
                reason: "failed",
                message: "Could not upload bundle to the linked environment.",
                cause: error,
              }),
      });
    });

  const discardUpload: PeerHandoffTransport["Service"]["discardUpload"] = (
    environmentId,
    attachmentId,
  ) =>
    encodeDiscardUploadInput({ attachmentId }).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "refused",
            message: "Invalid upload attachment id.",
            cause,
          }),
      ),
      Effect.flatMap((encoded) =>
        requestJson(environmentId, {
          method: "POST",
          path: PEER_HANDOFF_DISCARD_UPLOAD_PATH,
          body: encoded,
          timeoutMs: METADATA_TIMEOUT_MS,
          decode: () => Effect.void,
          fallbackMessage: "Could not discard uploaded bundle on the linked environment.",
        }),
      ),
    );

  const importThread: PeerHandoffTransport["Service"]["importThread"] = (environmentId, input) =>
    encodeImportInput(input).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not encode the thread handoff payload.",
            cause,
          }),
      ),
      Effect.flatMap((encoded) =>
        requestJson(environmentId, {
          method: "POST",
          path: PEER_HANDOFF_IMPORT_PATH,
          body: encoded,
          timeoutMs: TRANSFER_TIMEOUT_MS,
          decode: decodeImportResult,
          fallbackMessage: "Could not import the thread on the linked environment.",
        }),
      ),
    );

  const hasInboundThread: PeerHandoffTransport["Service"]["hasInboundThread"] = (
    environmentId,
    threadId,
  ) =>
    Effect.gen(function* () {
      const resolved = yield* resolveOperateLink(environmentId);
      const targetUrl = new URL(PEER_RECEIVE_THREAD_PATH, resolved.origin);
      targetUrl.searchParams.set("threadId", threadId);
      return yield* Effect.tryPromise({
        try: async (signal) => {
          const response = await fetchPeer(targetUrl, {
            method: "GET",
            headers: {
              authorization: `Bearer ${Redacted.value(resolved.token)}`,
            },
            signal: combineSignal(signal, METADATA_TIMEOUT_MS),
          });
          if (response.status === 404 || response.status === 403) {
            return false;
          }
          if (!response.ok) {
            throw await responseError(
              response,
              "Could not verify the moved thread on the linked environment.",
            );
          }
          return true;
        },
        catch: (error) =>
          error instanceof ThreadHandoffError
            ? error
            : new ThreadHandoffError({
                reason: "failed",
                message: "Could not verify the moved thread on the linked environment.",
                cause: error,
              }),
      });
    });

  return PeerHandoffTransport.of({
    listProjects,
    prepareUpload,
    uploadBytes,
    discardUpload,
    importThread,
    hasInboundThread,
  });
});

export const layerHttp = Layer.effect(PeerHandoffTransport, makeHttp);
