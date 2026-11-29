import { it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  type TextGeneratorConfig,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/unstable/http";
import { expect, vi } from "vitest";

import * as SecretResolver from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "./TextGenerators.ts";

const ID = ProviderInstanceId.make("router");

const readJsonBody = (body: RequestInit["body"]) =>
  JSON.parse(
    typeof body === "string"
      ? body
      : body instanceof Uint8Array
        ? new TextDecoder().decode(body)
        : String(body),
  );

const layer = (
  generator: Partial<TextGeneratorConfig>,
  secretResolver: Partial<SecretResolver.SecretResolver["Service"]> = {},
) =>
  Layer.effect(TextGenerators.TextGenerators, TextGenerators.make).pipe(
    Layer.provideMerge(
      ServerSettings.layerTest({
        textGenerators: {
          [ID]: { kind: "openaiCompatible", baseUrl: "https://api.test/v1", ...generator },
        },
      }),
    ),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.mock(SecretResolver.SecretResolver)(secretResolver)),
  );

const request = {
  operation: "generateThreadTitle",
  cwd: "/unused",
  prompt: "Name this thread.",
  outputSchema: Schema.Struct({ title: Schema.String }),
  modelSelection: { instanceId: ID, model: "some/model" },
} as const;

it.effect("blocks saved and one-off standalone generators under a driver allowlist", () =>
  Effect.gen(function* () {
    const config = {
      kind: "openaiCompatible",
      baseUrl: "https://api.test/v1",
      enabled: true,
      apiKey: "secret",
    } satisfies TextGeneratorConfig;
    const generators = yield* TextGenerators.make.pipe(
      Effect.provide(
        Layer.mock(ServerSettings.ServerSettingsService)({
          managedPolicy: {
            organization: "Example Corp",
            lockedSettings: [],
            limits: { providers: { allowedDrivers: [ProviderDriverKind.make("codex")] } },
          },
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            textGenerators: { [ID]: config },
          }),
        }),
      ),
      Effect.provide(Layer.mock(SecretResolver.SecretResolver)({})),
      Effect.provide(FetchHttpClient.layer),
    );
    const run = yield* generators.runner(ID);
    expect(run).toBeDefined();
    expect((yield* run!(request).pipe(Effect.flip)).detail).toContain("Example Corp");
    expect(
      (yield* generators.listModels({ id: ID, config, test: true }).pipe(Effect.flip)).detail,
    ).toContain("Example Corp");
  }),
);

it.effect.each([
  {
    kind: "openaiCompatible",
    path: "/v1/chat/completions",
    auth: ["authorization", "Bearer secret"],
    reply: { choices: [{ finish_reason: "stop", message: { content: '{"title":"Fix login"}' } }] },
  },
  {
    kind: "anthropic",
    path: "/v1/messages",
    auth: ["x-api-key", "secret"],
    reply: { stop_reason: "end_turn", content: [{ type: "text", text: '{"title":"Fix login"}' }] },
  },
] as const)("$kind generates structured text with its API's request shape", (api) =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe(api.path);
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get(api.auth[0])).toBe(api.auth[1]);
      const body = readJsonBody(init?.body);
      expect(body.model).toBe("some/model");
      expect(body.messages).toEqual([{ role: "user", content: "Name this thread." }]);
      return Response.json(api.reply);
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ kind: api.kind, apiKey: "secret" })),
    );
    const run = yield* generators.runner(ID);
    expect(run).toBeDefined();
    const result = yield* run!(request).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(result).toEqual({ title: "Fix login" });
    expect(yield* generators.runner(ProviderInstanceId.make("codex"))).toBeUndefined();

    upstream.mockResolvedValueOnce(
      Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 }),
    );
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toMatch(/rejected the API key: Incorrect API key provided$/);
  }),
);

it.effect("Ollama OpenAI-compatible endpoint works without an API key", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      const parsed = new URL(String(url));
      expect(parsed.origin).toBe("http://localhost:11434");
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBeNull();
      if (parsed.pathname === "/v1/models") {
        return Response.json({ data: [{ id: "qwen3:1.7b" }] });
      }
      expect(parsed.pathname).toBe("/v1/chat/completions");
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: "OK" } }],
      });
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(
        layer({
          kind: "openaiCompatible",
          label: "Ollama",
          baseUrl: "http://localhost:11434/v1",
          apiKey: "",
        }),
      ),
    );
    const tested = yield* generators
      .listModels({ id: ID, test: true })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(tested.models).toEqual([{ id: "qwen3:1.7b", name: "qwen3:1.7b" }]);
    expect(tested.testedModel).toBe("qwen3:1.7b");
  }),
);

