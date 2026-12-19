import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { NativeWindowFrame } from "@tabs/contracts";
import { pngDimensions, type Target } from "./commands.ts";

export const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;
const MAX_CAPTURE_PIXELS = 32_000_000;
type Point = Pick<NativeWindowFrame, "x" | "y">;

interface ImageGeometry {
  readonly imageId: string;
  readonly width: number;
  readonly height: number;
  readonly region: NativeWindowFrame;
}

export interface WindowImage extends ImageGeometry {
  readonly mimeType: "image/png";
  readonly data: string;
  readonly changes?: {
    readonly baseImageId: string;
    readonly changedTiles: number;
    readonly totalTiles: number;
    /** Approximate bounds of changed tiles in the returned PNG, never desktop coordinates. */
    readonly pixelBounds?: NativeWindowFrame;
  };
}

/** Only geometry and small tile digests survive the response, scoped to one observation. */
export interface ImageReference extends ImageGeometry {
  /** Only an implicit whole-window request can follow a resize. A crop may be just as large. */
  readonly wholeWindow?: true;
  /** Preserve the whole control guard when the agent zooms further into its image. */
  readonly control?: { readonly index: number; readonly region: NativeWindowFrame };
  readonly source: NativeWindowFrame;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  /** The rounded native-pixel crop converted back to window units on fractional-DPI displays. */
  readonly projectedRegion?: NativeWindowFrame;
  readonly tileSize: number;
  readonly digests: readonly string[];
}

/** Intersect a native control with its window and round inward, including on negative displays. */
export function controlRegion(window: NativeWindowFrame, control: NativeWindowFrame | undefined) {
  if (
    !control ||
    ![window, control].every(
      ({ x, y, width, height }) =>
        [x, y, width, height, x + width, y + height].every(Number.isFinite) &&
        width > 0 &&
        height > 0,
    )
  )
    return undefined;
  const x = Math.ceil(Math.max(0, control.x - window.x));
  const y = Math.ceil(Math.max(0, control.y - window.y));
  const right = Math.floor(Math.min(window.width, control.x - window.x + control.width));
  const bottom = Math.floor(Math.min(window.height, control.y - window.y + control.height));
  if (right <= x || bottom <= y) return undefined;
  return { x, y, width: right - x, height: bottom - y };
}

/** Compare the same view only. A pixel change does not prove what caused it. */
export function compareWindowImages(
  before: ImageReference,
  after: ImageReference,
): WindowImage["changes"] {
  const sameRect = (a: NativeWindowFrame, b: NativeWindowFrame) =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  if (
    before.width !== after.width ||
    before.height !== after.height ||
    before.sourceWidth !== after.sourceWidth ||
    before.sourceHeight !== after.sourceHeight ||
    !sameRect(before.source, after.source) ||
    !sameRect(before.region, after.region) ||
    before.tileSize !== after.tileSize ||
    before.digests.length !== after.digests.length
  )
    return undefined;

  const { width, height, tileSize } = after;
  const columns = Math.ceil(width / tileSize);
  let left = width,
    top = height,
    right = 0,
    bottom = 0,
    changedTiles = 0;
  for (const [index, digest] of after.digests.entries()) {
    if (before.digests[index] === digest) continue;
    const x = (index % columns) * tileSize;
    const y = Math.floor(index / columns) * tileSize;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, Math.min(width, x + tileSize));
    bottom = Math.max(bottom, Math.min(height, y + tileSize));
    changedTiles++;
  }
  return {
    baseImageId: before.imageId,
    changedTiles,
    totalTiles: after.digests.length,
    ...(changedTiles
      ? { pixelBounds: { x: left, y: top, width: right - left, height: bottom - top } }
      : {}),
  };
}

export type WindowImageTask =
  | {
      readonly op: "render";
      readonly source: NativeWindowFrame;
      readonly region: NativeWindowFrame;
      readonly skipIfSame?: readonly string[];
      /** When present, only encode a view matching the preceding changed sample. */
      readonly confirmAgainst?: readonly string[];
    }
  | {
      readonly op: "check";
      readonly reference: ImageReference;
      readonly points: readonly Point[] | "crop";
    };

