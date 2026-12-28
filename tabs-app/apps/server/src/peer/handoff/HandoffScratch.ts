import * as fs from "node:fs/promises";
import * as nodePath from "node:path";
import { MAX_HANDOFF_BUNDLE_BYTES, ThreadHandoffError } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const MAX_ENTRIES = 10_000;
const TAR_BLOCK_SIZE = 512;

const tooLarge = new ThreadHandoffError({
  reason: "refused",
  message: "The No project folder exceeds the move limit of 50 MiB or 10,000 entries.",
});

const invalidName = (name: string): boolean =>
  !name ||
  name === "." ||
  name === ".." ||
  name.toLowerCase() === ".git" ||
  name.includes("\\") ||
  name.includes(":");

const unsupported = new ThreadHandoffError({
  reason: "refused",
  message: "A No project move cannot include links or special files.",
});

interface GitignoreRule {
  readonly scope: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly anchored: boolean;
  readonly regex: RegExp;
}

function compileGitignorePattern(pattern: string): {
  readonly dirOnly: boolean;
  readonly anchored: boolean;
  readonly regex: RegExp;
} | null {
  let raw = pattern;
  if (raw === "") return null;
  const dirOnly = raw.endsWith("/");
  if (dirOnly) raw = raw.slice(0, -1);
  if (raw === "") return null;
  const anchored = raw.startsWith("/") || raw.slice(0, -1).includes("/");
  if (raw.startsWith("/")) raw = raw.slice(1);

  let out = "^";
  if (!anchored) out += "(?:.+/)?";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "*" && raw[i + 1] === "*") {
      if (raw[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "\\" && i + 1 < raw.length) {
      out += raw[i + 1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  out += "(?:/.*)?$";
  return { dirOnly, anchored, regex: new RegExp(out) };
}

function parseGitignore(content: string, scope: string): ReadonlyArray<GitignoreRule> {
  const rules: Array<GitignoreRule> = [];
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine;
    if (!line || line.startsWith("#")) continue;
    line = line.replace(/(?<!\\) +$/, "");
    if (!line) continue;
    const negated = line.startsWith("!");
    if (negated) line = line.slice(1);
    const compiled = compileGitignorePattern(line);
    if (compiled !== null) {
      rules.push({ scope, negated, ...compiled });
    }
  }
  return rules;
}

function isGitignored(
  rules: ReadonlyArray<GitignoreRule>,
  relative: string,
  directory: boolean,
): boolean {
  let ignored = false;
  for (const rule of rules) {
    const scoped =
      rule.scope === ""
        ? relative
        : relative.startsWith(`${rule.scope}/`)
          ? relative.slice(rule.scope.length + 1)
          : null;
    if (scoped === null) continue;
    if (rule.dirOnly && !directory) {
      // A directory-only rule also excludes files beneath a matched directory, which won't be walked.
      const parts = scoped.split("/");
      let matchedParent = false;
      for (let i = 1; i < parts.length; i++) {
        if (rule.regex.test(parts.slice(0, i).join("/"))) {
          matchedParent = true;
          break;
        }
      }
      if (!matchedParent) continue;
    } else if (!rule.regex.test(scoped)) {
      continue;
    }
    ignored = !rule.negated;
  }
  return ignored;
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number): void {
  const oct = Math.max(0, value)
    .toString(8)
    .padStart(length - 1, "0");
  for (let i = 0; i < length - 1; i++) {
    buf[offset + i] = oct.charCodeAt(i);
  }
  buf[offset + length - 1] = 0;
}

function writeAscii(buf: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, "utf8");
  const count = Math.min(bytes.byteLength, length);
  buf.set(bytes.subarray(0, count), offset);
}

function splitUstarName(name: string): { readonly name: string; readonly prefix: string } | null {
  const bytes = Buffer.byteLength(name, "utf8");
  if (bytes <= 100) return { name, prefix: "" };
  const slash = name.lastIndexOf("/", 155);
  if (slash <= 0) return null;
  const prefix = name.slice(0, slash);
  const tail = name.slice(slash + 1);
  if (Buffer.byteLength(prefix, "utf8") <= 155 && Buffer.byteLength(tail, "utf8") <= 100) {
    return { name: tail, prefix };
  }
  return null;
}

function makeTarHeader(input: {
  readonly name: string;
  readonly typeFlag: "0" | "5" | "x";
  readonly mode: number;
  readonly size: number;
  readonly mtimeSec: number;
}): Uint8Array {
  const header = new Uint8Array(TAR_BLOCK_SIZE);
  const split =
    input.typeFlag === "x"
      ? { name: input.name.slice(0, 100), prefix: "" }
      : splitUstarName(input.name);
  if (split === null) {
    throw new Error(`Tar path exceeds ustar limits without PAX header: ${input.name}`);
  }
  writeAscii(header, 0, 100, split.name);
  writeOctal(header, 100, 8, input.mode & 0o777);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, input.size);
  writeOctal(header, 136, 12, input.mtimeSec);
  header.fill(0x20, 148, 156);
  header[156] = input.typeFlag.charCodeAt(0);
  writeAscii(header, 257, 6, "ustar\0");
  writeAscii(header, 263, 2, "00");
  if (split.prefix !== "") writeAscii(header, 345, 155, split.prefix);

  let checksum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) checksum += header[i]!;
  const chk = checksum.toString(8).padStart(6, "0");
  for (let i = 0; i < 6; i++) header[148 + i] = chk.charCodeAt(i);
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function encodePaxPathRecord(pathValue: string): Uint8Array {
  const keyAndValue = `path=${pathValue}\n`;
  let len = Buffer.byteLength(keyAndValue, "utf8") + 2;
  while (true) {
    const line = `${len} ${keyAndValue}`;
    const byteLen = Buffer.byteLength(line, "utf8");
    if (byteLen === len) return Buffer.from(line, "utf8");
    len = byteLen;
  }
}

