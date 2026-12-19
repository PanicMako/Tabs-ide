import { createHash, randomUUID } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import type { NativeWindowFrame } from "@tabs/contracts";
import { PNG, type PNGWithMetadata } from "pngjs";
import type {
  ImageReference,
  WindowImageJob,
  WindowImageResult,
} from "./computerUse/windowImage.ts";

const MAX_IMAGE_EDGE = 1600;
const MAX_IMAGE_PIXELS = 1_440_000;
const TILE = 32;

// Native screen captures use plain, non-interlaced PNG. Disallow redefined dimensions and
// unbounded interlaced inflation before decoding. The caller already checked the first IHDR.
function decode(bytes: Buffer) {
  if (
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("ascii", 12, 16) !== "IHDR" ||
    (bytes[24] !== 8 && bytes[24] !== 16) ||
    (bytes[25] !== 2 && bytes[25] !== 6) ||
    bytes[28] !== 0
  )
    throw new Error("Unsupported PNG capture.");
  let offset = 33;
  let chunks = 0;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    offset += 12 + length;
    if (++chunks > 65_536 || type === "IHDR" || (type === "PLTE" && length > 768)) break;
    if (type === "IEND") {
      if (offset !== bytes.length || length !== 0) break;
      return PNG.sync.read(bytes, { skipRescale: true });
    }
  }
  throw new Error("Incomplete or invalid PNG capture.");
}

function renderSize(source: NativeWindowFrame) {
  const scale = Math.min(
    1,
    MAX_IMAGE_EDGE / Math.max(source.width, source.height),
    Math.sqrt(MAX_IMAGE_PIXELS / (source.width * source.height)),
  );
  const width = Math.max(1, Math.floor(source.width * scale));
  const height = Math.max(1, Math.floor(source.height * scale));
  return { width, height };
}

// Area resampling preserves thin text strokes at fractional zoom. Weight by opacity as well
// as overlap so invisible RGB in transparent window edges never tints its neighbors.
function render(
  png: PNGWithMetadata,
  source: NativeWindowFrame,
  { width, height }: Pick<NativeWindowFrame, "width" | "height">,
) {
  const result = new PNG({ width, height });
  if (png.depth === 8 && width === source.width && height === source.height) {
    PNG.bitblt(png, result, source.x, source.y, width, height, 0, 0);
    return result;
  }
  const depthScale = png.depth === 16 ? 257 : 1;
  const sourceX = Array.from(
    { length: width + 1 },
    (_, x) => source.x + (x * source.width) / width,
  );
  const area = (source.width * source.height) / (width * height);
  for (let y = 0; y < height; y++) {
    const top = source.y + (y * source.height) / height;
    const bottom = source.y + ((y + 1) * source.height) / height;
    for (let x = 0; x < width; x++) {
      const left = sourceX[x]!;
      const right = sourceX[x + 1]!;
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let row = Math.floor(top); row < bottom; row++) {
        const overlap = Math.min(row + 1, bottom) - Math.max(row, top);
        let i = (row * png.width + Math.floor(left)) * 4;
        for (let column = Math.floor(left); column < right; column++, i += 4) {
          const weight =
            overlap * (Math.min(column + 1, right) - Math.max(column, left)) * png.data[i + 3]!;
          red += png.data[i]! * weight;
          green += png.data[i + 1]! * weight;
          blue += png.data[i + 2]! * weight;
          alpha += weight;
        }
      }
      const offset = (y * width + x) * 4;
      const opacity = Math.round(alpha / (area * depthScale));
      if (opacity) {
        result.data[offset] = Math.round(red / (alpha * depthScale));
        result.data[offset + 1] = Math.round(green / (alpha * depthScale));
        result.data[offset + 2] = Math.round(blue / (alpha * depthScale));
        result.data[offset + 3] = opacity;
      }
    }
  }
  return result;
}

