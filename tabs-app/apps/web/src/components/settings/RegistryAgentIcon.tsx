// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { resolveOfficialAcpRegistryIconUrl } from "@tabs/contracts";
import { TerminalSquareIcon } from "lucide-react";
import { useEffect, useState } from "react";

const MAX_ICON_BYTES = 512 * 1024;

/** Check the response while reading. A missing or incorrect length cannot
 * turn the registry list into an unbounded download. */
export async function readRegistryIcon(response: Response): Promise<Blob> {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (
    !response.ok ||
    response.redirected ||
    !response.body ||
    !type ||
    !["image/svg+xml", "image/png", "image/webp", "image/jpeg"].includes(type) ||
    Number(response.headers.get("content-length")) > MAX_ICON_BYTES
  ) {
    await response.body?.cancel();
    throw new Error("Invalid registry icon.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_ICON_BYTES) {
        await reader.cancel();
        throw new Error("Registry icon exceeds 512 KiB.");
      }
      if (chunk.value.byteLength) chunks.push(new Uint8Array(chunk.value));
    }
    if (!bytes) throw new Error("Empty registry icon.");
    return new Blob(chunks, { type });
  } finally {
    reader.releaseLock();
  }
}

export function RegistryAgentIcon({ url }: { url: string | null }) {
  const allowed = resolveOfficialAcpRegistryIconUrl(url);
  const [image, setImage] = useState<{ source: string; objectUrl: string } | null>(null);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetch(allowed, {
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    })
      .then(readRegistryIcon)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setImage({ source: allowed, objectUrl });
      })
      .catch(() => {
        /* Offline or disallowed artwork keeps the local icon. */
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [allowed]);
  return image && image.source === allowed ? (
    <img
      src={image.objectUrl}
      alt=""
      className="size-5 shrink-0 rounded-[5px] bg-white/90 p-0.5 dark:bg-white"
      onError={() => setImage(null)}
    />
  ) : (
    <TerminalSquareIcon aria-hidden className="size-5 shrink-0" />
  );
}
