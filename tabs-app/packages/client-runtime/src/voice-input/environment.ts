import { encodeSpeechPcmRequest } from "@tabs/shared/speech";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { CloudSpeechError, OpenRouterSignInError, SPEECH_STREAM_PATH } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/unstable/http";
import type {
  CloudSpeechModelId,
  CloudSpeechProvider,
  SecretReference,
  SpeechAcceleration,
  SpeechModelUnloadTimeout,
  SpeechPostProcessingOptions,
  SpeechTranscriptionOptions,
} from "@tabs/contracts";

import type { PreparedConnection } from "../connection/model.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiClient,
  remoteHttpClientLayer,
} from "../rpc/http.ts";
import { VoiceTranscriptionError } from "./transcription.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const isCloudSpeechError = Schema.is(CloudSpeechError);
const INFERENCE_OR_DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

type EnvironmentApiClient = Effect.Success<ReturnType<typeof makeEnvironmentHttpApiClient>>;
type AuthorizationHeaders = { readonly authorization?: string };

// The local environment authenticates with its session cookie; a paired one sends its bearer token.
// DPoP-bound relay connections need a per-request proof that dictation does not sign yet.
const authorizationHeaders = (
  prepared: PreparedConnection,
): Effect.Effect<AuthorizationHeaders, VoiceTranscriptionError> => {
  const authorization = prepared.httpAuthorization;
  if (authorization === null) return Effect.succeed({});
  if (authorization._tag === "Bearer") {
    return Effect.succeed({ authorization: `Bearer ${authorization.token}` });
  }
  return Effect.fail(
    new VoiceTranscriptionError({
      code: "unavailable",
      message: "Dictation is not available over this connection yet.",
    }),
  );
};

const request = <A, E>(input: {
  readonly prepared: PreparedConnection;
  readonly path: string;
  readonly timeoutMs?: number;
  readonly sensitiveRequest?: boolean;
  readonly canSend?: () => boolean;
  readonly run: (input: {
    readonly client: EnvironmentApiClient;
    readonly headers: AuthorizationHeaders;
  }) => Effect.Effect<A, E>;
}) => {
  const fetchRequest: typeof globalThis.fetch = async (request, init) => {
    init?.signal?.throwIfAborted();
    if (input.canSend?.() === false) throw new DOMException("Audio consent changed.", "AbortError");
    return globalThis.fetch(request, init);
  };
  const run = Effect.gen(function* () {
    const headers = yield* authorizationHeaders(input.prepared);
    const client = yield* makeEnvironmentHttpApiClient(input.prepared.httpBaseUrl);
    return yield* executeEnvironmentHttpRequest(
      environmentEndpointUrl(input.prepared.httpBaseUrl, input.path),
      input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      Effect.suspend(() =>
        input.canSend?.() === false ? Effect.interrupt : input.run({ client, headers }),
      ),
    );
  }).pipe(Effect.provide(remoteHttpClientLayer(fetchRequest)));

  return input.sensitiveRequest
    ? run.pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          cache: "no-store",
          redirect: "error",
          credentials: input.prepared.httpAuthorization === null ? "same-origin" : "omit",
        }),
      )
    : run;
};

export const getEnvironmentSpeechStatus = (prepared: PreparedConnection) =>
  request({
    prepared,
    path: "/api/voice/status",
    sensitiveRequest: true,
    run: ({ client, headers }) => client.voice.status({ headers }),
  });

export const getEnvironmentSpeechStreamUrl = (prepared: PreparedConnection) =>
  request({
    prepared,
    path: "/api/auth/websocket-ticket",
    run: ({ client, headers }) => client.auth.webSocketTicket({ headers }),
  }).pipe(
    Effect.map(({ ticket }) => {
      const url = new URL(SPEECH_STREAM_PATH, prepared.httpBaseUrl);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("wsTicket", ticket);
      return url.toString();
    }),
  );

export const getEnvironmentSpeechModels = (
  prepared: PreparedConnection,
  includeBenchmarks = false,
) => {
  const query = includeBenchmarks ? { benchmarks: "1" as const } : {};
  return request({
    prepared,
    path: "/api/voice/models",
    run: ({ client, headers }) => client.voice.models({ headers, query }),
  });
};

export const downloadEnvironmentSpeechModel = (prepared: PreparedConnection, modelId: string) =>
  request({
    prepared,
    path: "/api/voice/models/download",
    timeoutMs: INFERENCE_OR_DOWNLOAD_TIMEOUT_MS,
    run: ({ client, headers }) => client.voice.downloadModel({ headers, payload: { modelId } }),
  });

