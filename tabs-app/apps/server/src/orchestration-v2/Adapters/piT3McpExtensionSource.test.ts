import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";

import { PI_T3_MCP_EXTENSION_SOURCE } from "./piT3McpExtensionSource.ts";

type RequestHook = (
  event: { payload: unknown },
  ctx: { model: { provider: string } },
) => Record<string, unknown> | undefined;

type Tool = { name: string; sourceInfo?: { source?: string; path: string } };
type ToolHook = (
  event: { toolName: string; input: unknown },
  ctx: {
    cwd: string;
    signal: AbortSignal;
    ui: {
      confirm: (
        title: string,
        detail: string,
        options: { signal: AbortSignal },
      ) => Promise<boolean>;
    };
  },
) => Promise<{ block: true } | undefined>;

interface Hooks {
  before_provider_request: RequestHook;
  tool_call: ToolHook;
}

// Execute the shipped extension with MCP disabled. This path needs no Typebox.
const source = NodeModule.stripTypeScriptTypes(
  PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
    "export default async function",
    "async function",
  ),
);

async function loadHook<K extends keyof Hooks>(
  name: K,
  options?: { mode: string; cwd: string; tools?: Tool[] },
): Promise<Hooks[K]> {
  const handlers = new Map<string, unknown>();
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    NodeCrypto,
    NodeFSP,
    NodePath,
    NodeURL,
    NodeOS,
    process: {
      env: options ? { T3_PI_RUNTIME_MODE: options.mode } : {},
      cwd: () => options?.cwd ?? process.cwd(),
      platform: process.platform,
    },
    pi: {
      on: (event: string, handler: unknown) => handlers.set(event, handler),
      ...(options?.tools ? { getAllTools: () => options.tools } : {}),
    },
  });
  const hook = handlers.get(name);
  assert.isDefined(hook);
  return hook as Hooks[K];
}

async function loadPolicy(cwd: string, mode = "auto-accept-edits", tools?: Tool[]) {
  const hook = await loadHook("tool_call", { mode, cwd, ...(tools && { tools }) });
  const confirmations: Array<{ title: string; detail: string; signal: AbortSignal | undefined }> =
    [];
  const signal = new AbortController().signal;
  const run = (toolName: string, input: unknown, directory = cwd, accept = false) =>
    hook(
      { toolName, input },
      {
        cwd: directory,
        signal,
        ui: {
          confirm: async (title, detail, options) => {
            confirmations.push({ title, detail, signal: options?.signal });
            return accept;
          },
        },
      },
    );
  return { confirmations, signal, run };
}

function builtin(name: string, path = "builtin:" + name): Tool {
  return { name, sourceInfo: { source: "builtin", path } };
}

