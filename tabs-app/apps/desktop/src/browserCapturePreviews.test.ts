import { expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BROWSER_CAPTURE_PREVIEW_SCHEME, BrowserCapturePreviews } from "./browserCapturePreviews";

const { handle, fetchFile } = vi.hoisted(() => ({
  handle: vi.fn<(scheme: string, listener: (request: Request) => Promise<Response>) => void>(),
  fetchFile: vi.fn(),
}));
vi.mock("electron", () => ({ protocol: { handle }, net: { fetch: fetchFile } }));

it("streams the selected capture by ticket and forwards recording range requests", async () => {
  const path = resolve("captures", "Recorded demo.webm");
  const resolvePath = vi.fn(async () => path);
  const previews = new BrowserCapturePreviews(resolvePath);
  previews.register();
  const [scheme, respond] = handle.mock.calls[0]!;
  expect(scheme).toBe(BROWSER_CAPTURE_PREVIEW_SCHEME);
  fetchFile.mockResolvedValue(
    new Response("demo", {
      status: 206,
      headers: { "Content-Range": "bytes 0-3/100" },
    }),
  );
  const preview = await previews.createUrl("saved-demo");
  const denied = await respond(new Request(`${BROWSER_CAPTURE_PREVIEW_SCHEME}://media/unknown`));
  expect(denied.status).toBe(404);
  expect(fetchFile).not.toHaveBeenCalled();

  const result = await respond(new Request(preview, { headers: { range: "bytes=0-3" } }));
  expect(fetchFile).toHaveBeenCalledExactlyOnceWith(pathToFileURL(path).href, {
    method: "GET",
    headers: { Range: "bytes=0-3" },
  });
  expect(resolvePath.mock.calls).toEqual([["saved-demo"], ["saved-demo"]]);
  expect(result.status).toBe(206);
  expect(result.headers.get("Content-Type")).toBe("video/webm");
  expect(result.headers.get("Content-Range")).toBe("bytes 0-3/100");
  expect(await result.text()).toBe("demo");
});
