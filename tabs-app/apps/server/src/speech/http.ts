import { decodeSpeechPcmRequest } from "@tabs/shared/speech";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  CloudSpeechKeyInput,
  OpenRouterSignInFinish,
  type AuthEnvironmentScope,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  type EnvironmentSpeechModels,
  EnvironmentVoiceBodyLimit,
  SPEECH_MAX_OPTIONS_BYTES,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as HttpIncomingMessage from "effect/unstable/http/HttpIncomingMessage";
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import * as OpenRouterSignIn from "./OpenRouterSignIn.ts";
import * as SpeechPostProcessing from "./postProcessing.ts";
import * as SpeechService from "./SpeechService.ts";

const MAX_TRANSCRIBE_BODY_BYTES = SpeechService.MAX_SPEECH_BYTES + SPEECH_MAX_OPTIONS_BYTES + 4;
const parseAudio = Option.liftThrowable(decodeSpeechPcmRequest);
const decodeCloudKey = Schema.decodeUnknownOption(CloudSpeechKeyInput);
const decodeSignIn = Schema.decodeUnknownOption(OpenRouterSignInFinish);
const MAX_CLOUD_KEY_BODY_BYTES = FileSystem.Size(32 * 1024);

const bodyLimit = Layer.succeed(EnvironmentVoiceBodyLimit, (effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (Number(request.headers["content-length"]) > MAX_TRANSCRIBE_BODY_BYTES)
      return yield* failEnvironmentInvalidRequest("invalid_audio");
    return yield* effect.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        FileSystem.Size(MAX_TRANSCRIBE_BODY_BYTES),
      ),
    );
  }),
);

const mapSpeechError = <A, R>(effect: Effect.Effect<A, SpeechService.SpeechError, R>) =>
  effect.pipe(
    Effect.catchTags({
      SpeechInvalidAudioError: () => failEnvironmentInvalidRequest("invalid_audio"),
      SpeechUnsupportedPlatformError: () => failEnvironmentInvalidRequest("speech_unavailable"),
      SpeechBusyError: () => failEnvironmentInvalidRequest("speech_busy"),
      SpeechDownloadCancelledError: () => failEnvironmentInvalidRequest("speech_busy"),
      SpeechModelNotFoundError: () => failEnvironmentInvalidRequest("invalid_command"),
      SpeechOperationError: (error) => failEnvironmentInternal("internal_error", error),
    }),
  );

// A linked model's origin is a path on this machine; only filesystem readers may see it.
// Untraced: it runs inside each handler's own span.
const withoutHostPaths = Effect.fnUntraced(function* (result: EnvironmentSpeechModels) {
  const session = yield* EnvironmentAuthenticatedPrincipal;
  if (session.scopes.has(AuthAccessWriteScope)) return result;
  return { models: result.models.map(({ linkedFrom: _, ...model }) => model) };
});