export const selectEnvironmentSpeechModel = (prepared: PreparedConnection, modelId: string) =>
  request({
    prepared,
    path: "/api/voice/models/select",
    run: ({ client, headers }) => client.voice.selectModel({ headers, payload: { modelId } }),
  });

export const cancelEnvironmentSpeechModelDownload = (
  prepared: PreparedConnection,
  modelId: string,
) =>
  request({
    prepared,
    path: "/api/voice/models/cancel",
    run: ({ client, headers }) =>
      client.voice.cancelModelDownload({ headers, payload: { modelId } }),
  });

export const transcribeEnvironmentPcm = (
  prepared: PreparedConnection,
  pcm: Uint8Array,
  options: SpeechTranscriptionOptions,
  canSend: () => boolean,
  modelId?: string,
) =>
  request({
    prepared,
    path: "/api/voice/transcribe",
    sensitiveRequest: true,
    canSend,
    timeoutMs: INFERENCE_OR_DOWNLOAD_TIMEOUT_MS,
    run: ({ client, headers }) =>
      client.voice.transcribe({
        headers,
        query: modelId === undefined ? {} : { modelId },
        payload: encodeSpeechPcmRequest(pcm, options),
      }),
  });

export const updateEnvironmentSpeechAcceleration = (
  prepared: PreparedConnection,
  acceleration: SpeechAcceleration,
) =>
  request({
    prepared,
    path: "/api/voice/acceleration",
    run: ({ client, headers }) =>
      client.voice.updateAcceleration({ headers, payload: { acceleration } }),
  });

export const updateEnvironmentSpeechModelUnloadTimeout = (
  prepared: PreparedConnection,
  timeout: SpeechModelUnloadTimeout,
) =>
  request({
    prepared,
    path: "/api/voice/model-unload-timeout",
    run: ({ client, headers }) =>
      client.voice.updateModelUnloadTimeout({ headers, payload: { timeout } }),
  });

export const linkEnvironmentSpeechModels = (prepared: PreparedConnection, path: string) =>
  request({
    prepared,
    path: "/api/voice/models/link",
    // Hashing several multi-gigabyte files takes longer than an ordinary request.
    timeoutMs: INFERENCE_OR_DOWNLOAD_TIMEOUT_MS,
    run: ({ client, headers }) => client.voice.linkModels({ headers, payload: { path } }),
  });

export const removeEnvironmentSpeechModel = (prepared: PreparedConnection, modelId: string) =>
  request({
    prepared,
    path: "/api/voice/models/remove",
    run: ({ client, headers }) => client.voice.removeModel({ headers, payload: { modelId } }),
  });

export const getEnvironmentSpeechSession = (prepared: PreparedConnection) =>
  request({
    prepared,
    path: "/api/auth/session",
    sensitiveRequest: true,
    run: ({ client, headers }) => client.auth.session({ headers }),
  });

export const getCloudSpeechCredentialSession = getEnvironmentSpeechSession;

export const getCloudSpeechKeys = (prepared: PreparedConnection) =>
  request({
    prepared,
    path: "/api/voice/cloud/keys",
    sensitiveRequest: true,
    run: ({ client, headers }) => client.voice.cloudKeys({ headers }),
  });

export const getCloudSpeechModels = (prepared: PreparedConnection) =>
  request({
    prepared,
    path: "/api/voice/cloud/openrouter/models",
    sensitiveRequest: true,
    run: ({ client, headers }) => client.voice.cloudModels({ headers }),
  });

const openRouterPath = "/api/voice/cloud/openrouter/sign-in";
const isSignInError = Schema.is(OpenRouterSignInError);

/** Only this machine's own browser can reach a loopback callback. An SSH
 * tunnel or remote connection may also use a local API address. */
