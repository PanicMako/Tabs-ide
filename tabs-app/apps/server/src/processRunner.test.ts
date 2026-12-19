import { describe, expect, it } from "vitest";

import { runProcess } from "./processRunner";

// Split both streams inside different UTF-8 characters. Leave an ASCII suffix for
// a separate write to check that a truncated stream cannot resume after a gap.
const splitOutput = String.raw`
  const out = Buffer.from("A\u6771\u4eac\u{1f600}Z");
  const err = Buffer.from("B\u{1f50e}\u8a3c\u62e0x");
  function write(start, end) {
    process.stdout.write(out.subarray(start, end));
    process.stderr.write(err.subarray(start, end));
  }
  write(0, 2);
  setTimeout(() => {
    write(2, 11);
    setTimeout(() => write(11), 25);
  }, 25);
`;

describe("runProcess", () => {
  it("preserves arguments and long environment values on direct launch", async () => {
    const value = "A".repeat(10_000);
    const result = await runProcess("node", ["-", "one argument"], {
      shell: false,
      stdin:
        "process.stdout.write(JSON.stringify([process.argv.slice(2), process.env.TEST_VALUE]))",
      env: { ...process.env, TEST_VALUE: value },
    });

    expect(JSON.parse(result.stdout)).toEqual([["one argument"], value]);
  });

  it.each(["error", "truncate"] as const)(
    "decodes split output independently at the exact byte limit in %s mode",
    async (outputMode) => {
      const result = await runProcess("node", ["-"], {
        stdin: splitOutput,
        maxBufferBytes: 12,
        outputMode,
      });

      expect(result).toMatchObject({
        stdout: "A東京😀Z",
        stderr: "B🔎証拠x",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
    },
  );

  it("keeps only complete characters from the prefix when truncating each stream", async () => {
    const result = await runProcess("node", ["-"], {
      stdin: splitOutput,
      maxBufferBytes: 4,
      outputMode: "truncate",
    });

    expect(result).toMatchObject({
      stdout: "A東",
      stderr: "B",
      stdoutTruncated: true,
      stderrTruncated: true,
    });
  });

  it("applies the error limit to raw stderr bytes", async () => {
    await expect(
      runProcess("node", ["-"], {
        stdin: "process.stderr.write('\\u{1f50e}')",
        maxBufferBytes: 3,
      }),
    ).rejects.toThrow("exceeded stderr buffer limit");
  });

  it("fails when output exceeds max buffer in default mode", async () => {
    await expect(
      runProcess("node", ["-e", "process.stdout.write('x'.repeat(2048))"], { maxBufferBytes: 128 }),
    ).rejects.toThrow("exceeded stdout buffer limit");
  });

  it("truncates output when outputMode is truncate", async () => {
    const result = await runProcess("node", ["-e", "process.stdout.write('x'.repeat(2048))"], {
      maxBufferBytes: 128,
      outputMode: "truncate",
    });

    expect(result.code).toBe(0);
    expect(result.stdout.length).toBeLessThanOrEqual(128);
    expect(result.stdoutTruncated).toBe(true);
    expect(result.stderrTruncated).toBe(false);
  });
});
