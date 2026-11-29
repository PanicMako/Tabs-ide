import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CLOUD_SPEECH_CREDENTIAL_STORED,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  SecretProviderId,
  SecretProviderKind,
} from "@tabs/contracts";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http";
import { vi } from "vitest";

const keychain = vi.hoisted(() => new Map<string, string>());
vi.mock("../provider/ProviderSecretStore.ts", () => ({
  getProviderSecret: async (name: string) => keychain.get(name) ?? null,
}));

import * as SecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import * as CloudSpeech from "./CloudSpeech.ts";

const pcm = new Uint8Array(new Float32Array(1_600).buffer);
const options = DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS;
const reference = {
  provider: SecretProviderId.make("work"),
  reference: "op://vault/voice/key",
};

const makeCloud = (status: number, body: unknown) => {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const client = HttpClient.make((request, _url, _signal, fiber) =>
    Effect.sync(() => {
      assert.equal(fiber.context.mapUnsafe.get(FetchHttpClient.RequestInit.key)?.redirect, "error");
      requests.push(request);
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
  const settings = Settings.layer.pipe(
    Layer.provideMerge(SecretStore.layer),
    Layer.provideMerge(SqlitePersistence.layerConfig),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "tabs-voice-credentials-" }),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  return {
    requests,
    layer: CloudSpeech.layer.pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provideMerge(settings),
    ),
  };
};

it.effect("refuses to upload audio without a stored key", () => {
  keychain.clear();
  const { requests, layer } = makeCloud(200, { text: "unused" });
  return Effect.gen(function* () {
    const cloud = yield* CloudSpeech.CloudSpeech;
    const error = yield* cloud.transcribe("openai", pcm, options).pipe(Effect.flip);
    assert.match(error.message, /key/i);
    assert.equal((error as { reason?: string }).reason, "missing-key");
    assert.equal(requests.length, 0);
    assert.deepEqual(yield* cloud.configured, { openai: false, xai: false, openrouter: false });
  }).pipe(Effect.provide(layer));
});

it.effect("keeps audio off a cloud provider when the granted model differs", () => {
  keychain.clear();
  keychain.set("voice.openai-api-key", "fixture-openai");
  const { requests, layer } = makeCloud(200, { text: "unused" });
  return Effect.gen(function* () {
    const cloud = yield* CloudSpeech.CloudSpeech;
    const error = yield* cloud
      .transcribe("openai", pcm, options, undefined, "different-model")
      .pipe(Effect.flip);
    assert.propertyVal(error, "reason", "model-unavailable");
    assert.equal(requests.length, 0);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "stores literal keys only in the environment secret store and masks legacy keys across reloads",
  () => {
    keychain.clear();
    keychain.set("voice.openai-api-key", "fixture-old-openai");
    const { requests, layer } = makeCloud(200, { text: "  hello world  " });
    return Effect.gen(function* () {
      const cloud = yield* CloudSpeech.CloudSpeech;
      const settings = yield* Settings.ServerSettingsService;
      const secrets = yield* SecretStore.ServerSecretStore;
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const name = Settings.cloudSpeechSecretName("openai");
      const outgoingKey = () => requests.at(-1)?.headers.authorization;

      assert.deepEqual(yield* cloud.configured, { openai: true, xai: false, openrouter: false });
      assert.equal(yield* cloud.transcribe("openai", pcm, options), "hello world");
      assert.equal(outgoingKey(), "Bearer fixture-old-openai");

      yield* cloud.setKey("openai", Redacted.make("fixture-new-openai"));
      const saved = yield* settings.getSettings;
      assert.deepEqual(saved.cloudSpeechCredentials, { openai: CLOUD_SPEECH_CREDENTIAL_STORED });
      assert.notInclude(
        JSON.stringify(Settings.redactServerSettingsForClient(saved)),
        "fixture-new-openai",
      );
      assert.notInclude(yield* fs.readFileString(config.settingsPath), "fixture-new-openai");
      const entry = yield* secrets.get(name);
      assert.equal(new TextDecoder().decode(Option.getOrThrow(entry)), "fixture-new-openai");
      assert.equal(yield* cloud.transcribe("openai", pcm, options), "hello world");
      assert.equal(outgoingKey(), "Bearer fixture-new-openai");

      yield* cloud.setKey("openai", null);
      assert.deepEqual(yield* cloud.configured, { openai: false, xai: false, openrouter: false });
      assert.equal(keychain.get("voice.openai-api-key"), "fixture-old-openai");
      assert.equal(Option.getOrThrow(yield* secrets.get(name)).byteLength, 0);
      assert.deepEqual(
        JSON.parse(yield* fs.readFileString(config.settingsPath)).cloudSpeechCredentials,
        {
          openai: "",
        },
      );
      const reload = yield* Layer.build(Layer.fresh(Settings.layer));
      const reloaded = yield* Settings.ServerSettingsService.use(
        (service) => service.getSettings,
      ).pipe(Effect.provideContext(reload));
      assert.deepEqual(reloaded.cloudSpeechCredentials, { openai: "" });

      yield* fs.writeFileString(config.settingsPath, "{}");
      const emptySettings = yield* Layer.build(Layer.fresh(Settings.layer));
      const client = HttpClient.make(() => Effect.die("No request expected"));
      const reloadedCloud = CloudSpeech.layer.pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(
          Layer.succeed(
            Settings.ServerSettingsService,
            yield* Settings.ServerSettingsService.pipe(Effect.provideContext(emptySettings)),
          ),
        ),
      );
      assert.deepEqual(
        yield* CloudSpeech.CloudSpeech.use((service) => service.configured).pipe(
          Effect.provide(reloadedCloud),
        ),
        { openai: false, xai: false, openrouter: false },
      );
      assert.equal(requests.length, 2);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("reports a rejected legacy key without echoing the provider body", () => {
  keychain.clear();
  keychain.set("voice.xai-api-key", "fixture-old-xai");
  const { layer } = makeCloud(401, { error: "fixture-old-xai" });
  return Effect.gen(function* () {
    const cloud = yield* CloudSpeech.CloudSpeech;
    const error = yield* cloud.transcribe("xai", pcm, options).pipe(Effect.flip);
    assert.equal((error as { reason?: string }).reason, "rejected-key");
    assert.notInclude(JSON.stringify(error), "fixture-old-xai");
  }).pipe(Effect.provide(layer));
});

it.effect(
  "checks presence without opening the vault and reads both legacy and environment references afresh",
  () => {
    keychain.clear();
    keychain.set("voice.openai-api-key", encodeStoredReference(reference));
    const { requests, layer } = makeCloud(200, { text: "hello" });
    const reads: Array<string> = [];
    const invalidations: Array<string> = [];
    let unlocked = true;
    const resolver = Layer.succeed(
      SecretResolver,
      SecretResolver.of({
        read: (references) =>
          Effect.sync(() =>
            references.map((ref) => {
              reads.push(ref.reference);
              return unlocked ? "fixture-from-vault" : undefined;
            }),
          ),
        invalidate: (references) =>
          Effect.sync(() =>
            invalidations.push(...(references ?? []).map((ref) => ref.reference)),
          ).pipe(Effect.asVoid),
        label: (provider) => Effect.succeed(provider),
      }),
    );
    return Effect.gen(function* () {
      const cloud = yield* CloudSpeech.CloudSpeech;
      const settings = yield* Settings.ServerSettingsService;
      yield* settings.updateSettings({
        secretProviders: {
          [reference.provider]: {
            kind: SecretProviderKind.make("one_password"),
            label: "Work",
            config: { account: "work.1password.com" },
          },
        },
      });
      assert.deepEqual(yield* cloud.configured, { openai: true, xai: false, openrouter: false });
      assert.lengthOf(reads, 0);
      assert.equal(yield* cloud.transcribe("openai", pcm, options), "hello");

      yield* cloud.setKey("openai", reference);
      assert.deepEqual((yield* settings.getSettings).cloudSpeechCredentials, { openai: reference });
      assert.deepEqual(yield* cloud.configured, { openai: true, xai: false, openrouter: false });
      assert.lengthOf(reads, 1);
      assert.equal(yield* cloud.transcribe("openai", pcm, options), "hello");
      assert.equal(requests.at(-1)?.headers.authorization, "Bearer fixture-from-vault");

      unlocked = false;
      const error = yield* cloud.transcribe("openai", pcm, options).pipe(Effect.flip);
      assert.equal((error as { reason?: string }).reason, "unreadable-key");
      assert.deepEqual(invalidations, reads);
      assert.lengthOf(requests, 2);
    }).pipe(Effect.provide(Layer.provide(layer, resolver)));
  },
);

it.effect("stops an upload when a credential is removed during its vault lookup", () => {
  keychain.clear();
  keychain.set("voice.openai-api-key", encodeStoredReference(reference));
  const { requests, layer } = makeCloud(200, { text: "unused" });
  return Effect.gen(function* () {
    const lookupStarted = yield* Deferred.make<void>();
    const finishLookup = yield* Deferred.make<void>();
    const resolver = Layer.succeed(
      SecretResolver,
      SecretResolver.of({
        read: () =>
          Deferred.succeed(lookupStarted, undefined).pipe(
            Effect.andThen(Deferred.await(finishLookup)),
            Effect.as(["fixture-from-vault"]),
          ),
        invalidate: () => Effect.void,
        label: (provider) => Effect.succeed(provider),
      }),
    );
    yield* Effect.gen(function* () {
      const cloud = yield* CloudSpeech.CloudSpeech;
      const recording = yield* cloud
        .transcribe("openai", pcm, options)
        .pipe(Effect.flip, Effect.forkChild);
      yield* Deferred.await(lookupStarted);
      yield* cloud.setKey("openai", null);
      yield* Deferred.succeed(finishLookup, undefined);
      const error = yield* Fiber.join(recording);
      assert.equal((error as { reason?: string }).reason, "missing-key");
      assert.lengthOf(requests, 0);
    }).pipe(Effect.provide(Layer.provide(layer, resolver)));
  });
});