function padTarPayload(data: Uint8Array): Uint8Array {
  const remainder = data.byteLength % TAR_BLOCK_SIZE;
  if (remainder === 0) return data;
  const padded = new Uint8Array(data.byteLength + (TAR_BLOCK_SIZE - remainder));
  padded.set(data, 0);
  return padded;
}

function parseOctal(buf: Uint8Array, offset: number, length: number): number | null {
  const slice = buf.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  const raw = Buffer.from(nul === -1 ? slice : slice.subarray(0, nul))
    .toString("ascii")
    .trim();
  if (raw === "") return 0;
  if (!/^[0-7]+$/.test(raw)) return null;
  return Number.parseInt(raw, 8);
}

function parsePaxRecords(data: Uint8Array): Map<string, string> | null {
  const text = Buffer.from(data).toString("utf8");
  const out = new Map<string, string>();
  let pos = 0;
  while (pos < text.length) {
    const space = text.indexOf(" ", pos);
    if (space === -1) return null;
    const len = Number.parseInt(text.slice(pos, space), 10);
    if (!Number.isFinite(len) || len <= 0) return null;
    const byteSlice = Buffer.from(data).subarray(
      Buffer.byteLength(text.slice(0, pos), "utf8"),
      Buffer.byteLength(text.slice(0, pos), "utf8") + len,
    );
    const record = byteSlice.toString("utf8");
    if (!record.endsWith("\n")) return null;
    const eq = record.indexOf("=", space - pos + 1);
    if (eq === -1) return null;
    const key = record.slice(space - pos + 1, eq);
    const val = record.slice(eq + 1, -1);
    out.set(key, val);
    pos += record.length;
  }
  return out;
}

