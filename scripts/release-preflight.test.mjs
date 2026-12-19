import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
const version = JSON.parse(readFileSync(join(root, "tabs-app/apps/desktop/package.json"))).version;
const sha = "a".repeat(40);

// Exercise the release step itself, with a read-only stand-in for GitHub.
function preflight(t, overrides = {}) {
  const step = workflow.split("      - id: validate_release\n")[1].split("        run: |\n")[1];
  const script = step.match(/^(?: {10}.*\n|\n)+/)[0].replace(/^ {10}/gm, "");
  const dir = mkdtempSync(join(root, ".release-preflight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "output");
  writeFileSync(output, "");
  const stub = `gh() {
    case "$*" in
      "release view $RELEASE_TAG --json isDraft --jq .isDraft") [ "$DRAFT" != missing ] && echo "$DRAFT" ;;
      "release view $RELEASE_TAG --json targetCommitish --jq .targetCommitish") echo "$TARGET" ;;
      "release view --json tagName --jq .tagName") echo v1.0.0 ;;
      *) echo "Unexpected GitHub command $*" >&2; return 1 ;;
    esac
  }`;
  const result = spawnSync("bash", ["-c", stub + "\n" + script], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_NAME: "push",
      GITHUB_SHA: sha,
      NEW_TAG: "true",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
      RELEASE_TAG: "v" + version,
      RELEASE_VERSION: version,
      REPLACEMENT_RELEASE_ID: "",
      REQUESTED_ARTIFACT_RUN_ID: "",
      TARGET: sha,
      DRAFT: "false",
      ...overrides,
    },
  });
  assert.equal(result.stderr, "");
  return { status: result.status, message: result.stdout, outputs: readFileSync(output, "utf8") };
}

test("the tag created by publishing the same commit exits before another build", (t) => {
  const result = preflight(t);
  assert.equal(result.status, 0, result.message);
  assert.equal(result.outputs, "already_published=true\n");
});

test("manual repeats, retagging and a different published commit are still refused", (t) => {
  for (const changed of [
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { NEW_TAG: "false" },
    { TARGET: "b".repeat(40) },
  ]) {
    const result = preflight(t, changed);
    assert.equal(result.status, 1);
    assert.match(result.message, /already published/);
    assert.equal(result.outputs, "");
  }
});

test("a new version or unpublished draft builds from the requested commit", (t) => {
  for (const DRAFT of ["missing", "true"]) {
    const result = preflight(t, {
      GITHUB_EVENT_NAME: "workflow_dispatch",
      NEW_TAG: "false",
      DRAFT,
    });
    assert.equal(result.status, 0, result.message);
    assert.ok(result.outputs.includes("source_sha=" + sha));
    assert.ok(result.outputs.includes("publication_tag=v" + version));
    assert.doesNotMatch(result.outputs, /already_published/);
  }
});
