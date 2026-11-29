import { describe, expect, it } from "@effect/vitest";

import { scrubFeedback, scrubFeedbackText } from "./scrubFeedback.ts";

describe("scrubFeedback", () => {
  it.each([
    [
      "known values, longest first",
      "Reading /home/alice/acme as alice on alice-laptop",
      ["/home/alice", "/home/alice/acme", "alice", "alice-laptop"],
      "Reading [redacted] as [redacted] on [redacted]",
    ],
    [
      "known values only as whole words",
      "t3_feedback failed for t3 and Bob, not bobcat",
      ["t3", "Bob", "x"],
      "t3_feedback failed for t3 and [redacted], not bobcat",
    ],
    [
      "URLs with credentials before emails inside them",
      "clone https://user:hunter2@git.acme.dev/app.git, mail ops@acme.dev",
      [],
      "clone [redacted] mail [redacted]",
    ],
    [
      "key prefixes and JWTs",
      "sk-ant-api03-abcdefghijkl ghp_abcdefghijklmnop eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2ln",
      [],
      "[redacted] [redacted] [redacted]",
    ],
    [
      "long random runs, not long identifiers or paths",
      "aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW t3_environment_preferences_update apps/server/src/persistence/Migrations/088",
      [],
      "[redacted] t3_environment_preferences_update apps/server/src/persistence/Migrations/088",
    ],
    [
      "whole absolute paths",
      "/home/x/acme\n/tmp/a/b.ts\n~/acme/app\nfile:///srv/acme/x.ts\nC:\\Users\\x\\acme\\a.ts",
      [],
      "[redacted]\n[redacted]\n[redacted]\n[redacted]\n[redacted]",
    ],
    [
      "a known value that is a URL scheme",
      "Opened file:///home/alice/private.txt",
      ["file"],
      "Opened [redacted]",
    ],
    [
      "the tail of a known path",
      "Opened /home/alice/Develop/acme\nThen /Users/al/My Project/src/a.ts",
      ["/home/alice", "/Users/al/My Project"],
      "Opened [redacted]\nThen [redacted]",
    ],
    [
      "nothing that only looks like a path",
      "See https://github.com/org/repo for t3 thread send and t3_thread_read: 3/10 and/or a / b /mcp /compact /secret.env",
      [],
      "See https://github.com/org/repo for t3 thread send and t3_thread_read: 3/10 and/or a / b /mcp /compact /secret.env",
    ],
    [
      "quoted paths with spaces",
      `Read "/home/alice/My Project/secret.txt", 'C:\\Users\\My Name\\a.ts' and \`~/My Notes\` for '/compact'`,
      [],
      `Read "[redacted]", '[redacted]' and \`[redacted]\` for '/compact'`,
    ],
    [
      "unquoted paths with spaces",
      "Opened /home/alice/My Project/secret.txt then C:\\Users\\My Name\\a.ts today",
      [],
      "Opened [redacted]",
    ],
    [
      "UNC paths",
      `Opened \\\\fileserver\\finance\\payroll.xlsx\nand "\\\\fs\\My Share\\a.txt" then`,
      [],
      'Opened [redacted]\nand "[redacted]" then',
    ],
    [
      "a two-letter username such as t3",
      "t3 thread send failed for t3",
      ["t3"],
      "t3 thread send failed for t3",
    ],
  ])("scrubs %s", (_, text, sensitive, expected) => {
    expect(scrubFeedback(text, sensitive)).toBe(expected);
  });

  it("redacts the whole line the scan window cuts, so no match across the cut survives", () => {
    const url = `https://alice:${"a".repeat(5_000)}@example.com`;
    expect(scrubFeedback(`see ${url} now`, [], 1_000)).toBe("[redacted]");
    expect(scrubFeedback(`kept\nsee ${url} now`, [], 1_000)).toBe("kept\n[redacted]");
    expect(
      scrubFeedback(`sk-${"a".repeat(3_986)} Project Aurora tail`, ["Project Aurora"], 1_000),
    ).toBe("[redacted]");
    expect(scrubFeedback("Project\nAurora Labs, Aurora Labs", ["Project\nAurora Labs"])).toBe(
      "[redacted]\n[redacted], [redacted]",
    );
  });

  it("reports a cut when redaction or length exceeds the cap", () => {
    expect(scrubFeedbackText("Bob ".repeat(249), ["Bob"], 1_000).cut).toBe(true);
    expect(scrubFeedbackText("Bob ".repeat(10), ["Bob"], 1_000)).toEqual({
      text: "[redacted] ".repeat(10),
      cut: false,
    });
  });
});