export interface WindowImageJob {
  readonly task: WindowImageTask;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export type WindowImageResult =
  | { readonly reference: ImageReference; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly pending: readonly string[] }
  | boolean;

function captureSize(bytes: Buffer) {
  const size = pngDimensions(bytes);
  if (!size || !size.width || !size.height || bytes.length < 33)
    throw new Error("Invalid PNG capture.");
  // Charge deep-color frames for both bytes of every decoded channel.
  const pixels = size.width * size.height * (bytes[24] === 16 ? 2 : 1);
  if (
    bytes.length > MAX_CAPTURE_BYTES ||
    pixels > MAX_CAPTURE_PIXELS ||
    size.width > 32_768 ||
    size.height > 32_768
  ) {
    throw new Error("The window capture is too large. Reduce the window size.");
  }
  return { ...size, pixels };
}

/** Window coordinates are local to the top left, including on negative-origin displays. */
function sourceBounds(
  png: Pick<NativeWindowFrame, "width" | "height">,
  frame: NativeWindowFrame,
  region: NativeWindowFrame,
) {
  const { x, y, width, height } = region;
  if (
    ![x, y, width, height, frame.width, frame.height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > frame.width ||
    y + height > frame.height
  ) {
    throw new Error("The region must fit inside the observed window.");
  }
  const left = Math.round((x / frame.width) * png.width);
  const top = Math.round((y / frame.height) * png.height);
  const right = Math.round(((x + width) / frame.width) * png.width);
  const bottom = Math.round(((y + height) / frame.height) * png.height);
  if (left >= right || top >= bottom) throw new Error("The region is smaller than one pixel.");
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// The source entry lives above computerUse. tsdown places the worker beside the server bundle.
function workerUrl() {
  const base = import.meta.url ?? pathToFileURL(__filename).href;
  const url = new URL(base);
  if (url.pathname.endsWith(".ts")) return new URL("../windowImageWorker.ts", url);
  return new URL(
    url.pathname.endsWith(".cjs") ? "./windowImageWorker.cjs" : "./windowImageWorker.mjs",
    url,
  );
}

let activeImages = 0;
let activePixels = 0;

// The PNG codec and box filter both have synchronous CPU-heavy stages. Isolate each job
// so takeover can terminate it promptly, and raw pixels cannot linger in a long-lived worker.
async function processImage(
  bytes: Buffer,
  pixels: number,
  task: WindowImageTask,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (activeImages >= 2 || activePixels + pixels > MAX_CAPTURE_PIXELS) {
    throw new Error("Window image processing is busy.");
  }
  const job = { task, bytes: new Uint8Array(bytes) } satisfies WindowImageJob;
  const worker = new Worker(workerUrl(), {
    workerData: job,
    transferList: [job.bytes.buffer],
    execArgv: [],
  });
  activeImages++;
  activePixels += pixels;
  const { promise, resolve, reject } = Promise.withResolvers<WindowImageResult>();
  const abort = () => reject(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => reject(new Error("Window image processing timed out.")), 10_000);
  worker.once("message", resolve);
  worker.once("error", reject);
  worker.once("exit", () => reject(new Error("Window image processing stopped.")));
  try {
    return await promise;
  } finally {
    signal?.removeEventListener("abort", abort);
    clearTimeout(timeout);
    try {
      await worker.terminate();
    } finally {
      activeImages--;
      activePixels -= pixels;
    }
  }
}

export async function prepareWindowImage(
  bytes: Buffer,
  frame: NativeWindowFrame,
  crop?: NativeWindowFrame,
  signal?: AbortSignal,
) {
  const size = captureSize(bytes);
  const region = crop ? { ...crop } : { x: 0, y: 0, width: frame.width, height: frame.height };
  const source = sourceBounds(size, frame, region);
  const projectedRegion = {
    x: (source.x * frame.width) / size.width,
    y: (source.y * frame.height) / size.height,
    width: (source.width * frame.width) / size.width,
    height: (source.height * frame.height) / size.height,
  };
  const result = await processImage(bytes, size.pixels, { op: "render", source, region }, signal);
  return renderedImage(result, projectedRegion, crop === undefined);
}

/** Compare only the previously observed crop, with exactly the same native pixel geometry. */
export async function prepareChangedWindowImage(
  bytes: Buffer,
  base: ImageReference,
  signal: AbortSignal,
  confirmation?: { candidate: readonly string[]; sawChange: boolean },
) {
  const size = captureSize(bytes);
  if (size.width !== base.sourceWidth || size.height !== base.sourceHeight)
    throw new Error("Window capture size changed.");
  const result = await processImage(
    bytes,
    size.pixels,
    {
      op: "render",
      source: base.source,
      region: base.region,
      skipIfSame: base.digests,
      ...(confirmation ? { confirmAgainst: confirmation.candidate } : {}),
    },
    signal,
  );
  if (result === false) {
    // Returning to the starting image breaks a run of matching samples.
    if (confirmation) confirmation.candidate = [];
    return undefined;
  }
  if (confirmation && typeof result !== "boolean" && "pending" in result) {
    confirmation.candidate = result.pending;
    confirmation.sawChange = true;
    return undefined;
  }
  return renderedImage(result, base.projectedRegion, base.wholeWindow === true);
}

function renderedImage(
  result: WindowImageResult,
  projectedRegion: NativeWindowFrame | undefined,
  wholeWindow: boolean,
) {
  if (typeof result === "boolean" || !("bytes" in result))
    throw new Error("Invalid image response.");
  const reference: ImageReference = {
    ...result.reference,
    ...(projectedRegion ? { projectedRegion } : {}),
    ...(wholeWindow ? { wholeWindow: true } : {}),
  };
  const { imageId, width, height, region } = reference;
  const image: WindowImage = {
    imageId,
    width,
    height,
    region,
    mimeType: "image/png",
    data: Buffer.from(result.bytes.buffer).toString("base64"),
  };
  return { reference, image };
}

type ProjectedImage = ImageGeometry & Pick<ImageReference, "projectedRegion">;

/** Zoom from a returned PNG. Round out to window units, never past the parent crop. */
export function imageRegion(view: ProjectedImage, pixels: NativeWindowFrame) {
  const { x, y, width, height } = pixels;
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > view.width ||
    y + height > view.height
  )
    return undefined;
  const bounds = view.region;
  const source = view.projectedRegion ?? bounds;
  const left = Math.max(bounds.x, Math.floor(source.x + (x * source.width) / view.width));
  const top = Math.max(bounds.y, Math.floor(source.y + (y * source.height) / view.height));
  const right = Math.min(
    bounds.x + bounds.width,
    Math.ceil(source.x + ((x + width) * source.width) / view.width),
  );
  const bottom = Math.min(
    bounds.y + bounds.height,
    Math.ceil(source.y + ((y + height) * source.height) / view.height),
  );
  if (right <= left || bottom <= top) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function imagePoint(
  view: ProjectedImage,
  point: Point,
): Extract<Target, { kind: "point" }> | undefined {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    point.x < 0 ||
    point.y < 0 ||
    point.x >= view.width ||
    point.y >= view.height
  )
    return undefined;
  // Map the pixel center through the actual crop and keep edge rounding inside the request.
  const projection = view.projectedRegion ?? view.region;
  const x = projection.x + ((Math.floor(point.x) + 0.5) * projection.width) / view.width;
  const y = projection.y + ((Math.floor(point.y) + 0.5) * projection.height) / view.height;
  return {
    kind: "point",
    x: Math.min(
      Math.ceil(view.region.x + view.region.width) - 1,
      Math.floor(Math.max(view.region.x, x)),
    ),
    y: Math.min(
      Math.ceil(view.region.y + view.region.height) - 1,
      Math.floor(Math.max(view.region.y, y)),
    ),
  };
}

export async function sameVisualTarget(
  reference: ImageReference,
  bytes: Buffer,
  points: readonly Point[],
  signal?: AbortSignal,
  scope: "target" | "crop" = "target",
) {
  const size = captureSize(bytes);
  if (
    !points.length ||
    points.some((point) => !imagePoint(reference, point)) ||
    size.width !== reference.sourceWidth ||
    size.height !== reference.sourceHeight
  )
    return false;
  const matches = await processImage(
    bytes,
    size.pixels,
    { op: "check", reference, points: scope === "crop" ? "crop" : points },
    signal,
  );
  return matches === true;
}