// Hash the original pixels, including fine details lost when scaling. Recheck only tiles
// around the intended point so timers and animations across the window don't block input.
function tileDigest(
  png: PNG,
  source: NativeWindowFrame,
  view: Pick<ImageReference, "width" | "height">,
  tx: number,
  ty: number,
) {
  const left = source.x + Math.floor((tx * TILE * source.width) / view.width);
  const top = source.y + Math.floor((ty * TILE * source.height) / view.height);
  const right =
    source.x + Math.min(source.width, Math.ceil(((tx + 1) * TILE * source.width) / view.width));
  const bottom =
    source.y + Math.min(source.height, Math.ceil(((ty + 1) * TILE * source.height) / view.height));
  const hash = createHash("sha256");
  for (let y = top; y < bottom; y++) {
    const offset = y * png.width;
    const row = png.data.subarray((offset + left) * 4, (offset + right) * 4);
    // Normalize invisible RGB in the private decoded frame before both
    // hashing and encoding. Preserve every bit of nontransparent pixels.
    for (let i = 0; i < row.length; i += 4) {
      if (row[i + 3] === 0) row[i] = row[i + 1] = row[i + 2] = 0;
    }
    hash.update(row);
  }
  return hash.digest("base64");
}

function sameVisualTarget(
  png: PNG,
  reference: ImageReference,
  points: readonly Pick<NativeWindowFrame, "x" | "y">[] | "crop",
) {
  const columns = Math.ceil(reference.width / TILE);
  // When the action will watch this crop for a change, it must still be
  // the starting image. An earlier update elsewhere could end the wait.
  if (points === "crop") {
    return reference.digests.every(
      (hash, i) =>
        tileDigest(png, reference.source, reference, i % columns, Math.floor(i / columns)) === hash,
    );
  }
  return points.every((point) => {
    const x0 = Math.floor(Math.max(0, point.x - 6) / TILE);
    const y0 = Math.floor(Math.max(0, point.y - 6) / TILE);
    const x1 = Math.floor(Math.min(reference.width - 1, point.x + 6) / TILE);
    const y1 = Math.floor(Math.min(reference.height - 1, point.y + 6) / TILE);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        if (
          tileDigest(png, reference.source, reference, tx, ty) !==
          reference.digests[ty * columns + tx]
        )
          return false;
      }
    }
    return true;
  });
}

function processImage({ task, bytes }: WindowImageJob): WindowImageResult {
  const png = decode(Buffer.from(bytes.buffer));
  if (task.op === "check") return sameVisualTarget(png, task.reference, task.points);
  const { source, region } = task;
  const view = { imageId: randomUUID(), ...renderSize(source), region };
  const digests: string[] = [];
  for (let ty = 0; ty * TILE < view.height; ty++) {
    for (let tx = 0; tx * TILE < view.width; tx++) {
      digests.push(tileDigest(png, source, view, tx, ty));
    }
  }
  // Leave animation frames and unchanged samples in the worker. Only the
  // digests of a candidate survive until the next sample of this crop.
  const matches = (sample: readonly string[]) =>
    sample.length === digests.length && digests.every((hash, i) => hash === sample[i]);
  if (task.skipIfSame && matches(task.skipIfSame)) return false;
  if (task.confirmAgainst && !matches(task.confirmAgainst)) return { pending: digests };
  const rendered = render(png, source, view);
  const encoded = PNG.sync.write(rendered, { deflateLevel: 3, deflateStrategy: 0, filterType: 1 });
  return {
    reference: {
      ...view,
      source,
      sourceWidth: png.width,
      sourceHeight: png.height,
      tileSize: TILE,
      digests,
    },
    bytes: new Uint8Array(encoded),
  };
}

if (parentPort) {
  const result = processImage(workerData as WindowImageJob);
  parentPort.postMessage(
    result,
    typeof result !== "boolean" && "bytes" in result ? [result.bytes.buffer] : [],
  );
}
