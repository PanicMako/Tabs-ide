import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/unstable/http";
import {
  bootstrapRemoteBearerSession,
  resolveRemoteWebSocketConnectionUrl,
} from "../../packages/client-runtime/src/authorization/remote.ts";
import { classifySshEnvironmentDescriptor } from "./src/connection/sshEnvironmentCompatibility.ts";
import { WsTransport } from "./src/wsTransport.ts";
import { createWsNativeApi } from "./src/wsNativeApi.ts";

const httpBaseUrl = "http://127.0.0.1:47873";
const wsBaseUrl = "ws://127.0.0.1:47873";
const descriptor = await (await fetch(new URL("/.well-known/t3/environment", httpBaseUrl))).json();
const { environmentKind } = classifySshEnvironmentDescriptor(descriptor);
assert.equal(environmentKind, "t3");
console.log("Welcome", descriptor.serverVersion, descriptor.orchestrationProtocolVersion, environmentKind);
const input = readFileSync(0, "utf8").trim();
const { credential } = JSON.parse(input);
assert.ok(credential);
const auth = await Effect.runPromise(
  bootstrapRemoteBearerSession({ httpBaseUrl, credential }).pipe(Effect.provide(FetchHttpClient.layer)),
);
const url = await Effect.runPromise(
  resolveRemoteWebSocketConnectionUrl({ httpBaseUrl, wsBaseUrl, bearerToken: auth.access_token }).pipe(
    Effect.provide(FetchHttpClient.layer),
  ),
);
const probeUrl = new URL(url);
probeUrl.protocol = "http:";
probeUrl.searchParams.set("orchestrationProtocol", "2");
if (process.env.T3_PROBE_HTTP_UPGRADE === "1") {
  const probe = await fetch(probeUrl, { headers: {
    Connection: "upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
  } });
  console.log("HTTP upgrade probe status", probe.status);
  if (probe.status !== 101) console.log((await probe.text()).slice(0, 1000));
  process.exit(0);
}
const methods = new Set<string>();
const RealWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class LoggedWebSocket extends RealWebSocket {
  constructor(socket: string) {
    super(socket);
    console.log("Stock socket location", new URL(socket).pathname, [...new URL(socket).searchParams.keys()]);
    this.addEventListener("close", (e) => console.log("Socket close", e.code));
    this.addEventListener("error", () => console.log("Socket error"));
  }
  send(data: Parameters<WebSocket["send"]>[0]) {
    const frame = JSON.parse(String(data));
    if (frame._tag === "Request") methods.add(frame.tag);
    return super.send(data);
  }
};
const transport = new WsTransport({ url, protocol: "rpc", environmentKind });
const api = createWsNativeApi({ transport, singleton: false });
try {
  const config = await api.server.getConfig();
  assert.equal(config.environment.environmentId, descriptor.environmentId);
  console.log("Authenticated config decoded");
  const shell = await new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Shell snapshot timeout")), 5000);
    api.orchestration.subscribeShell(frame => {
      if (frame.kind === "snapshot") { clearTimeout(timer); resolve(frame.snapshot); }
    });
  });
  const project = shell.projects[0];
  assert.ok(project);
  const status = await api.vcs.refreshStatus({ cwd: project.workspaceRoot });
  assert.equal(status.isRepo, true);
  assert.equal(status.refName, "main");
  console.log("Project shell and Git status decoded", status.refName);
  const threadId = crypto.randomUUID();
  const launched = await api.orchestration.launchThread({
    commandId: crypto.randomUUID(),
    threadId,
    projectId: project.id,
    title: "Stock protocol smoke",
    modelSelection: project.defaultModelSelection ?? { instanceId: "codex", model: "gpt-5.5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: { type: "worktree", baseRef: status.refName, branch: `t3/${threadId}` },
  });
  assert.equal(launched.threadId, threadId);
  assert.equal(launched.projection.thread.branch, `t3/${threadId}`);
  let current = launched.projection;
  for (let poll = 0; poll < 50 && !current.thread.worktreePath; poll++) {
    await Bun.sleep(100);
    current = await api.orchestration.getThreadProjection({ threadId });
  }
  assert.ok(current.thread.worktreePath);
  console.log("Stock prepared an isolated worktree on the requested branch");
  const projection = await new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Thread snapshot timeout")), 5000);
    api.orchestration.subscribeThread({ threadId }, frame => {
      if (frame.kind === "snapshot") { clearTimeout(timer); resolve(frame.projection); }
    });
  });
  assert.equal(projection.thread.id, threadId);
  const refs = await api.vcs.listRefs({
    cwd: current.thread.worktreePath, query: `t3/${threadId}`, refKind: "local", refresh: true,
  });
  assert.ok(refs.refs.some((ref) => ref.name === `t3/${threadId}` && ref.current));
  console.log("Thread snapshot and current worktree branch decoded");
  await api.orchestration.getFullThreadDiff({ threadId, toTurnCount: 1 }).then(
    () => console.log("Stock accepted the checkpoint-diff RPC"),
    (error: Error) => {
      assert.doesNotMatch(error.message, /unknown|not implemented|unsupported/i);
      console.log("Stock handled checkpoint-diff RPC without a completed turn");
    },
  );
  await api.git.runStackedAction({
    cwd: new URL("../../scratch/t3-worker-live/state", import.meta.url).pathname, actionId: crypto.randomUUID(), action: "commit_push_pr",
  }).then(
    () => { throw new Error("Expected a refusal for a non-repository"); },
    (error: Error) => {
      assert.doesNotMatch(error.message, /unknown method|not implemented|unsupported on T3/i);
      console.log("Stock handled the streamed Git handoff RPC and refused a non-repository");
    },
  );
} finally {
  console.log("Outbound methods", [...methods].sort().join(", "));
  transport.dispose();
}