describe("Pi workspace edit approvals", () => {
  it("leaves Windows devices, aliases and ambiguous paths for confirmation", () => {
    const resolve = NodeVM.runInNewContext(source + "\nresolveEditPath", {
      NodePath: NodePath.win32,
      process: { platform: "win32" },
    }) as (input: string, cwd: string) => string | undefined;
    const cwd = "C:\\work";
    assert.equal(resolve("src\\file.ts", cwd), "C:\\work\\src\\file.ts");
    for (const path of [
      "C:file.ts",
      "\\file.ts",
      "\\\\host\\share\\file.ts",
      "\\\\?\\C:\\work\\file.ts",
      "folder\\con.txt",
      "LPT2",
      "file.ts:stream",
      "trailing.",
      "trailing ",
    ]) {
      assert.isUndefined(resolve(path, cwd), path);
    }
  });

  it("checks the actual file or nearest existing directory before skipping review", async () => {
    const parent = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tabs-pi-approval-"));
    try {
      const cwd = NodePath.join(parent, "project");
      const outside = NodePath.join(parent, "project-copy");
      await NodeFSP.mkdir(cwd);
      await NodeFSP.mkdir(outside);
      const existing = NodePath.join(cwd, "existing file.ts");
      const sibling = NodePath.join(outside, "file.ts");
      await NodeFSP.writeFile(existing, "");
      await NodeFSP.writeFile(sibling, "");
      await NodeFSP.link(sibling, NodePath.join(cwd, "hardlink"));
      const { run, confirmations } = await loadPolicy(cwd, "auto-accept-edits", [
        builtin("edit", "<builtin:edit>"),
        builtin("write"),
      ]);
      assert.isUndefined(await run("edit", { path: "@existing\u00a0file.ts" }));
      assert.isUndefined(await run("write", { path: NodeURL.pathToFileURL(existing).href }));
      assert.isUndefined(await run("write", { path: "new/nested.ts" }));
      assert.lengthOf(confirmations, 0);
      for (const path of [
        ".",
        "hardlink",
        "existing file.ts/child",
        sibling,
        "../project-copy/file.ts",
        "",
        null,
        "bad\0file",
        "file://%",
      ]) {
        assert.isTrue((await run("write", { path }))?.block, String(path));
      }
      assert.isTrue((await run("edit", { path: "missing.ts" }))?.block);
      assert.isTrue((await run("write", {}))?.block);
      assert.isTrue((await run("write", { path: "new.ts" }, outside))?.block);
      assert.isTrue((await run("write", { path: "new.ts" }, "."))?.block);
    } finally {
      await NodeFSP.rm(parent, { recursive: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "follows workspace symlinks and asks for escapes or dangling entries",
    async () => {
      const parent = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tabs-pi-links-"));
      try {
        const cwd = NodePath.join(parent, "project");
        await NodeFSP.mkdir(cwd);
        await NodeFSP.writeFile(NodePath.join(parent, "outside"), "");
        await NodeFSP.writeFile(NodePath.join(cwd, "file.ts"), "");
        await NodeFSP.symlink(".", NodePath.join(cwd, "alias"));
        await NodeFSP.symlink("../outside", NodePath.join(cwd, "link"));
        await NodeFSP.symlink("..", NodePath.join(cwd, "up"));
        await NodeFSP.symlink("../missing", NodePath.join(cwd, "dangling"));
        const { run, confirmations } = await loadPolicy(cwd, "auto-accept-edits", [
          builtin("edit"),
          builtin("write"),
        ]);
        assert.isUndefined(await run("edit", { path: "alias/file.ts" }));
        assert.isUndefined(await run("write", { path: "alias/new/file.ts" }));
        assert.lengthOf(confirmations, 0);
        assert.isTrue((await run("edit", { path: "link" }))?.block);
        for (const path of ["link", "up/new/file.ts", "dangling", "dangling/new.ts"]) {
          assert.isTrue((await run("write", { path }))?.block, path);
        }
      } finally {
        await NodeFSP.rm(parent, { recursive: true });
      }
    },
  );

  it("requires a verified built-in, even when an extension reuses a familiar name", async () => {
    const cwd = process.cwd();
    const tools = [
      builtin("read"),
      builtin("tool_search", "<builtin:tool-search>"),
      builtin("write"),
    ];
    const { run, confirmations, signal } = await loadPolicy(cwd, "auto-accept-edits", tools);
    assert.isUndefined(await run("read", {}));
    assert.isUndefined(await run("tool_search", {}));
    assert.lengthOf(confirmations, 0);
    for (const tool of tools) {
      tool.sourceInfo = { source: "local", path: "/extensions/custom.ts" };
      assert.isTrue((await run(tool.name, { path: "test.ts" }))?.block);
    }
    tools.push(builtin("write"));
    assert.isTrue((await run("write", { path: "test.ts" }))?.block);
    assert.strictEqual(confirmations[0]?.signal, signal);
    const legacy = await loadPolicy(cwd);
    assert.isTrue((await legacy.run("write", { path: "test.ts" }))?.block);
    assert.isTrue((await legacy.run("read", {}))?.block);
  });

  it.each(["approval-required", "auto", "", "unknown"])(
    "prompts before changes in mode %j",
    async (mode) => {
      const cwd = process.cwd();
      const { run, confirmations } = await loadPolicy(cwd, mode, [builtin("write")]);
      assert.isTrue((await run("write", { path: "test.ts" }))?.block);
      assert.isUndefined(await run("bash", { command: "pwd" }, cwd, true));
      assert.lengthOf(confirmations, 2);
    },
  );

  it("preserves explicit full access", async () => {
    const { run, confirmations } = await loadPolicy(process.cwd(), "full-access");
    assert.isUndefined(await run("write", { path: "../test.ts" }));
    assert.isUndefined(await run("bash", { command: "pwd" }));
    assert.lengthOf(confirmations, 0);
  });

  it("keeps session grants distinct when the difference falls past the displayed text", async () => {
    const { run, confirmations } = await loadPolicy(process.cwd());
    const prefix = "x".repeat(4_100);
    for (const command of [prefix + "one", prefix + "two", "ls"]) {
      assert.isTrue((await run("bash", { command }))?.block);
    }
    const [first, second, short] = confirmations;
    assert.equal(first!.detail.slice(0, 4000), second!.detail.slice(0, 4000));
    assert.notEqual(first!.detail, second!.detail);
    assert.match(first!.detail, /sha256 [0-9a-f]{64}/);
    assert.equal(short!.detail, JSON.stringify({ command: "ls" }, null, 2));
  });
});

describe("Pi upstream output-budget workaround", () => {
  it.each(["max_tokens", "max_completion_tokens"])(
    "caps %s without changing the conversation or tools",
    async (key) => {
      const hook = await loadHook("before_provider_request");
      const payload = {
        model: "moonshotai/kimi-k2.6",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", function: { name: "read" } }],
        [key]: 231_969,
      };
      const result = hook({ payload }, { model: { provider: "openrouter" } });
      assert.equal(result?.[key], 32_768);
      assert.strictEqual(result?.messages, payload.messages);
      assert.strictEqual(result?.tools, payload.tools);
      assert.equal(result?.model, payload.model);
      assert.equal(payload[key], 231_969);
    },
  );

  it("preserves smaller budgets and other providers' payloads", async () => {
    const hook = await loadHook("before_provider_request");
    for (const payload of [{ max_tokens: 8192 }, { max_completion_tokens: 32_768 }, {}, null]) {
      assert.isUndefined(hook({ payload }, { model: { provider: "openrouter" } }));
    }
    assert.isUndefined(
      hook({ payload: { max_tokens: 231_969 } }, { model: { provider: "anthropic" } }),
    );
  });
});
