import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerProvider,
} from "@tabs/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { managedRuntimeCapabilities, withManagedAdvisory } from "./managedProviderMaintenance.ts";

const codex = ProviderDriverKind.make("codex");
const antigravity = ProviderDriverKind.make("antigravity");
const installed: ProviderInstallState = {
  driver: codex,
  source: "managed",
  operationId: null,
  phase: "idle",
  installedVersion: "1.2.3",
  version: "1.10.0",
  executablePath: "/private/tools/1.2.3/bin/codex",
  downloadedBytes: 0,
  totalBytes: 200,
  canRemove: true,
  message: null,
};
const started: ProviderInstallState = {
  ...installed,
  operationId: "next",
  phase: "downloading",
  message: "Downloading.",
};
const completed: ProviderInstallState = {
  ...started,
  phase: "succeeded",
  installedVersion: installed.version,
  executablePath: "/private/tools/1.10.0/bin/codex",
  downloadedBytes: 200,
  message: null,
};
const snapshot: ServerProvider = {
  driver: codex,
  instanceId: ProviderInstanceId.make("work"),
  enabled: true,
  installed: true,
  version: installed.installedVersion,
  auth: { status: "authenticated" },
  status: "ready",
  models: [],
  slashCommands: [],
  skills: [],
  checkedAt: "2026-12-21T00:00:00.000Z",
};

function fixture(
  changes: ReadonlyArray<ProviderInstallState> = [],
  initial = installed,
  first = started,
) {
  let current = initial;
  const requests: string[] = [];
  const messages: string[] = [];
  const record = (state: ProviderInstallState) =>
    Effect.sync(() => {
      current = state;
      return state;
    });
  const installation = {
    managedDirectory: "/private/tools",
    state: Effect.sync(() => current),
    changes: Stream.fromIterable(changes).pipe(Stream.tap(record)),
    startUpdate: (version: string) =>
      Effect.sync(() => requests.push(version)).pipe(Effect.andThen(record(first))),
  };
  const progress = (message: string) =>
    Effect.sync(() => {
      messages.push(message);
    });
  return { installation, requests, messages, progress, record };
}

it("retains one private installation identity after activation without exposing a command", () => {
  const { installation } = fixture();
  const before = managedRuntimeCapabilities(installation, installed);
  const after = managedRuntimeCapabilities(installation, completed);
  assert.equal(before.commandPath, installation.managedDirectory);
  assert.isTrue(before.managedRuntime);
  assert.equal(before.managedUpdate?.installedVersion, "1.2.3");
  assert.isNull(before.update);
  assert.isNull(before.packageName);
  assert.equal(before.latestVersion, "1.10.0");
  const offered = withManagedAdvisory(snapshot, before).versionAdvisory!;
  assert.deepInclude(offered, {
    currentVersion: "1.2.3",
    latestVersion: "1.10.0",
    updateCommand: null,
    checkedAt: snapshot.checkedAt,
    status: "behind_latest",
    canUpdate: true,
  });
  assert.isString(offered.installationId);
  assert.notInclude(JSON.stringify(offered), installation.managedDirectory);
  const current = withManagedAdvisory({ ...snapshot, version: "1.10.0" }, after).versionAdvisory!;
  assert.equal(current.installationId, offered.installationId);
  assert.equal(current.status, "current");
  assert.isFalse(current.canUpdate);
  assert.isUndefined(after.managedUpdate);
});

it("never offers a downgrade, a duplicate update, or an update without a release", () => {
  for (const state of [
    { ...installed, version: "1.2.2" },
    { ...installed, version: "1.2.3" },
    { ...installed, version: null },
    started,
  ]) {
    const capabilities = managedRuntimeCapabilities(fixture().installation, state);
    assert.isTrue(capabilities.managedRuntime);
    assert.equal(capabilities.commandPath, "/private/tools");
    assert.isUndefined(capabilities.managedUpdate);
  }
});

it("keeps external, inactive, unknown, and malformed installations manual", () => {
  for (const state of [
    { ...installed, source: "local" as const },
    { ...installed, source: null },
    { ...installed, installedVersion: null },
    { ...installed, installedVersion: "1.2" },
    { ...installed, version: "v1..10.0" },
    { ...installed, version: "agy_acp_server_1.10.0" },
    { ...installed, version: "2.0.0-beta.1" },
    { ...installed, version: "99999999999999999999.1.0" },
    { ...installed, driver: ProviderDriverKind.make("other") },
    { ...installed, driver: antigravity, installedVersion: "agy_acp_server_20260818_01_RC01" },
  ]) {
    const capabilities = managedRuntimeCapabilities(fixture().installation, state);
    assert.deepEqual(capabilities, { provider: state.driver, packageName: null, update: null });
    assert.strictEqual(withManagedAdvisory(snapshot, capabilities), snapshot);
  }
});

it("does not attach a managed offer to a different or unavailable snapshot", () => {
  const caps = managedRuntimeCapabilities(fixture().installation, installed);
  for (const provider of [
    { ...snapshot, version: null },
    { ...snapshot, version: "1.0.0" },
    { ...snapshot, driver: antigravity },
    { ...snapshot, enabled: false },
    { ...snapshot, installed: false },
  ])
    assert.strictEqual(withManagedAdvisory(provider, caps), provider);
});