export function startOpenRouterSignIn(prepared: PreparedConnection, localDesktop: boolean) {
  const base = new URL(prepared.httpBaseUrl);
  const loopback =
    localDesktop &&
    prepared.target._tag === "PrimaryConnectionTarget" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  return request({
    prepared,
    path: openRouterPath,
    sensitiveRequest: true,
    run: ({ client, headers }) =>
      client.voice.startOpenRouterSignIn({ headers, payload: { loopback } }),
  }).pipe(
    Effect.flatMap((result) => {
      const url = URL.parse(result.authorizationUrl);
      const callback = url?.searchParams.get("callback_url");
      // Reconstruct the allowed URL shape before opening a link from a paired environment.
      const allowed = [
        "key_label",
        "state",
        "code_challenge",
        "code_challenge_method",
        ...(result.pasteCode ? [] : ["callback_url"]),
      ];
      if (
        !url ||
        url.origin !== "https://openrouter.ai" ||
        url.pathname !== "/auth" ||
        url.username ||
        url.password ||
        url.hash ||
        !allowed.every((key) => url.searchParams.getAll(key).length === 1) ||
        url.searchParams.size !== allowed.length ||
        url.searchParams.get("state") !== result.state ||
        url.searchParams.get("key_label") !== "Tabs Voice" ||
        url.searchParams.get("code_challenge_method") !== "S256" ||
        !/^[A-Za-z0-9_-]{43}$/u.test(url.searchParams.get("code_challenge") ?? "") ||
        (!result.pasteCode &&
          (!loopback ||
            !callback ||
            !/^http:\/\/localhost:[1-9]\d{0,4}\/api\/voice\/cloud\/openrouter\/callback$/u.test(
              callback,
            ) ||
            !URL.canParse(callback)))
      )
        return Effect.fail(new OpenRouterSignInError({ reason: "unavailable" }));
      return Effect.succeed(result);
    }),
  );
}

export const finishOpenRouterSignIn = (
  prepared: PreparedConnection,
  state: string,
  code: string | null,
) =>
  request({
    prepared,
    path: openRouterPath + "/code",
    sensitiveRequest: true,
    run: ({ client, headers }) =>
      client.voice.finishOpenRouterSignIn({
        headers,
        payload: { state, code: code === null ? null : Redacted.make(code) },
      }),
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "RemoteEnvironmentAuthFetchError" && isSignInError(error.cause)
        ? error.cause
        : error,
    ),
  );

export const getOpenRouterSignInStatus = (prepared: PreparedConnection, state: string) =>
  request({
    prepared,
    path: openRouterPath + "/status",
    sensitiveRequest: true,
    run: ({ client, headers }) =>
      client.voice.openRouterSignInStatus({ headers, payload: { state } }),
  });

export const cancelOpenRouterSignIn = (prepared: PreparedConnection, state: string) =>
  request({
    prepared,
    path: openRouterPath + "/cancel",
    sensitiveRequest: true,
    run: ({ client, headers }) =>
      client.voice.cancelOpenRouterSignIn({ headers, payload: { state } }),
  });

/** Saves a credential on the connected environment. Null clears the credential. */
export const setCloudSpeechKey = (
  prepared: PreparedConnection,
  provider: CloudSpeechProvider,
  key: string | SecretReference | null,
) =>
  request({
    prepared,
    path: `/api/voice/cloud/${provider}/key`,
    sensitiveRequest: true,
    run: ({ client, headers }) =>
      client.voice.setCloudKey({
        headers,
        params: { provider },
        payload: { key: key === null || typeof key !== "string" ? key : Redacted.make(key) },
      }),
  });

export const transcribeCloudPcm = (
  prepared: PreparedConnection,
  provider: CloudSpeechProvider,
  pcm: Uint8Array,
  options: SpeechTranscriptionOptions,
  canSend: () => boolean,
  model?: CloudSpeechModelId,
  expectedModel?: string,
) => {
  const query = {
    ...(model === undefined ? {} : { model }),
    ...(expectedModel === undefined ? {} : { expectedModel }),
  };
  return request({
    prepared,
    path: `/api/voice/cloud/${provider}/transcribe`,
    sensitiveRequest: true,
    canSend,
    timeoutMs: 130_000,
    run: ({ client, headers }) =>
      client.voice.transcribeCloud({
        headers,
        params: { provider },
        query,
        payload: encodeSpeechPcmRequest(pcm, options),
      }),
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "RemoteEnvironmentAuthFetchError" && isCloudSpeechError(error.cause)
        ? new VoiceTranscriptionError({
            code: "transcription-failed",
            message: error.cause.message,
          })
        : error,
    ),
  );
};

/** Asks the environment's writing model to clean a transcript; a separate opt-in from dictation. */
export const postProcessEnvironmentTranscript = (
  prepared: PreparedConnection,
  transcript: string,
  draft: {
    readonly text: string;
    readonly selection: { readonly start: number; readonly end: number };
  },
  options: SpeechPostProcessingOptions,
  canSend: () => boolean,
) =>
  request({
    prepared,
    path: "/api/voice/post-process",
    canSend,
    timeoutMs: INFERENCE_OR_DOWNLOAD_TIMEOUT_MS,
    run: ({ client, headers }) =>
      client.voice.postProcess({ headers, payload: { transcript, draft, options } }),
  });
