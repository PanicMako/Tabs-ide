import { describe, expect, it } from "vitest";
import {
  classifyDockLine,
  diffDockOutput,
  extractDockProblems,
  formatDockLinesForAgent,
  formatDockProblemsForAgent,
} from "./dockProblems";

const NODE = [
  "Server listening on http://localhost:4000",
  "TypeError: Cannot read properties of undefined (reading 'id')",
  "    at getUser (/project/api/src/routes/users.ts:42:18)",
  "    at Layer.handle (/project/node_modules/express/lib/router/layer.js:95:5)",
  "    at next (node:internal/process/task_queues:95:5)",
  "GET /users 500 12ms",
].join("\n");

describe("extractDockProblems", () => {
  it("keeps an error with its stack and the project files it names", () => {
    const [problem] = extractDockProblems(NODE);
    expect(problem?.severity).toBe("error");
    expect(problem?.title).toBe("TypeError: Cannot read properties of undefined (reading 'id')");
    expect(problem?.lines).toHaveLength(4);
    expect(problem?.files).toEqual([
      { path: "/project/api/src/routes/users.ts", line: 42, column: 18 },
    ]);
    expect(problem?.lineIndex).toBe(1);
  });

  it("reads TypeScript, Vitest, Python and Rust failures", () => {
    const text = [
      "src/app.tsx(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      " FAIL  src/math.test.ts > adds",
      "AssertionError: expected 3 to be 4",
      " ❯ src/math.test.ts:8:17",
      "Traceback (most recent call last):",
      '  File "app/main.py", line 12, in <module>',
      "ZeroDivisionError: division by zero",
      "error[E0425]: cannot find value `x` in this scope",
      "  --> src/main.rs:4:13",
    ].join("\n");
    const problems = extractDockProblems(text);
    const files = problems.flatMap((problem) => problem.files.map((file) => file.path));
    expect(files).toEqual(
      expect.arrayContaining(["src/app.tsx", "src/math.test.ts", "app/main.py", "src/main.rs"]),
    );
    expect(problems.every((problem) => problem.severity === "error")).toBe(true);
  });

  it("groups repeats and ignores all-clear lines", () => {
    const text = [
      "Found 0 errors. Watching for file changes.",
      "Error: connect ECONNREFUSED 127.0.0.1:5432",
      "retrying in 2s",
      "Error: connect ECONNREFUSED 127.0.0.1:5432",
      "warning: unused variable `y`",
    ].join("\n");
    const problems = extractDockProblems(text);
    expect(problems).toHaveLength(2);
    expect(problems.find((problem) => problem.severity === "error")?.count).toBe(2);
    expect(classifyDockLine("no errors found")).toBeNull();
  });

  it("is empty for clean output", () => {
    expect(extractDockProblems("VITE ready in 312 ms\n➜ Local: http://localhost:5173/")).toEqual(
      [],
    );
    expect(extractDockProblems(undefined)).toEqual([]);
  });
});

describe("agent formatting", () => {
  it("writes a fenced, labelled message", () => {
    const text = formatDockProblemsForAgent(
      { label: "API", command: "bun run dev", cwd: "/project/api", exitCode: 1 },
      extractDockProblems(NODE),
    );
    expect(text).toContain("From Dock · API · `bun run dev` · exited with 1");
    expect(text).toContain("```text\nTypeError");
    expect(text).toContain("Files: /project/api/src/routes/users.ts:42");
  });

  it("puts a note first and strips control codes from selected lines", () => {
    const text = formatDockLinesForAgent({ label: "Web" }, ["\x1b[31mboom\x1b[0m"], "Why?");
    expect(text.startsWith("Why?")).toBe(true);
    expect(text).toContain("```text\nboom\n```");
  });
});

describe("diffDockOutput", () => {
  it("returns only lines that are new since the baseline", () => {
    expect(
      diffDockOutput("compiled in 120ms\nready", "compiled in 98ms\nready\nError: boom"),
    ).toEqual(["Error: boom"]);
  });
});