it.effect(
  "reports each phase once and verifies the active version even if a new offer arrives",
  () =>
    Effect.gen(function* () {
      const f = fixture([
        started,
        { ...started, downloadedBytes: 100, message: "100 bytes." },
        { ...started, phase: "extracting", message: "Extracting." },
        { ...started, phase: "verifying", message: "Checking." },
        { ...completed, version: "1.11.0" },
      ]);
      const update = managedRuntimeCapabilities(f.installation, installed).managedUpdate!;
      yield* update.run("1.10.0", f.progress);
      assert.deepEqual(f.requests, ["1.10.0"]);
      assert.deepEqual(f.messages, ["Downloading.", "Extracting.", "Checking."]);
    }),
);

it.effect(
  "normalizes only Antigravity's stable tags and installs the precise published asset",
  () =>
    Effect.gen(function* () {
      const legacy = {
        ...installed,
        driver: antigravity,
        installedVersion: "agy_acp_server_1.2.3",
        version: "agy_acp_server_1.10.0",
      };
      const done = {
        ...completed,
        driver: antigravity,
        version: legacy.version,
        installedVersion: legacy.version,
      };
      const f = fixture([], legacy, done);
      const caps = managedRuntimeCapabilities(f.installation, legacy);
      const advised = withManagedAdvisory(
        { ...snapshot, driver: antigravity, version: legacy.installedVersion },
        caps,
      );
      assert.equal(advised.versionAdvisory?.currentVersion, "1.2.3");
      assert.equal(advised.versionAdvisory?.latestVersion, "1.10.0");
      yield* caps.managedUpdate!.run("1.10.0", f.progress);
      assert.deepEqual(f.requests, ["agy_acp_server_1.10.0"]);
      assert.deepEqual(f.messages, []);
      assert.isUndefined(
        managedRuntimeCapabilities(f.installation, {
          ...legacy,
          installedVersion: "1.11.0",
        }).managedUpdate,
      );
    }),
);

it.effect("rejects a changed target or owner before calling the installer", () =>
  Effect.gen(function* () {
    const f = fixture();
    const update = managedRuntimeCapabilities(f.installation, installed).managedUpdate!;
    yield* Effect.flip(update.run("1.20.0", f.progress));
    for (const state of [
      { ...installed, installedVersion: "1.9.0" },
      { ...installed, version: "1.11.0" },
      { ...installed, operationId: "superseded" },
      { ...installed, source: "local" as const },
      { ...installed, executablePath: "/private/other/codex" },
      started,
    ]) {
      yield* f.record(state);
      yield* Effect.flip(update.run("1.10.0", f.progress));
    }
    assert.deepEqual(f.requests, []);
  }),
);

it.effect("fails closed on incomplete, cancelled, replaced, or mismatched operations", () =>
  Effect.gen(function* () {
    for (const changes of [
      [],
      [{ ...completed, operationId: "different" }],
      [{ ...completed, source: "local" as const }],
      [{ ...completed, driver: antigravity }],
      [{ ...completed, installedVersion: "1.10.1" }],
      [{ ...started, phase: "failed" as const }],
      [{ ...started, phase: "cancelled" as const }],
      [{ ...started, phase: "idle" as const }],
      [
        { ...started, operationId: "other", phase: "verifying" as const, message: "Unrelated." },
        completed,
      ],
      [{ ...started, version: "1.11.0" }, completed],
      [{ ...started, installedVersion: "1.2.4" }, completed],
    ]) {
      const f = fixture(changes);
      const update = managedRuntimeCapabilities(f.installation, installed).managedUpdate!;
      yield* Effect.flip(update.run("1.10.0", f.progress));
      assert.deepEqual(f.messages, ["Downloading."]);
    }
    const f = fixture([completed], installed, { ...started, operationId: null });
    yield* Effect.flip(
      managedRuntimeCapabilities(f.installation, installed).managedUpdate!.run(
        "1.10.0",
        f.progress,
      ),
    );
    assert.deepEqual(f.messages, []);
  }),
);

it.effect("requires the same release and operation to remain active after success", () =>
  Effect.gen(function* () {
    const f = fixture();
    for (const replaced of [
      { ...completed, operationId: "other" },
      { ...completed, installedVersion: "1.2.3" },
      { ...completed, source: "local" as const },
    ]) {
      yield* f.record(installed);
      const update = managedRuntimeCapabilities(
        {
          ...f.installation,
          changes: Stream.succeed(completed).pipe(Stream.tap(() => f.record(replaced))),
        },
        installed,
      ).managedUpdate!;
      yield* Effect.flip(update.run("1.10.0", f.progress));
    }
    assert.equal(f.requests.length, 3);
  }),
);

it.effect("releases its subscription without treating caller interruption as success", () =>
  Effect.gen(function* () {
    const f = fixture();
    const attached = yield* Deferred.make<void>();
    let closed = false;
    const changes = Stream.fromEffect(
      Deferred.succeed(attached, undefined).pipe(Effect.andThen(Effect.never)),
    ).pipe(
      Stream.ensuring(
        Effect.sync(() => {
          closed = true;
        }),
      ),
    );
    const update = managedRuntimeCapabilities(
      { ...f.installation, changes },
      installed,
    ).managedUpdate!;
    const task = yield* update.run("1.10.0", f.progress).pipe(Effect.forkScoped);
    yield* Deferred.await(attached);
    yield* Fiber.interrupt(task);
    assert.isTrue(Exit.isFailure(yield* Fiber.await(task)));
    assert.isTrue(closed);
  }),
);
