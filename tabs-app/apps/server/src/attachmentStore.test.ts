import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  createAttachmentId,
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
  queuedAttachmentId,
  resolveAttachmentPathById,
} from "./attachmentStore.ts";

describe("attachmentStore", () => {
  it("keeps retries stable and separates formats, contents, slots, messages and threads", () => {
    const input = {
      threadId: "thread-1",
      messageId: "queue",
      index: 0,
      bytes: new Uint8Array([1, 2, 3]),
      attachment: { type: "image", mimeType: "image/png", name: "proof.png" },
    } as const;
    const original = queuedAttachmentId(input)!;
    expect(queuedAttachmentId({ ...input, bytes: input.bytes.slice() })).toBe(original);
    expect(parseThreadSegmentFromAttachmentId(original)).toBe(input.threadId);
    expect(parseAttachmentFileExtension(original)).toBeNull();
    for (const change of [
      { index: 1 },
      { messageId: "another" },
      { threadId: "Thread.1" },
      { bytes: new Uint8Array([3, 2, 1]) },
      { attachment: { ...input.attachment, mimeType: "image/jpeg" } },
    ]) {
      expect(queuedAttachmentId({ ...input, ...change })).not.toBe(original);
    }
    for (const [name, extension] of [
      ["note.TXT", "txt"],
      ["archive.part", "bin"],
      ["no extension", "bin"],
      ["file.1234567890", "1234567890"],
      ["many.a.b.pdf", "pdf"],
    ] as const) {
      const id = queuedAttachmentId({
        ...input,
        threadId: "a".repeat(90),
        attachment: { type: "file", name, mimeType: "application/octet-stream" },
      })!;
      expect(id.length).toBeLessThanOrEqual(128);
      expect(parseAttachmentFileExtension(id)).toBe(extension);
    }
  });

  it("sanitizes thread ids when creating attachment ids", () => {
    const attachmentId = createAttachmentId("thread.folder/unsafe space");
    expect(attachmentId).toBeTruthy();
    if (!attachmentId) {
      return;
    }

    const threadSegment = parseThreadSegmentFromAttachmentId(attachmentId);
    expect(threadSegment).toBeTruthy();
    expect(threadSegment).toMatch(/^[a-z0-9_-]+$/i);
    expect(threadSegment).not.toContain(".");
    expect(threadSegment).not.toContain("%");
    expect(threadSegment).not.toContain("/");
  });

  it("parses exact thread segments from attachment ids without prefix collisions", () => {
    const fooId = "foo-00000000-0000-4000-8000-000000000001";
    const fooBarId = "foo-bar-00000000-0000-4000-8000-000000000002";

    expect(parseThreadSegmentFromAttachmentId(fooId)).toBe("foo");
    expect(parseThreadSegmentFromAttachmentId(fooBarId)).toBe("foo-bar");
  });

  it("normalizes created thread segments to lowercase", () => {
    const attachmentId = createAttachmentId("Thread.Foo");
    expect(attachmentId).toBeTruthy();
    if (!attachmentId) {
      return;
    }
    expect(parseThreadSegmentFromAttachmentId(attachmentId)).toBe("thread-foo");
  });

  it("resolves attachment path by id using the extension that exists on disk", () => {
    const attachmentsDir = fs.mkdtempSync(path.join(os.tmpdir(), "tabs-attachment-store-"));
    try {
      const attachmentId = "thread-1-attachment";
      const pngPath = path.join(attachmentsDir, `${attachmentId}.png`);
      fs.writeFileSync(pngPath, Buffer.from("hello"));

      const resolved = resolveAttachmentPathById({
        attachmentsDir,
        attachmentId,
      });
      expect(resolved).toBe(pngPath);
    } finally {
      fs.rmSync(attachmentsDir, { recursive: true, force: true });
    }
  });

  it("returns null when no attachment file exists for the id", () => {
    const attachmentsDir = fs.mkdtempSync(path.join(os.tmpdir(), "tabs-attachment-store-"));
    try {
      const resolved = resolveAttachmentPathById({
        attachmentsDir,
        attachmentId: "thread-1-missing",
      });
      expect(resolved).toBeNull();
    } finally {
      fs.rmSync(attachmentsDir, { recursive: true, force: true });
    }
  });
});