export const pack = Effect.fn("HandoffScratch.pack")(function* (
  root: string,
  folder: string | null,
  outDir: string,
) {
  const fsEffect = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const folderStat =
    folder === null
      ? null
      : yield* Effect.tryPromise({
          try: () => fs.lstat(folder),
          catch: (cause) =>
            new ThreadHandoffError({
              reason: "failed",
              message: "Could not read the No project folder.",
              cause,
            }),
        });
  if (
    folder === null ||
    path.dirname(path.resolve(folder)) !== path.resolve(root) ||
    !folderStat?.isDirectory()
  ) {
    return yield* new ThreadHandoffError({
      reason: "refused",
      message: "This thread needs its own No project folder to move.",
    });
  }

  interface EntryToPack {
    readonly tarPath: string;
    readonly diskPath: string;
    readonly directory: boolean;
    readonly mode: number;
    readonly mtimeSec: number;
    readonly size: number;
  }

  const rootMtime = Math.floor(folderStat.mtimeMs / 1000);
  const entriesToPack: Array<EntryToPack> = [
    {
      tarPath: "./",
      diskPath: folder,
      directory: true,
      mode: folderStat.mode & 0o777,
      mtimeSec: rootMtime,
      size: 0,
    },
  ];
  let totalFileBytes = 0;
  const pending: Array<{ readonly dir: string; readonly rules: ReadonlyArray<GitignoreRule> }> = [
    { dir: "", rules: [] },
  ];

  while (pending.length > 0) {
    const { dir, rules } = pending.pop()!;
    const fullDir = path.join(folder, dir);
    const dirEntries = yield* Effect.tryPromise({
      try: () => fs.readdir(fullDir, { withFileTypes: true }),
      catch: (cause) =>
        new ThreadHandoffError({
          reason: "failed",
          message: "Could not read the No project folder.",
          cause,
        }),
    });
    let ignored = rules;
    if (dirEntries.some((entry) => entry.name === ".gitignore" && entry.isFile())) {
      const ignorePath = path.join(fullDir, ".gitignore");
      const ignoreStat = yield* Effect.tryPromise({
        try: () => fs.lstat(ignorePath),
        catch: (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not read the No project folder.",
            cause,
          }),
      });
      if (ignoreStat.size > MAX_HANDOFF_BUNDLE_BYTES) return yield* tooLarge;
      const content = yield* fsEffect.readFileString(ignorePath).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadHandoffError({
              reason: "failed",
              message: "Could not read the No project folder.",
              cause,
            }),
        ),
      );
      ignored = [...rules, ...parseGitignore(content, dir)];
    }

    for (const dirent of dirEntries) {
      const name = dirent.name;
      const relative = dir ? `${dir}/${name}` : name;
      const diskPath = path.join(folder, relative);
      const stat = yield* Effect.tryPromise({
        try: () => fs.lstat(diskPath),
        catch: (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not read the No project folder.",
            cause,
          }),
      });
      const directory = stat.isDirectory();
      if (
        isGitignored(ignored, relative, directory) ||
        name === "node_modules" ||
        name === ".env" ||
        name.startsWith(".env.")
      ) {
        continue;
      }
      if (invalidName(name)) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: `Cannot move "${relative}". No project moves exclude Git repositories and names with colons or backslashes.`,
        });
      }
      if (stat.isSymbolicLink() || (!directory && (!stat.isFile() || stat.nlink !== 1))) {
        return yield* unsupported;
      }
      if (directory) {
        pending.push({ dir: relative, rules: ignored });
      } else {
        totalFileBytes += stat.size;
      }
      if (totalFileBytes > MAX_HANDOFF_BUNDLE_BYTES || entriesToPack.length > MAX_ENTRIES) {
        return yield* tooLarge;
      }
      entriesToPack.push({
        tarPath: directory ? `./${relative}/` : `./${relative}`,
        diskPath,
        directory,
        mode: stat.mode & 0o777,
        mtimeSec: Math.floor(stat.mtimeMs / 1000),
        size: directory ? 0 : stat.size,
      });
    }
  }

  const bundlePath = path.join(outDir, "scratch.tar");
  const chunks: Array<Uint8Array> = [];
  let archiveBytes = 0;

  for (const entry of entriesToPack) {
    if (splitUstarName(entry.tarPath) === null) {
      const paxData = encodePaxPathRecord(entry.tarPath);
      const paxHeader = makeTarHeader({
        name: `PaxHeader/${entry.tarPath.slice(-60)}`,
        typeFlag: "x",
        mode: 0o644,
        size: paxData.byteLength,
        mtimeSec: entry.mtimeSec,
      });
      const paddedPax = padTarPayload(paxData);
      chunks.push(paxHeader, paddedPax);
      archiveBytes += paxHeader.byteLength + paddedPax.byteLength;
    }
    const headerName =
      splitUstarName(entry.tarPath) !== null ? entry.tarPath : entry.tarPath.slice(0, 100);
    const header = makeTarHeader({
      name: headerName,
      typeFlag: entry.directory ? "5" : "0",
      mode: entry.mode,
      size: entry.size,
      mtimeSec: entry.mtimeSec,
    });
    chunks.push(header);
    archiveBytes += header.byteLength;
    if (!entry.directory && entry.size > 0) {
      const content = yield* fsEffect.readFile(entry.diskPath).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadHandoffError({
              reason: "failed",
              message: "Could not read the No project folder.",
              cause,
            }),
        ),
      );
      if (content.byteLength !== entry.size) {
        return yield* new ThreadHandoffError({
          reason: "failed",
          message: "Could not pack the No project folder.",
        });
      }
      const padded = padTarPayload(content);
      chunks.push(padded);
      archiveBytes += padded.byteLength;
    }
    if (archiveBytes + TAR_BLOCK_SIZE * 2 > MAX_HANDOFF_BUNDLE_BYTES) return yield* tooLarge;
  }

  const trailer = new Uint8Array(TAR_BLOCK_SIZE * 2);
  chunks.push(trailer);
  archiveBytes += trailer.byteLength;

  const tarBuffer = Buffer.concat(chunks, archiveBytes);
  yield* fsEffect.writeFile(bundlePath, tarBuffer).pipe(
    Effect.mapError(
      (cause) =>
        new ThreadHandoffError({
          reason: "failed",
          message: "Could not pack the No project folder.",
          cause,
        }),
    ),
  );
  return { bundlePath, bundleBytes: tarBuffer.byteLength };
});