it.effect("a turned-off text generator fails instead of calling its API", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>();
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ enabled: false, label: "OpenRouter" })),
    );
    const run = yield* generators.runner(ID);
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toBe("OpenRouter is off. Turn it on in Settings → Providers.");
    expect(upstream).not.toHaveBeenCalled();
  }),
);

it.effect("lists models once per config, following Anthropic pagination, until refreshed", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const parsed = new URL(String(url));
      expect(parsed.pathname).toBe("/v1/models");
      return parsed.searchParams.get("after_id") === "claude-b"
        ? Response.json({ data: [{ id: "claude-a" }], has_more: false })
        : Response.json({
            data: [{ id: "claude-b", display_name: "Claude B" }],
            has_more: true,
            last_id: "claude-b",
          });
    });
    const program = Effect.gen(function* () {
      const generators = yield* TextGenerators.TextGenerators;
      const settings = yield* ServerSettings.ServerSettingsService;
      const list = (refresh?: boolean) =>
        generators
          .listModels({ id: ID, ...(refresh ? { refresh } : {}) })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect((yield* list()).models).toEqual([
        { id: "claude-a", name: "claude-a" },
        { id: "claude-b", name: "Claude B" },
      ]);
      yield* list();
      expect(upstream).toHaveBeenCalledTimes(2);

      yield* list(true);
      expect(upstream).toHaveBeenCalledTimes(4);

      yield* settings.updateSettings({
        textGenerators: {
          [ID]: {
            kind: "anthropic",
            baseUrl: "https://api.test/v1",
            apiKey: "rotated",
            enabled: true,
          },
        },
      });
      yield* list();
      expect(upstream).toHaveBeenCalledTimes(6);
    });
    yield* program.pipe(Effect.provide(layer({ kind: "anthropic", apiKey: "secret" })));
  }),
);

it.effect("checks unsaved settings, keeping the saved key behind a redaction marker", () =>
  Effect.gen(function* () {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const upstream = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      return String(url).endsWith("/chat/completions")
        ? Response.json({
            model: readJsonBody(init?.body).model,
            choices: [{ finish_reason: "stop", message: { content: "OK" } }],
          })
        : Response.json({ data: [{ id: "model-a" }] });
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "saved-key" })),
    );
    const list = (id: string, config: Partial<TextGeneratorConfig>) =>
      generators
        .listModels({
          id: ProviderInstanceId.make(id),
          config: {
            kind: "openaiCompatible",
            baseUrl: "https://new.test/v1",
            apiKey: "",
            enabled: true,
            ...config,
          },
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    expect((yield* list("draft", { apiKey: "typed-key" })).models).toEqual([
      { id: "model-a", name: "model-a" },
    ]);
    yield* list(ID, { apiKey: ServerSettings.SECRET_REDACTED, baseUrl: "https://api.test/v1" });
    // The saved key goes only to the endpoint it was saved for.
    yield* list(ID, { apiKey: ServerSettings.SECRET_REDACTED });
    expect(seen).toEqual([
      { url: "https://new.test/v1/models", auth: "Bearer typed-key" },
      { url: "https://api.test/v1/models", auth: "Bearer saved-key" },
      { url: "https://new.test/v1/models", auth: null },
    ]);

    // Listing alone proves nothing about the key on some APIs; a test asks the model itself.
    const tested = yield* generators
      .listModels({ id: ID, test: true, model: "chosen/model" })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(tested.testedModel).toBe("chosen/model");
    expect(seen.at(-1)).toEqual({
      url: "https://api.test/v1/chat/completions",
      auth: "Bearer saved-key",
    });
  }),
);

it.effect("resolves secret references for API keys and fails clearly when unreadable", () =>
  Effect.gen(function* () {
    const ref = {
      provider: SecretProviderId.make("onepass"),
      reference: "op://Personal/OpenAI/credential",
    };
    const upstream = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer resolved-from-1p");
      return Response.json({ data: [{ id: "gpt-4o-mini" }] });
    });
    const resolvedGenerators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(
        layer(
          { apiKey: ref },
          {
            read: () => Effect.succeed(["resolved-from-1p"]),
            label: () => Effect.succeed("Work 1Password"),
          },
        ),
      ),
    );
    const listed = yield* resolvedGenerators
      .listModels({ id: ID })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(listed.models).toEqual([{ id: "gpt-4o-mini", name: "gpt-4o-mini" }]);

    const unresolvedGenerators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(
        layer(
          { apiKey: ref },
          {
            read: () => Effect.succeed([undefined]),
            label: () => Effect.succeed("Work 1Password"),
          },
        ),
      ),
    );
    const failed = yield* unresolvedGenerators
      .listModels({ id: ID })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
    expect(failed.detail).toContain("Work 1Password");
  }),
);
