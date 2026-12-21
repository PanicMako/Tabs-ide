import { describe, expect, it } from "vitest";
import { readRegistryIcon } from "./RegistryAgentIcon";

describe("registry artwork", () => {
  it("accepts a small image and rejects invalid types, empty data and excessive lengths", async () => {
    const image = (text: string, size?: string) =>
      new Response(text, {
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          ...(size && { "Content-Length": size }),
        },
      });
    expect((await readRegistryIcon(image("<svg/>"))).type).toBe("image/svg+xml");
    await expect(readRegistryIcon(image(""))).rejects.toThrow("Empty");
    await expect(readRegistryIcon(new Response("<html>"))).rejects.toThrow("Invalid");
    await expect(readRegistryIcon(image("small", "524289"))).rejects.toThrow("Invalid");
  });
  it("cancels a stream with an understated length before reading the whole response", async () => {
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(96 * 1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      readRegistryIcon(
        new Response(body, { headers: { "content-type": "image/png", "content-length": "3" } }),
      ),
    ).rejects.toThrow("512");
    expect(cancelled).toBe(true);
  });
});
