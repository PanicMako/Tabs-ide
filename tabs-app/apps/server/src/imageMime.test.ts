// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import { describe, expect, it } from "vitest";

import { inferImageExtension, parseBase64DataUrl } from "./imageMime.ts";

describe("imageMime", () => {
  it("parses base64 data URL with mime type", () => {
    expect(parseBase64DataUrl("data:image/png;base64,SGVsbG8=")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("parses base64 data URL with mime parameters", () => {
    expect(parseBase64DataUrl("data:image/png;charset=utf-8;base64,SGVsbG8=")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("accepts case-insensitive data URLs and generic file MIME types", () => {
    expect(parseBase64DataUrl(" DATA:Text/Plain; charset=UTF-8; BASE64,SGVsbG8= ")).toEqual({
      mimeType: "text/plain",
      base64: "SGVsbG8=",
    });
    expect(parseBase64DataUrl("data:application/octet-stream;base64,+/8=")).toEqual({
      mimeType: "application/octet-stream",
      base64: "+/8=",
    });
  });

  it("rejects non-base64 data URL", () => {
    expect(parseBase64DataUrl("data:image/png;charset=utf-8,hello")).toBeNull();
    expect(parseBase64DataUrl("data:image/png;base64")).toBeNull();
  });

  it("rejects missing mime type", () => {
    expect(parseBase64DataUrl("data:;base64,SGVsbG8=")).toBeNull();
  });

  it.each([
    "data:;charset=utf-8;base64",
    "data: ;charset=utf-8;base64",
    "data:charset=utf-8;base64",
    "data:image/png;base64;charset=utf-8",
    "data:image/png",
    "image/png;base64",
  ])("rejects a malformed data URL header %j", (header) => {
    expect(parseBase64DataUrl(`${header},SGVsbG8=`)).toBeNull();
  });

  it.each(["\t", "\n", "\f", "\r", " "])("strips ASCII whitespace %j", (space) => {
    expect(parseBase64DataUrl(`data:image/png;base64,SGVs${space}bG8=\n`)).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it.each(["!", ",", "\v", "\u00a0", "\u2003"])("rejects non-base64 character %j", (char) => {
    expect(parseBase64DataUrl(`data:image/png;base64,SGVs${char}bG8=`)).toBeNull();
    expect(parseBase64DataUrl(`data:image/png;base64,SGVs${char}G8=`)).toBeNull();
    expect(parseBase64DataUrl(`data:image/png;base64,SGVsbG8=${char}`)).toBeNull();
  });

  it.each([
    "",
    " \t\r\n\f",
    "SGVsbG8",
    "AB=CD===",
    "SGV=bG8=",
    "AB=C",
    "A===",
    "====",
    "A A= BC===",
  ])("rejects empty or malformed payload %j", (payload) => {
    expect(parseBase64DataUrl(`data:image/png;base64,${payload}`)).toBeNull();
  });

  it.each(["SGVsbA==", "SGVsbG8=", "SGVsbG8h", "SGVsbA=\t="])(
    "accepts complete base64 groups with optional trailing padding %j",
    (payload) => {
      expect(parseBase64DataUrl(`data:image/png;base64,${payload}`)?.base64).toBe(
        payload.replace("\t", ""),
      );
    },
  );

  it("checks padding and whitespace across chunk boundaries", () => {
    const parse = (payload: string) => parseBase64DataUrl(`data:image/png;base64,${payload}`);
    const padded = `${"A".repeat(65_538)}==`;
    expect(parse(padded)?.base64).toBe(padded);
    expect(parse(`${"A".repeat(65_534)}==AAAA`)).toBeNull();
    expect(parse(`${"A".repeat(65_535)}!AAAA`)).toBeNull();
    expect(parse(`${"A".repeat(65_532)}    AAAA`)?.base64).toBe("A".repeat(65_536));
    expect(parse(`${"A".repeat(65_536)}\tAAAA`)?.base64).toBe("A".repeat(65_540));
    expect(parse("A ".repeat(65_536))?.base64).toBe("A".repeat(65_536));
  });

  it("parses a multi-megabyte image from a deep call stack", () => {
    const dataUrl = `data:image/png;base64,${"A".repeat(14_000_000)}`;
    const atDepth = (depth: number): ReturnType<typeof parseBase64DataUrl> =>
      depth === 0 ? parseBase64DataUrl(dataUrl) : atDepth(depth - 1);
    expect(atDepth(1_000)?.base64.length).toBe(14_000_000);
  });

  it("does not read inherited keys from mime extension map", () => {
    expect(inferImageExtension({ mimeType: "constructor" })).toBe(".bin");
  });
});
