import "../../index.css";
import type { AuditFinding } from "@tabs/contracts";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { getAuditState, updateAuditState } from "../../stores/auditStore";
import { AuditPanel } from "./AuditPanel";

it("keeps the finding and follow-up drawers below the window toolbar", async () => {
  const cwd = "/workspace/responsive-review";
  const previous = getAuditState(cwd);
  const finding: AuditFinding = {
    id: "finding",
    fingerprint: "finding",
    auditId: "audit",
    repoPath: cwd,
    filePath: "src/" + "long-directory-name/".repeat(10) + "index.ts",
    startLine: 1,
    endLine: 2,
    category: "correctness",
    severity: "warning",
    confidence: 1,
    title: "Handle an empty result",
    explanation: "The result can be empty.",
    evidenceSnippet: "return results[0];",
    sourceTool: "review",
    verificationState: "unverified",
  };
  updateAuditState(cwd, {
    status: "done",
    selectedFindingId: finding.id,
    scanResult: {
      summary: {
        auditId: finding.auditId,
        healthScore: 99,
        totalFindings: 1,
        criticalCount: 0,
        errorCount: 0,
        warningCount: 1,
        infoCount: 0,
        filesInspected: 1,
        durationMs: 10,
        timestamp: "2026-12-08T00:00:00Z",
      },
      findings: [finding],
    },
  });
  const view = await render(
    <div className="fixed top-0 right-0 flex h-[420px] w-[330px] flex-col">
      <header data-testid="window-toolbar" className="h-10 shrink-0" />
      <div className="@container/review flex min-h-0 flex-1 flex-col">
        <AuditPanel cwd={cwd} api={null} />
      </div>
    </div>,
  );
  try {
    const toolbarBottom = page
      .getByTestId("window-toolbar")
      .element()
      .getBoundingClientRect().bottom;
    const isReachable = (button: Element) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return (
        y >= toolbarBottom &&
        button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      );
    };
    await expect
      .poll(() =>
        isReachable(page.getByRole("button", { name: "Close finding details" }).element()),
      )
      .toBe(true);
    await page.getByRole("button", { name: "Ask AI About Finding" }).click();
    await expect
      .poll(() => isReachable(page.getByRole("button", { name: "Close audit chat" }).element()))
      .toBe(true);
    await page.getByRole("button", { name: "Close audit chat" }).click();
    await page.getByRole("button", { name: "Close finding details" }).click();
    await expect
      .element(page.getByRole("button", { name: "Close finding details" }))
      .not.toBeInTheDocument();
    const main = page.getByRole("main").element();
    const history = page.getByRole("complementary").element();
    expect(main.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      history.getBoundingClientRect().bottom,
    );
    expect(main.getBoundingClientRect().width).toBe(history.getBoundingClientRect().width);
    const model = page.getByRole("textbox", { name: "Local Git model" }).element();
    expect(model.getBoundingClientRect().right).toBeLessThanOrEqual(
      main.getBoundingClientRect().right,
    );
    const search = page.getByPlaceholder("Search findings, files, rules...");
    await search.fill("empty result");
    const searchRect = search.element().getBoundingClientRect();
    expect(searchRect.right).toBeLessThanOrEqual(main.getBoundingClientRect().right);
  } finally {
    await view.unmount();
    updateAuditState(cwd, previous);
  }
});
