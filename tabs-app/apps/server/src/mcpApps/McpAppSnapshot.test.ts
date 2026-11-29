import { assert, it } from "@effect/vitest";
import { ThreadId } from "@tabs/contracts";
import { MCP_APP_MIME_TYPE, mcpAppToolCallableByApp } from "@tabs/shared/mcpApp";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { resolveAttachmentPathById, threadToolDocumentAttachmentIds } from "../attachmentStore.ts";
import { snapshotMcpApp } from "./McpAppSnapshot.ts";

const threadId = ThreadId.make("mcp-app-thread");
const resourceUri = "ui://example/review";
const html = "<!doctype html><script>window.exampleLoaded = true</script><div>Review</div>";

it.effect("captures only the requested MCP App and installs CSP before any scripts", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fs.makeTempDirectoryScoped();
      const reference = yield* snapshotMcpApp({
        attachmentsDir,
        threadId,
        server: "reports",
        tool: "render-review",
        resourceUri,
        contents: [
          { uri: "ui://example/other", mimeType: MCP_APP_MIME_TYPE, text: "wrong view" },
          {
            uri: resourceUri,
            mimeType: MCP_APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: { csp: { resourceDomains: ["https://cdn.example", "*", "http://127.0.0.1;"] } },
            },
          },
        ],
      });
      assert.isDefined(reference);
      const app = reference!;
      const filePath = resolveAttachmentPathById({
        attachmentsDir,
        attachmentId: app.attachmentId,
      });
      assert.isNotNull(filePath);
      const saved = yield* fs.readFileString(filePath!);
      assert.isTrue(saved.includes("Content-Security-Policy"));
      assert.isTrue(saved.indexOf("Content-Security-Policy") < saved.indexOf("<script>"));
      assert.isTrue(saved.includes("tabs-mcp-app-document"));
      assert.isTrue(saved.includes("https://cdn.example"));
      assert.isFalse(saved.includes("127.0.0.1"));
      assert.isFalse(saved.includes("wrong view"));
      assert.deepEqual(
        threadToolDocumentAttachmentIds(threadId, [
          {
            toolName: "reports.render-review",
            output: { tabsMcpApp: app },
          },
        ]),
        [app.attachmentId],
      );
      assert.deepEqual(
        threadToolDocumentAttachmentIds("another-thread", [
          {
            toolName: "reports.render-review",
            output: { tabsMcpApp: app },
          },
        ]),
        [],
      );
      assert.isFalse(mcpAppToolCallableByApp({ ui: { visibility: ["model"] } }));
      assert.isFalse(mcpAppToolCallableByApp({ ui: { visibility: "app" } }));
      assert.isTrue(mcpAppToolCallableByApp({ ui: { visibility: ["app"] } }));
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer)),
);