export const unpack = Effect.fn("HandoffScratch.unpack")(function* (file: string, cwd: string) {
  const invalid = new ThreadHandoffError({
    reason: "refused",
    message: "The No project folder could not be unpacked safely.",
  });
  const fsEffect = yield* FileSystem.FileSystem;
  const archive = yield* fsEffect.readFile(file).pipe(Effect.mapError(() => invalid));
  // pack always starts with the "./" directory. Reject compression or truncated archives upfront.
  if (
    archive.byteLength > MAX_HANDOFF_BUNDLE_BYTES ||
    archive.byteLength < TAR_BLOCK_SIZE * 2 ||
    archive.byteLength % TAR_BLOCK_SIZE !== 0 ||
    archive[0] !== 0x2e ||
    archive[1] !== 0x2f
  ) {
    return yield* invalid;
  }

  const paths = new Set<string>();
  const directories: Array<string> = [];
  const files: Array<{
    readonly relative: string;
    readonly mode: number;
    readonly data: Uint8Array;
  }> = [];
  let totalBytes = 0;
  let offset = 0;
  let nextPaxPath: string | undefined;

  while (offset + TAR_BLOCK_SIZE <= archive.byteLength) {
    const header = archive.subarray(offset, offset + TAR_BLOCK_SIZE);
    offset += TAR_BLOCK_SIZE;
    if (header.every((byte) => byte === 0)) {
      break;
    }

    const storedChecksum = parseOctal(header, 148, 8);
    if (storedChecksum === null) return yield* invalid;
    let computedChecksum = 0;
    for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
      computedChecksum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    if (computedChecksum !== storedChecksum) return yield* invalid;

    const typeByte = header[156]!;
    const typeChar = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    const mode = parseOctal(header, 100, 8);
    const size = parseOctal(header, 124, 12);
    if (mode === null || size === null || size < 0 || size > MAX_HANDOFF_BUNDLE_BYTES) {
      return yield* invalid;
    }
    const dataBlocks = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    if (offset + dataBlocks > archive.byteLength) return yield* invalid;
    const payload = archive.subarray(offset, offset + size);
    offset += dataBlocks;

    if (typeChar === "x") {
      const pax = parsePaxRecords(payload);
      if (pax === null) return yield* invalid;
      nextPaxPath = pax.get("path");
      continue;
    }

    const rawName = Buffer.from(header.subarray(0, 100)).toString("utf8").split("\0", 1)[0] ?? "";
    const rawPrefix =
      Buffer.from(header.subarray(345, 500)).toString("utf8").split("\0", 1)[0] ?? "";
    const name = nextPaxPath ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    nextPaxPath = undefined;

    if ((mode & 0o7000) !== 0) return yield* invalid;
    if (typeChar !== "0" && typeChar !== "5") return yield* invalid;
    if (name === "./" && typeChar === "5") continue;

    const relative = name.replace(/^\.\//, "").replace(/\/$/, "");
    if (!relative || relative.split("/").some(invalidName) || paths.has(relative)) {
      return yield* invalid;
    }
    totalBytes += size;
    if (paths.size >= MAX_ENTRIES || totalBytes > MAX_HANDOFF_BUNDLE_BYTES) {
      return yield* invalid;
    }
    paths.add(relative);
    if (typeChar === "5") {
      directories.push(relative);
    } else {
      files.push({ relative, mode: mode & 0o777 || 0o644, data: payload });
    }
  }

  for (const dir of directories) {
    yield* fsEffect
      .makeDirectory(nodePath.join(cwd, dir), { recursive: true })
      .pipe(Effect.mapError(() => invalid));
  }
  for (const entry of files) {
    const target = nodePath.join(cwd, entry.relative);
    yield* fsEffect
      .makeDirectory(nodePath.dirname(target), { recursive: true })
      .pipe(Effect.mapError(() => invalid));
    const existing = yield* Effect.tryPromise({
      try: () =>
        fs.lstat(target).then(
          () => true,
          () => false,
        ),
      catch: () => invalid,
    });
    if (existing) return yield* invalid;
    yield* Effect.tryPromise({
      try: () => fs.writeFile(target, entry.data, { flag: "wx", mode: entry.mode }),
      catch: () => invalid,
    });
  }

  // The destination filesystem decides which names collide. Every archived entry must survive.
  const written = yield* fsEffect
    .readDirectory(cwd, { recursive: true })
    .pipe(Effect.mapError(() => invalid));
  if (
    written.length !== paths.size ||
    written.some((entry) => !paths.has(entry.replaceAll("\\", "/")))
  ) {
    return yield* new ThreadHandoffError({
      reason: "failed",
      message:
        "The destination cannot preserve all file names in this folder. Check for names that differ only by case.",
    });
  }
});
