// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@tabs/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import {
  enrichProviderSnapshotWithVersionAdvisory,
  resolveLatestProviderVersion,
} from "../providerMaintenance.modern.ts";
import { codexStandaloneHome, makeCodexMaintenanceResolver } from "./CodexMaintenance.ts";

const snapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "0.174.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-31T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};
const channel = "https://releases.openai.com/codex/channels/latest";
const standalone = "/Tools/Codex/packages/standalone/bin/codex";

it.each([
  ["/packages/standalone/codex", "/"],
  ["C:\\Packages\\Standalone\\codex.exe", "C:\\"],
  ["D:\\İstanbul\\CODEX\\packages\\standalone\\bin\\codex.exe", "D:\\İstanbul\\CODEX"],
  ["/Users/İpek/My Codex/packages/standalone/bin/codex", "/Users/İpek/My Codex"],
  ["/Tools/packages/standalone-preview/codex", null],
] as const)("preserves the owning home of %s", (file, home) => {
  expect(codexStandaloneHome(file)).toBe(home);
});

const fixture = Effect.fn("CodexMaintenance.fixture")(function* (
  realCommandPath = standalone,
  resolvedCommandPath = "/bin/codex",
) {
  const resolver = yield* makeCodexMaintenanceResolver();
  const capability = yield* resolver
    .resolve({
      binaryPath: "codex",
      resolvedCommandPath,
      realCommandPath,
      env: { CODEX_HOME: "/account", OPENAI_API_KEY: "private" },
      platform: "linux",
    })
    .pipe(
      Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("Unexpected Codex subprocess")),
      ),
      Effect.provide(Path.layer),
    );
  const requests: string[] = [];
  const received = yield* Deferred.make<void>();
  const response = yield* Ref.make<() => Response>(() =>
    Response.json({ tag_name: "rust-v0.175.0" }),
  );
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      requests.push(request.url);
      yield* Deferred.succeed(received, undefined);
      return HttpClientResponse.fromWeb(request, (yield* Ref.get(response))());
    }),
  );
  const advisory = (current = snapshot, enableProviderUpdateChecks = true) =>
    enrichProviderSnapshotWithVersionAdvisory(current, capability, {
      enableProviderUpdateChecks,
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.map((s) => s.versionAdvisory),
    );
  const verify = resolveLatestProviderVersion(capability, { fresh: true }).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
  );
  return { capability, requests, received, response, advisory, verify };
});

it.effect("checks only installed, enabled and versioned instances with checks enabled", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    expect(f.capability.update?.env).toEqual({ CODEX_HOME: "/Tools/Codex" });
    for (const state of [{ installed: false }, { enabled: false }, { version: null }]) {
      expect(yield* f.advisory({ ...snapshot, ...state })).toMatchObject({ canUpdate: false });
    }
    expect(yield* f.advisory(snapshot, false)).toMatchObject({ canUpdate: false });
    expect(f.requests).toEqual([]);
    expect(yield* f.advisory()).toMatchObject({
      status: "behind_latest",
      latestVersion: "0.175.0",
      canUpdate: true,
    });
    expect(yield* f.advisory({ ...snapshot, version: "0.175.0" })).toMatchObject({
      status: "current",
      canUpdate: false,
    });
    expect(f.requests).toEqual([channel]);
    yield* Ref.set(f.response, () => new Response("unavailable", { status: 503 }));
    expect(yield* f.verify).toBeNull();
    expect(yield* f.advisory()).toMatchObject({
      status: "unknown",
      latestVersion: null,
      canUpdate: false,
    });
    expect(f.requests).toEqual([channel, channel]);
  }),
);

it.effect.each([
  { name: "a custom launcher", real: "/bin/codex", launcher: "/bin/codex" },
  { name: "a standalone-looking link to a wrapper", real: "/etc/bin/custom", launcher: standalone },
  { name: "a local shim", real: standalone, launcher: "/project/node_modules/.bin/codex" },
])("never looks up a release for $name", ({ real, launcher }) =>
  Effect.gen(function* () {
    const f = yield* fixture(real, launcher);
    expect(f.capability.update).toBeNull();
    expect(yield* f.advisory()).toMatchObject({ status: "unknown", canUpdate: false });
    expect(f.requests).toEqual([]);
  }),
);

it.effect.each([
  { name: "missing tag", body: "{}" },
  { name: "wrong tag", body: '{"tag_name":"v0.175.0"}' },
  { name: "preview", body: '{"tag_name":"rust-v0.175.0-beta"}' },
  { name: "unsafe number", body: '{"tag_name":"rust-v0.175.999999999999999999999"}' },
  { name: "invalid JSON", body: "connection refused" },
  { name: "oversized metadata", body: '{"tag_name":"rust-v0.175.0"}' + " ".repeat(1024 * 1024) },
])("rejects $name without falling back to npm", ({ body }) =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Ref.set(f.response, () => new Response(body));
    expect(yield* f.advisory()).toMatchObject({
      status: "unknown",
      latestVersion: null,
      canUpdate: false,
    });
    expect(f.requests).toEqual([channel]);
  }),
);

it.effect("bounds the release check even after response headers arrive", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* Ref.set(f.response, () => new Response(new ReadableStream()));
    const pending = yield* Effect.forkChild(f.advisory());
    yield* Deferred.await(f.received);
    yield* TestClock.adjust("4 seconds");
    expect(yield* Fiber.join(pending)).toMatchObject({ status: "unknown", canUpdate: false });
    expect(f.requests).toEqual([channel]);
  }),
);
