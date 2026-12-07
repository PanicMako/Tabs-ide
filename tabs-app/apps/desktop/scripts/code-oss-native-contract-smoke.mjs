import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Explicit post-build integration gate. Ordinary unit tests use temporary fixtures.
const desktop = fileURLToPath(new URL("..", import.meta.url));
const runtime = resolve(desktop, "../../../tabs-code-oss");
const temporary = await mkdtemp(join(tmpdir(), "tabs-codeoss-native-contract-"));
try {
  const bootstrapUrl = pathToFileURL(join(runtime, "out", "bootstrap-fork.js"));
  const extensionHostProbe = spawnSync(
    createRequire(import.meta.url)("electron"),
    [
      "--input-type=module",
      "--eval",
      `
        import assert from "node:assert/strict";
        import { EventEmitter, once } from "node:events";
        import { MessageChannel } from "node:worker_threads";

        const bootstrap = new URL(process.argv[1]);
        const parentPort = new EventEmitter();
        Object.defineProperty(process, "parentPort", { value: parentPort });
        await import(bootstrap.href);
        assert.equal(parentPort.listenerCount("message"), 1, "Extension host did not start");

        const { port1, port2 } = new MessageChannel();
        const ready = once(port1, "message");
        parentPort.emit("message", { ports: [port2] });
        const [message] = await ready;
        const { VSBuffer } = await import(new URL("vs/base/common/buffer.js", bootstrap));
        const { isMessageOfType, MessageType } = await import(
          new URL("vs/workbench/services/extensions/common/extensionHostProtocol.js", bootstrap)
        );
        assert.ok(isMessageOfType(VSBuffer.wrap(message), MessageType.Ready));
        port1.close();
        port2.close();
      `,
      bootstrapUrl.href,
    ],
    {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        VSCODE_DEV: "",
        VSCODE_ESM_ENTRYPOINT: "vs/workbench/api/node/extensionHostProcess",
        VSCODE_HANDLES_UNCAUGHT_ERRORS: "1",
        VSCODE_WILL_SEND_MESSAGE_PORT: "1",
      },
      stdio: "inherit",
      timeout: 15_000,
    },
  );
  if (extensionHostProbe.error) throw extensionHostProbe.error;
  assert.equal(extensionHostProbe.status, 0, "Code-OSS extension host did not reach Ready");
  console.log(
    "PASS: Electron bootstraps the real Code-OSS extension host with runtime dependencies",
  );

  const entry = join(temporary, "adapters.ts");
  const bundle = join(temporary, "adapters.mjs");
  await writeFile(
    entry,
    [
      `export * from ${JSON.stringify(join(desktop, "src/nativeCodeHostActivity.ts"))};`,
      `export * from ${JSON.stringify(join(desktop, "src/nativeCodeHostStorage.ts"))};`,
      `export * from ${JSON.stringify(join(desktop, "src/nativeCodeHostZip.ts"))};`,
    ].join("\n"),
  );
  const build = spawnSync(
    "bun",
    ["build", entry, "--target=node", "--format=esm", `--outfile=${bundle}`],
    { stdio: "inherit" },
  );
  if (build.error) throw build.error;
  assert.equal(build.status, 0, "Could not bundle the native contract adapters");
  const upstream = (path) => import(pathToFileURL(join(runtime, "out", path)).href);
  const [
    adapters,
    { AgentsWindowInvitationState },
    { URI },
    { CancellationTokenSource },
    { zip, validateZip },
  ] = await Promise.all([
    import(pathToFileURL(bundle).href),
    upstream("vs/platform/chat/common/agentsWindowInvitation.js"),
    upstream("vs/base/common/uri.js"),
    upstream("vs/base/common/cancellation.js"),
    upstream("vs/base/node/zip.js"),
  ]);
  const storagePath = join(temporary, "storage.json");
  const storage = new Map();
  const service = adapters.createNativeCodeHostStorageService(storage, () =>
    adapters.saveNativeCodeHostStorage(storagePath, storage),
  );
  const coordinator = new AgentsWindowInvitationState(Date.now, service);
  const events = [];
  const subscription = coordinator.onDidChange((state) => events.push(state));
  try {
    const activity = adapters.createNativeCodeHostActivity(coordinator, URI.revive, (id) =>
      id === 3 ? "agents" : id === 1 || id === 2 ? "editor" : undefined,
    );
    activity.initialize(7);
    const first = URI.parse("agent-host:/first").toJSON();
    const second = URI.parse("agent-host:/second").toJSON();
    activity.update(1, { kind: "request", resource: first, isNewSession: true });
    activity.update(1, { kind: "request", resource: first, isNewSession: true });
    assert.equal(
      activity.initialize(0).editorSessionCount,
      8,
      "Duplicate requests must not double count",
    );
    activity.update(1, {
      kind: "sessions",
      sessions: [{ resource: first, inProgress: true, needsInput: false }],
    });
    activity.update(2, {
      kind: "sessions",
      sessions: [{ resource: first, inProgress: false, needsInput: true }],
    });
    assert.equal(
      activity.initialize(0).sessions[0].inProgress,
      true,
      "Another editor must not overwrite activity",
    );
    assert.equal(activity.claim(2, first, true), undefined);
    const invitation = activity.claim(1, first, true);
    assert.ok(invitation);
    activity.markShown(1, invitation.id);
    assert.equal(activity.initialize(0).invitation.shown, true);
    activity.release(1, invitation.id);
    activity.update(1, { kind: "commit", original: first, committed: second });
    assert.equal(activity.initialize(0).sessions[0].resource.path, "/second");
    activity.update(1, { kind: "copilotHarnessIntroductionShown" });
    activity.update(3, { kind: "request", resource: second, isNewSession: true });
    assert.equal(
      activity.initialize(0).sessions.length,
      0,
      "Agents requests revoke editor ownership",
    );
    activity.update(1, { kind: "request", resource: first, isNewSession: true });
    activity.update(1, { kind: "delete", resources: [first] });
    assert.equal(activity.initialize(0).sessions.length, 0);
    activity.update(2, { kind: "request", resource: second, isNewSession: true });
    coordinator.resetWindow(2, false);
    assert.equal(activity.initialize(0).sessions.length, 0);
    assert.ok(events.length >= 10, "Coordinator must emit its changes");
    const restored = new AgentsWindowInvitationState(
      Date.now,
      adapters.createNativeCodeHostStorageService(
        adapters.loadNativeCodeHostStorage(storagePath),
        () => {},
      ),
    );
    try {
      const state = restored.initialize(0);
      assert.equal(state.editorSessionCount, 10);
      assert.equal(state.lastCopilotHarnessIntroductionSessionCount, 8);
    } finally {
      restored.dispose();
    }
  } finally {
    subscription.dispose();
    coordinator.dispose();
  }
  console.log(
    "PASS: real upstream agent coordinator, persistence, events, invitations and ownership",
  );

  const source = join(temporary, "large.bin");
  const destination = join(temporary, "cancelled.zip");
  await writeFile(source, Buffer.alloc(4 * 1024 * 1024, 7));
  let progress = 0;
  const operations = new adapters.NativeCodeZipOperations(
    zip,
    () => new CancellationTokenSource(),
    (event) => {
      assert.equal(event.total, 4 * 1024 * 1024);
      progress++;
      operations.cancel(1, event.operationId);
    },
  );
  try {
    await assert.rejects(
      operations.create(
        1,
        { fsPath: destination },
        [{ path: "large.bin", source: { fsPath: source }, size: 4 * 1024 * 1024, compress: false }],
        { operationId: "cancel" },
      ),
      { name: "Canceled" },
    );
    assert.ok(progress > 0);
    await assert.rejects(access(destination));
  } finally {
    operations.dispose();
  }
  const success = new adapters.NativeCodeZipOperations(
    zip,
    () => new CancellationTokenSource(),
    () => {},
  );
  try {
    const path = join(temporary, "success.zip");
    const zipResult = await success.create(
      1,
      { fsPath: path },
      [{ path: "summary.txt", contents: "ok" }],
      {
        operationId: "success",
        maxEntries: 1,
        maxSize: 1024,
      },
    );
    assert.deepEqual(zipResult, { skippedFiles: [] }, "Clean ZIP must report empty skippedFiles");
    await validateZip(path, { maxEntries: 1, maxUncompressedSize: 1024 });
    const partial = join(temporary, "with-skipped-file.zip");
    const partialResult = await success.create(1, { fsPath: partial }, [
      { path: "summary.txt", contents: "ok" },
      {
        path: "missing.txt",
        source: { fsPath: join(temporary, "missing.txt") },
        skipSourceErrors: true,
      },
    ]);
    assert.equal(partialResult.skippedFiles.length, 1);
    assert.equal(partialResult.skippedFiles[0].path, "missing.txt");
    assert.match(partialResult.skippedFiles[0].error, /ENOENT/);
    await validateZip(partial, { maxEntries: 1, maxUncompressedSize: 1024 });
  } finally {
    success.dispose();
  }
  console.log(
    "PASS: real upstream ZIP streaming, cancellation, progress, skipped files and partial-output cleanup",
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