export const speechHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "voice",
  Effect.fnUntraced(function* (handlers) {
    const speech = yield* SpeechService.SpeechService;
    const cloud = yield* CloudSpeech.CloudSpeech;
    const openRouter = yield* OpenRouterSignIn.make.pipe(Effect.provide(FetchHttpClient.layer));
    const postProcessing = yield* SpeechPostProcessing.SpeechPostProcessing;
    const guard = Effect.fnUntraced(function* (
      endpoint: string,
      scope: AuthEnvironmentScope = AuthOrchestrationOperateScope,
    ) {
      yield* annotateEnvironmentRequest(endpoint);
      yield* requireEnvironmentScope(scope);
    });
    const credentialOwner = Effect.fnUntraced(function* (name: string) {
      yield* guard(name);
      yield* requireEnvironmentScope(AuthAccessWriteScope);
      return (yield* EnvironmentAuthenticatedPrincipal).sessionId;
    });
    return handlers
      .handle(
        "startOpenRouterSignIn",
        Effect.fn("environment.voice.startOpenRouterSignIn")(function* (args) {
          return yield* openRouter.start(
            yield* credentialOwner(args.endpoint.name),
            args.payload.loopback,
          );
        }),
      )
      .handle(
        "openRouterSignInStatus",
        Effect.fn("environment.voice.openRouterSignInStatus")(function* (args) {
          const owner = yield* credentialOwner(args.endpoint.name);
          return { status: yield* openRouter.status(owner, args.payload.state) };
        }),
      )
      .handle(
        "cancelOpenRouterSignIn",
        Effect.fn("environment.voice.cancelOpenRouterSignIn")(function* (args) {
          yield* openRouter.cancel(yield* credentialOwner(args.endpoint.name), args.payload.state);
        }),
      )
      .handleRaw(
        "finishOpenRouterSignIn",
        Effect.fn("environment.voice.finishOpenRouterSignIn")(function* (args) {
          const owner = yield* credentialOwner(args.endpoint.name);
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (
            request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !==
              "application/json" ||
            Number(request.headers["content-length"]) > Number(MAX_CLOUD_KEY_BODY_BYTES)
          )
            return yield* failEnvironmentInvalidRequest("invalid_command");
          // Never return a schema diagnostic containing the submitted code.
          const payload = yield* request.json.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_CLOUD_KEY_BODY_BYTES),
            Effect.map(decodeSignIn),
            Effect.catch(() => Effect.succeed(Option.none())),
          );
          if (Option.isNone(payload))
            return yield* failEnvironmentInvalidRequest("invalid_command");
          yield* openRouter.finish(owner, payload.value.state, payload.value.code);
        }),
      )
      .handle(
        "postProcess",
        Effect.fn("environment.voice.postProcess")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* postProcessing
            .process(args.payload)
            .pipe(Effect.catch((error) => failEnvironmentInternal("internal_error", error)));
        }),
      )
      .handle(
        "cloudKeys",
        Effect.fn("environment.voice.cloudKeys")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* cloud.configured.pipe(
            Effect.catch(() => failEnvironmentInternal("internal_error")),
          );
        }),
      )
      .handleRaw(
        "setCloudKey",
        Effect.fn("environment.voice.setCloudKey")(function* (args) {
          yield* guard(args.endpoint.name);
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const contentType = request.headers["content-type"]
            ?.split(";", 1)[0]
            ?.trim()
            .toLowerCase();
          if (
            (contentType !== undefined && contentType !== "application/json") ||
            Number(request.headers["content-length"]) > Number(MAX_CLOUD_KEY_BODY_BYTES)
          )
            return yield* failEnvironmentInvalidRequest("invalid_command");
          // Schema diagnostics and malformed JSON can contain the credential submitted here.
          const payload = yield* request.json.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_CLOUD_KEY_BODY_BYTES),
            Effect.map(decodeCloudKey),
            Effect.catch(() => Effect.succeed(Option.none())),
          );
          if (Option.isNone(payload))
            return yield* failEnvironmentInvalidRequest("invalid_command");
          yield* (
            args.params.provider === "openrouter"
              ? openRouter.setKey(payload.value.key)
              : cloud.setKey(args.params.provider, payload.value.key)
          ).pipe(Effect.catch(() => failEnvironmentInternal("internal_error")));
        }),
      )
      .handle(
        "cloudModels",
        Effect.fn("environment.voice.cloudModels")(function* (args) {
          yield* guard(args.endpoint.name);
          return { models: yield* cloud.models };
        }),
      )
      .handle(
        "transcribeCloud",
        Effect.fn("environment.voice.transcribeCloud")(function* (args) {
          yield* guard(args.endpoint.name);
          const decoded = parseAudio(args.payload);
          if (Option.isNone(decoded)) return yield* failEnvironmentInvalidRequest("invalid_audio");
          const text = yield* cloud
            .transcribe(
              args.params.provider,
              decoded.value.pcm,
              decoded.value.options,
              args.query.model,
              args.query.expectedModel,
            )
            .pipe(
              Effect.catchTags({
                SpeechInvalidAudioError: () => failEnvironmentInvalidRequest("invalid_audio"),
                ServerSettingsError: () => failEnvironmentInternal("internal_error"),
              }),
            );
          return { text };
        }),
      )
      .handle(
        "status",
        Effect.fn("environment.voice.status")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* speech.status.pipe(mapSpeechError);
        }),
      )
      .handle(
        "prepareModel",
        Effect.fn("environment.voice.prepareModel")(function* (args) {
          yield* guard(args.endpoint.name);
          yield* speech.prepareModel.pipe(mapSpeechError);
        }),
      )
      .handle(
        "models",
        Effect.fn("environment.voice.models")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* speech
            .models(args.query.benchmarks === "1")
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "downloadModel",
        Effect.fn("environment.voice.downloadModel")(function* (args) {
          yield* guard(args.endpoint.name, AuthOrchestrationOperateScope);
          return yield* speech
            .downloadModel(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "selectModel",
        Effect.fn("environment.voice.selectModel")(function* (args) {
          yield* guard(args.endpoint.name, AuthOrchestrationOperateScope);
          return yield* speech
            .selectModel(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "cancelModelDownload",
        Effect.fn("environment.voice.cancelModelDownload")(function* (args) {
          yield* guard(args.endpoint.name, AuthOrchestrationOperateScope);
          return yield* speech
            .cancelDownload(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "removeModel",
        Effect.fn("environment.voice.removeModel")(function* (args) {
          yield* guard(args.endpoint.name, AuthOrchestrationOperateScope);
          return yield* speech
            .removeModel(args.payload.modelId)
            .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
        }),
      )
      .handle(
        "linkModels",
        Effect.fn("environment.voice.linkModels")(function* (args) {
          yield* guard(args.endpoint.name, AuthOrchestrationOperateScope);
          // The request names a path on this machine and the result reveals what is there.
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          return yield* speech.linkModels(args.payload.path).pipe(mapSpeechError);
        }),
      )
      .handle(
        "updateAcceleration",
        Effect.fn("environment.voice.updateAcceleration")(function* (args) {
          yield* guard(args.endpoint.name, AuthOrchestrationOperateScope);
          return yield* speech.updateAcceleration(args.payload.acceleration).pipe(mapSpeechError);
        }),
      )
      .handle(
        "updateModelUnloadTimeout",
        Effect.fn("environment.voice.updateModelUnloadTimeout")(function* (args) {
          yield* guard(args.endpoint.name, AuthOrchestrationOperateScope);
          return yield* speech.updateModelUnloadTimeout(args.payload.timeout).pipe(mapSpeechError);
        }),
      )
      .handle(
        "transcribe",
        Effect.fn("environment.voice.transcribe")(function* (args) {
          yield* guard(args.endpoint.name);
          const decoded = parseAudio(args.payload);
          if (Option.isNone(decoded)) return yield* failEnvironmentInvalidRequest("invalid_audio");
          const text = yield* speech
            .transcribe(decoded.value.pcm, decoded.value.options, args.query.modelId)
            .pipe(mapSpeechError);
          return { text };
        }),
      );
  }),
).pipe(Layer.provide(bodyLimit), Layer.provide(SpeechPostProcessing.layer));
