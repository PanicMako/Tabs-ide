import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  compareWindowImages,
  imagePoint,
  imageRegion,
  prepareChangedWindowImage,
  prepareWindowImage,
  sameVisualTarget,
} from "./windowImage.ts";

const frame = { x: -1500, y: 200, width: 300, height: 160 };
const region = { x: 30, y: 20, width: 180, height: 100 };

function fixture(width = 600, height = 320, change?: [number, number]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      png.data[i] = x % 256;
      png.data[i + 1] = y % 256;
      png.data[i + 2] = x === change?.[0] && y === change[1] ? 255 : 0;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

describe("window-local image targeting", () => {
  it("maps a rectangle from a downscaled screenshot and clips rounding to its parent", () => {
    const scaled = {
      imageId: "overview",
      width: 1600,
      height: 900,
      region: { x: 50, y: 20, width: 1920, height: 1080 },
    };
    expect(imageRegion(scaled, { x: 25, y: 30, width: 150, height: 100 })).toEqual({
      x: 80,
      y: 56,
      width: 180,
      height: 120,
    });
    const retina = { ...scaled, width: 360, height: 200, region };
    expect(imageRegion(retina, { x: 1, y: 1, width: 2, height: 2 })).toEqual({
      x: 30,
      y: 20,
      width: 2,
      height: 2,
    });
    const fractional = {
      ...retina,
      projectedRegion: { x: 29.8, y: 19.9, width: 180.4, height: 100.2 },
    };
    expect(imageRegion(fractional, { x: 0, y: 0, width: 360, height: 200 })).toEqual(region);
    for (const box of [
      { x: 0, y: 0, width: 0, height: 3 },
      { x: -1, y: 1, width: 2, height: 2 },
      { x: 1, y: 0, width: 360, height: 200 },
      { x: 0, y: 200, width: 1, height: 1 },
      { x: 1, y: 0, width: 0.5, height: 3 },
      { x: NaN, y: 0, width: 1, height: 1 },
    ])
      expect(imageRegion(retina, box)).toBeUndefined();
  });

  it("maps a Retina crop to window units without using desktop origin or guessing DPI", async () => {
    const { image, reference } = await prepareWindowImage(fixture(), frame, region);
    expect(image).toMatchObject({ width: 360, height: 200, region, mimeType: "image/png" });
    expect(image.imageId).toBe(reference.imageId);
    const png = PNG.sync.read(Buffer.from(image.data, "base64"));
    expect([...png.data.subarray(0, 4)]).toEqual([60, 40, 0, 255]);
    expect(imagePoint(reference, { x: 180, y: 100 })).toEqual({ kind: "point", x: 120, y: 70 });
    expect(imagePoint(reference, { x: 359, y: 199 })).toEqual({ kind: "point", x: 209, y: 119 });
    for (const [x, y] of [
      [-1, 0],
      [0, -1],
      [360, 10],
      [3, 200],
      [NaN, 5],
    ] as const) {
      expect(imagePoint(reference, { x, y })).toBeUndefined();
    }
  });

  it("bounds high-resolution images, preserves aspect ratio and maps each axis independently", async () => {
    const { image, reference } = await prepareWindowImage(fixture(2100, 1050), frame);
    expect(image.width).toBeLessThanOrEqual(1600);
    expect(image.height * 2).toBe(image.width);
    expect(imagePoint(reference, { x: image.width / 2, y: image.height / 2 })).toEqual({
      kind: "point",
      x: 150,
      y: 80,
    });
    expect(PNG.sync.read(Buffer.from(image.data, "base64"))).toMatchObject({
      width: image.width,
      height: image.height,
    });
  });

  it("keeps a Retina laptop below the exact pixel budget even after rounding", async () => {
    const bytes = fixture(1444, 1126);
    const { image } = await prepareWindowImage(bytes, frame);
    expect(image.width * image.height).toBeLessThanOrEqual(1_440_000);
    expect(image.width / image.height).toBeCloseTo(1444 / 1126, 2);
    // Worker transfer must not detach the caller's bytes or any sibling pooled Buffer.
    expect(bytes.readUInt32BE(16)).toBe(1444);
  });

  it("maps the center of the selected pixel to the window after downsampling", async () => {
    const size = { ...frame, width: 3200, height: 6 };
    const { reference } = await prepareWindowImage(fixture(3200, 6), size);
    expect(imagePoint(reference, { x: 1599, y: 2 })).toEqual({ kind: "point", x: 3199, y: 5 });
  });

  it("accounts for the actual crop edges after fractional per-display scaling", async () => {
    const size = { ...frame, width: 7, height: 5 };
    const crop = { x: 1, y: 1, width: 4, height: 3 };
    const { image, reference } = await prepareWindowImage(fixture(10, 8), size, crop);
    expect(image).toMatchObject({ width: 6, height: 4, region: crop });
    // The source center is (5.5, 3.5), or (3.85, 2.1875) in the window.
    expect(imagePoint(reference, { x: 4, y: 1 })).toEqual({ kind: "point", x: 3, y: 2 });
    expect(imagePoint(reference, { x: 5, y: 3 })).toEqual({ kind: "point", x: 4, y: 3 });
  });

  it("preserves RGB window captures and removes hidden color under full transparency", async () => {
    const pixels = new PNG({ width: 2, height: 1 });
    pixels.data.set([29, 36, 53, 255, 21, 18, 45, 0]);
    const rgb = await prepareWindowImage(PNG.sync.write(pixels, { colorType: 2 }), frame);
    const rgba = await prepareWindowImage(PNG.sync.write(pixels), frame);
    expect([...PNG.sync.read(Buffer.from(rgb.image.data, "base64")).data]).toEqual([
      29, 36, 53, 255, 255, 255, 255, 255,
    ]);
    expect([...PNG.sync.read(Buffer.from(rgba.image.data, "base64")).data]).toEqual([
      29, 36, 53, 255, 0, 0, 0, 0,
    ]);
  });

  it("checks all 16 bits of deep-color pixels even when the rendered PNG looks identical", async () => {
    const pixels = new PNG({ width: 2, height: 1 });
    const values = Uint16Array.from([65535, 32768, 0, 65535, 0, 0, 0, 65535]);
    pixels.data = Buffer.from(values.buffer);
    const original = PNG.sync.write(pixels, { bitDepth: 16 });
    const { image, reference } = await prepareWindowImage(original, frame);
    expect([...PNG.sync.read(Buffer.from(image.data, "base64")).data.subarray(0, 4)]).toEqual([
      255, 128, 0, 255,
    ]);
    values[1] = 32769;
    const updated = PNG.sync.write(pixels, { bitDepth: 16 });
    expect(await sameVisualTarget(reference, updated, [{ x: 0, y: 0 }])).toBe(false);
  });

  it("keeps one-pixel lines and transparent edges at fractional zoom", async () => {
    const pixels = new PNG({ width: 2400, height: 3 });
    for (let i = 0; i < pixels.width * pixels.height; i++) {
      const line = i % 3 === 1;
      const transparent = i % pixels.width >= 3 && line;
      pixels.data.set([line ? 0 : 255, 0, transparent ? 255 : 0, transparent ? 0 : 255], i * 4);
    }
    const { image } = await prepareWindowImage(PNG.sync.write(pixels), frame);
    const decoded = PNG.sync.read(Buffer.from(image.data, "base64"));
    expect([...decoded.data.subarray(0, 16)]).toEqual([
      170, 0, 0, 255, 170, 0, 0, 255, 255, 0, 0, 170, 255, 0, 0, 170,
    ]);
  });

  it("ignores invisible RGB changes in transparent pixels while checking opacity", async () => {
    const pixels = new PNG({ width: 2, height: 1 });
    pixels.data.set([245, 122, 16, 0, 0, 0, 0, 255]);
    const { reference, image } = await prepareWindowImage(PNG.sync.write(pixels), frame);
    const visible = PNG.sync.read(Buffer.from(image.data, "base64"));
    expect([...visible.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    const point = { x: 0, y: 0 };
    pixels.data[0] = 33;
    const hidden = PNG.sync.write(pixels);
    expect(await sameVisualTarget(reference, hidden, [point])).toBe(true);
    expect(
      await prepareChangedWindowImage(hidden, reference, new AbortController().signal),
    ).toBeUndefined();
    pixels.data[3] = 1;
    expect(await sameVisualTarget(reference, PNG.sync.write(pixels), [point])).toBe(false);
  });

  it("rejects partial and out-of-window crops instead of silently shifting the target", async () => {
    const png = fixture();
    for (const invalid of [
      { ...region, x: -2 },
      { ...region, y: 79 },
      { ...region, width: 300 },
      { ...region, height: 0 },
      { ...region, width: NaN },
    ]) {
      await expect(prepareWindowImage(png, frame, invalid)).rejects.toThrow(/region/i);
    }
    await expect(prepareWindowImage(png.subarray(0, 24), frame)).rejects.toThrow();
    const oversized = Buffer.from(png);
    oversized.writeUInt32BE(99_000, 16);
    await expect(prepareWindowImage(oversized, frame)).rejects.toThrow(/large/i);
  });

  it("rejects a second IHDR, missing footer, corrupt pixel data and unsupported layouts", async () => {
    const bytes = fixture(64, 32);
    const secondHeader = Buffer.concat([bytes.subarray(0, 33), bytes.subarray(8)]);
    const corrupt = Buffer.from(bytes);
    corrupt[44] = corrupt[44]! ^ 255;
    const interlaced = Buffer.from(bytes);
    interlaced[28] = 1;
    for (const invalid of [secondHeader, bytes.subarray(0, -12), corrupt, interlaced]) {
      await expect(prepareWindowImage(invalid, frame)).rejects.toThrow();
    }
    expect((await prepareWindowImage(bytes, frame)).image.width).toBe(64);
  });

  it("cancels preparation and visual checks when control is withdrawn", async () => {
    const bytes = fixture(1600, 900);
    const controller = new AbortController();
    const preparing = prepareWindowImage(bytes, frame, undefined, controller.signal);
    controller.abort();
    await expect(preparing).rejects.toMatchObject({ name: "AbortError" });
    const { reference } = await prepareWindowImage(bytes, frame);
    await expect(
      sameVisualTarget(reference, bytes, [{ x: 13, y: 23 }], controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await sameVisualTarget(reference, bytes, [{ x: 13, y: 23 }])).toBe(true);
  });

  it("bounds concurrent decoding and frees the slots after cancellation", async () => {
    const bytes = fixture(128, 128);
    const controller = new AbortController();
    const requests = Array.from({ length: 2 }, () =>
      prepareWindowImage(bytes, frame, undefined, controller.signal),
    );
    const settled = Promise.allSettled(requests);
    const overflow = prepareWindowImage(bytes, frame);
    controller.abort();
    await expect(overflow).rejects.toThrow(/busy/);
    expect((await settled).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect((await prepareWindowImage(bytes, frame)).image.width).toBe(128);
  });

  it("refuses a changed target but tolerates changes elsewhere, and retains no PNG", async () => {
    const { reference } = await prepareWindowImage(fixture(), frame, region);
    const point = { x: 180, y: 100 };
    expect(await sameVisualTarget(reference, fixture(), [point])).toBe(true);
    expect(await sameVisualTarget(reference, fixture(600, 320, [240, 140]), [point])).toBe(false);
    expect(await sameVisualTarget(reference, fixture(600, 320, [70, 48]), [point])).toBe(true);
    expect(
      await sameVisualTarget(reference, fixture(600, 320, [70, 48]), [point, { x: 10, y: 8 }]),
    ).toBe(false);
    expect(await sameVisualTarget(reference, fixture(300, 160), [point])).toBe(false);
    expect(reference).not.toHaveProperty("data");
  });

  it("returns only a changed crop and rejects any new source geometry while waiting", async () => {
    const frame = { x: -800, y: -200, width: 400, height: 200 };
    const crop = { x: 11, y: 21, width: 125, height: 71 };
    const { reference } = await prepareWindowImage(fixture(600, 300), frame, crop);
    const signal = new AbortController().signal;
    expect(
      await prepareChangedWindowImage(fixture(600, 300, [0, 0]), reference, signal),
    ).toBeUndefined();
    await expect(prepareChangedWindowImage(fixture(601, 300), reference, signal)).rejects.toThrow(
      /size changed/,
    );
    const changed = await prepareChangedWindowImage(fixture(600, 300, [80, 69]), reference, signal);
    expect(changed?.reference).toMatchObject({
      region: crop,
      source: reference.source,
      projectedRegion: reference.projectedRegion,
    });
    expect(changed?.image.imageId).not.toBe(reference.imageId);
    expect(compareWindowImages(reference, changed!.reference)?.changedTiles).toBe(1);
    await expect(
      prepareChangedWindowImage(fixture(600, 300), reference, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("retains only fingerprints until consecutive native crops match", async () => {
    const { reference } = await prepareWindowImage(fixture(), frame, region);
    const signal = new AbortController().signal;
    const confirmation = { candidate: [] as readonly string[], sawChange: false };
    const sample = (bytes: Buffer) =>
      prepareChangedWindowImage(bytes, reference, signal, confirmation);
    expect(await sample(fixture(600, 320, [1, 2]))).toBeUndefined();
    expect(confirmation).toEqual({ candidate: [], sawChange: false });
    const initial = fixture(600, 320, [100, 87]);
    const final = fixture(600, 320, [101, 87]);
    expect(await sample(initial)).toBeUndefined();
    const candidate = confirmation.candidate;
    expect(candidate).toHaveLength(reference.digests.length);
    expect(confirmation.sawChange).toBe(true);
    expect(await sample(final)).toBeUndefined();
    expect(confirmation.candidate).not.toEqual(candidate);
    expect(await sample(fixture())).toBeUndefined();
    expect(confirmation).toEqual({ candidate: [], sawChange: true });
    expect(await sample(final)).toBeUndefined();
    const animated = PNG.sync.read(final);
    animated.data[0] = 42;
    const accepted = await sample(PNG.sync.write(animated));
    expect(accepted?.reference.digests).toEqual(confirmation.candidate);
    expect(accepted?.image).toMatchObject({ region, mimeType: "image/png" });
  });

  it("locates changed pixels within a repeated crop and ignores changes outside it", async () => {
    const { reference: before } = await prepareWindowImage(fixture(), frame, region);
    const { reference: outside } = await prepareWindowImage(
      fixture(600, 320, [1, 1]),
      frame,
      region,
    );
    const { reference: edge } = await prepareWindowImage(
      fixture(600, 320, [419, 239]),
      frame,
      region,
    );
    expect(compareWindowImages(before, outside)).toEqual({
      baseImageId: before.imageId,
      changedTiles: 0,
      totalTiles: 84,
    });
    expect(compareWindowImages(before, edge)).toEqual({
      baseImageId: before.imageId,
      changedTiles: 1,
      totalTiles: 84,
      pixelBounds: { x: 352, y: 192, width: 8, height: 8 },
    });
    const shifted = await prepareWindowImage(fixture(), frame, { ...region, x: region.x + 1 });
    expect(compareWindowImages(before, shifted.reference)).toBeUndefined();
    expect(compareWindowImages(before, { ...edge, sourceHeight: 400 })).toBeUndefined();
    expect(compareWindowImages(before, { ...edge, width: 300 })).toBeUndefined();
  });

  it("compares the original pixels at crop boundaries, including details lost to resampling", async () => {
    const size = { ...frame, width: 4800, height: 120 };
    const crop = { x: 50, y: 15, width: 4500, height: 90 };
    const original = fixture(size.width, size.height);
    const { reference } = await prepareWindowImage(original, size, crop);
    const changed = PNG.sync.read(original);
    const target = { x: reference.width - 1, y: reference.height - 1 };
    const endPixel = ((crop.y + crop.height - 1) * size.width + crop.x + crop.width - 1) * 4;
    changed.data[endPixel + 2] = 1;
    const next = PNG.sync.write(changed);
    expect(await sameVisualTarget(reference, next, [target])).toBe(false);
    expect(await sameVisualTarget(reference, next, [{ x: 0, y: 0 }])).toBe(true);
    expect(await sameVisualTarget(reference, original, [])).toBe(false);
    expect(await sameVisualTarget(reference, original, [target, { x: -1, y: 0 }])).toBe(false);
    expect(await sameVisualTarget(reference, original, [target, { x: NaN, y: 0 }])).toBe(false);
  });
});
