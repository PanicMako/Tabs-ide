import "../../index.css";
import "./GitToolV2.css";
import {
  ProjectId,
  type ReviewEvidenceList,
  type ReviewEvidenceWriteInput,
  type ReviewWorkflowActionInput,
  type ReviewWorkflowList,
} from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ReviewEvidencePanel } from "./ReviewEvidencePanel";
import { ReviewWorkflowPanel } from "./ReviewWorkflowPanel";

const ref = { projectId: ProjectId.make("project:review"), repository: "owner/repo", number: 4 };
const firstHead = "abc12340abcd0000000000000000000000000000";
const secondHead = "def56780abcd0000000000000000000000000000";
const at = "2026-11-25T08:00:00.000Z";
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

it("keeps long evidence filenames readable and their actions reachable in a narrow pane", async () => {
  const name = `browser-screenshot-${"capture".repeat(20)}.png`;
  const queryClient = client();
  const api = {
    pullRequests: {
      listReviewEvidence: async (): Promise<ReviewEvidenceList> => ({
        currentHeadSha: firstHead,
        items: [
          {
            id: "a4bd4da0-ba27-456a-a474-7446d629567d",
            headSha: firstHead,
            kind: "screenshot",
            name,
            createdAt: at,
          },
        ],
      }),
      readReviewEvidence: vi.fn(),
      removeReviewEvidence: vi.fn(),
      writeReviewEvidence: vi.fn(),
    },
  };
  const view = await render(
    <div style={{ width: 250 }}>
      <QueryClientProvider client={queryClient}>
        <ReviewEvidencePanel api={api} reference={ref} environmentId="host-a" />
      </QueryClientProvider>
    </div>,
  );
  try {
    const list = page.getByRole("list", { name: "Attached evidence" });
    const filename = list.getByText(name, { exact: true });
    await expect.element(filename).toBeVisible();
    const download = list.getByRole("button", { name: `Download ${name}` });
    const remove = list.getByRole("button", { name: `Remove ${name}` });
    expect(filename.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(120);
    expect(list.element().scrollWidth).toBeLessThanOrEqual(list.element().clientWidth);
    const filenameBounds = filename.element().getBoundingClientRect();
    expect(download.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      filenameBounds.bottom,
    );
    await expect.element(remove).toBeEnabled();
  } finally {
    await view.unmount();
    queryClient.clear();
  }
});

it("requires a fresh confirmation when the PR revision changes during evidence upload", async () => {
  let head = firstHead;
  let data: ReviewEvidenceList = { currentHeadSha: head, items: [] };
  const api = {
    pullRequests: {
      listReviewEvidence: async () => ({ ...data, currentHeadSha: head }),
      readReviewEvidence: async () => {
        throw new Error("Unexpected download");
      },
      removeReviewEvidence: async () => {
        throw new Error("Unexpected removal");
      },
      writeReviewEvidence: async (input: ReviewEvidenceWriteInput) => {
        if (input.expectedHeadSha !== head) throw new Error("The pull request moved.");
        expect(atob(input.base64)).toEqual("test suite passed\n");
        data = {
          currentHeadSha: head,
          items: [
            { id: input.id, headSha: head, kind: input.kind, name: input.name, createdAt: at },
          ],
        };
        return data;
      },
    },
  };
  const queryClient = client();
  const view = await render(
    <QueryClientProvider client={queryClient}>
      <ReviewEvidencePanel
        api={api}
        reference={ref}
        environmentId="host-a"
        captureBrowser={async () => document.createElement("canvas").toDataURL("image/jpeg")}
      />
    </QueryClientProvider>,
  );
  const upload = () => {
    const files = new DataTransfer();
    files.items.add(new File(["test suite passed\n"], "checks.txt", { type: "text/plain" }));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  await expect.element(page.getByText(firstHead.slice(0, 12))).toBeVisible();
  await page.getByRole("button", { name: "Capture browser preview" }).click();
  await expect.element(page.getByRole("heading", { name: "Review attachment" })).toHaveFocus();
  await expect.element(page.getByRole("img", { name: "Evidence preview" })).toBeVisible();
  await expect.element(page.getByText("No evidence attached yet.")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect
    .element(page.getByRole("button", { name: "Choose screenshot or test log" }))
    .toHaveFocus();
  expect(data.items).toHaveLength(0);

  upload();
  const attach = page.getByRole("button", { name: "Attach to revision" });
  await expect.element(attach).toBeEnabled();
  head = secondHead;
  await attach.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("The pull request moved.");
  await expect.element(attach).toBeDisabled();
  expect(data.items).toHaveLength(0);

  upload();
  await expect.element(attach).toBeEnabled();
  await attach.click();
  await expect.element(page.getByText("checks.txt")).toBeVisible();
  expect(data.items[0]?.headSha).toBe(secondHead);

  head = firstHead;
  await queryClient.invalidateQueries({ queryKey: ["review-evidence", "host-a", ref] });
  await expect.element(page.getByText(/earlier revision/i)).toBeVisible();
  await view.unmount();

  const otherApi = {
    pullRequests: {
      ...api.pullRequests,
      listReviewEvidence: async () => ({ currentHeadSha: firstHead, items: [] }),
    },
  };
  await render(
    <QueryClientProvider client={queryClient}>
      <ReviewEvidencePanel api={otherApi} reference={ref} environmentId="host-b" />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("No evidence attached yet.")).toBeVisible();
  await expect.element(page.getByText("checks.txt")).not.toBeInTheDocument();
});

it("previews dropped and pasted evidence before attaching it to the revision", async () => {
  let data: ReviewEvidenceList = { currentHeadSha: firstHead, items: [] };
  const writeReviewEvidence = vi.fn(async (input: ReviewEvidenceWriteInput) => {
    const { id, kind, name } = input;
    data = {
      ...data,
      items: [...data.items, { id, kind, name, headSha: firstHead, createdAt: at }],
    };
    return data;
  });
  const api = {
    pullRequests: {
      listReviewEvidence: async () => data,
      readReviewEvidence: vi.fn(),
      removeReviewEvidence: vi.fn(),
      writeReviewEvidence,
    },
  };
  await render(
    <QueryClientProvider client={client()}>
      <ReviewEvidencePanel api={api} reference={ref} environmentId="host-a" />
    </QueryClientProvider>,
  );

  await expect.element(page.getByText(firstHead.slice(0, 12))).toBeVisible();
  const intake = page.getByRole("group", { name: "Add review evidence" });
  const fireDragEvent = (type: string, dataTransfer: DataTransfer) =>
    intake
      .element()
      .dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
  const attach = page.getByRole("button", { name: "Attach to revision" });

  const files = new DataTransfer();
  files.items.add(new File(["unsupported"], "video.webm", { type: "video/webm" }));
  expect(fireDragEvent("dragover", files)).toBe(false);
  await expect.element(intake.getByText("Release to preview attachment")).toBeVisible();
  fireDragEvent("dragleave", files);
  await expect.element(intake.getByText("Drag and drop evidence here")).toBeVisible();
  expect(fireDragEvent("drop", files)).toBe(false);
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Choose a PNG screenshot or a plain-text test log.");
  await expect.element(attach).not.toBeInTheDocument();

  files.items.clear();
  files.items.add(new File(["checks passed\n"], "checks.log", { type: "text/plain" }));
  files.items.add(new File(["extra"], "extra.log", { type: "text/plain" }));
  fireDragEvent("drop", files);
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Choose one attachment at a time.");

  files.items.remove(1);
  fireDragEvent("drop", files);
  await expect.element(page.getByRole("heading", { name: "Review attachment" })).toHaveFocus();
  await expect.element(page.getByText("checks.log")).toBeVisible();
  expect(writeReviewEvidence).not.toHaveBeenCalled();
  await attach.click();
  await expect
    .element(page.getByRole("list", { name: "Attached evidence" }).getByText("checks.log"))
    .toBeVisible();
  expect(writeReviewEvidence).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "test-log",
      base64: btoa("checks passed\n"),
      expectedHeadSha: firstHead,
    }),
  );

  const paste = async (clipboardData: DataTransfer) => {
    await intake.click({ position: { x: 8, y: 8 } });
    await expect.element(intake).toHaveFocus();
    return intake
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
  };
  const clipboard = new DataTransfer();
  const blob = await (await fetch(document.createElement("canvas").toDataURL("image/png"))).blob();
  clipboard.items.add(new File([blob], "screenshot.png", { type: "image/png" }));
  expect(await paste(clipboard)).toBe(false);
  await expect.element(page.getByRole("img", { name: "Evidence preview" })).toBeVisible();
  expect(writeReviewEvidence).toHaveBeenCalledTimes(1);
  await page.getByRole("button", { name: "Cancel" }).click();

  clipboard.items.clear();
  clipboard.setData("text/plain", "pasted test output\n");
  expect(await paste(clipboard)).toBe(false);
  await expect.element(page.getByText("pasted-test-log.txt")).toBeVisible();
  expect(writeReviewEvidence).toHaveBeenCalledTimes(1);
});

it("reopens a paused review in a separate client and records an explicit approval", async () => {
  let data: ReviewWorkflowList = { currentHeadSha: firstHead, runs: [] };
  const makeApi = () => ({
    pullRequests: {
      listReviewWorkflow: async () => data,
      advanceReviewWorkflow: async ({ action }: ReviewWorkflowActionInput) => {
        if (action._tag === "start") {
          expect(action.headSha).toBe(firstHead);
          data = {
            ...data,
            runs: [
              {
                ...action,
                createdAt: at,
                status: "active",
                version: 0,
                nextStep: 0,
                activity: [],
              },
            ],
          };
          return data;
        }
        const run = data.runs[0]!;
        expect(action.version).toBe(run.version);
        expect(action.id).toBe(run.id);
        const status = action.action === "pause" ? "paused" : "active";
        const nextStep =
          run.nextStep + Number(["complete-step", "approve"].includes(action.action));
        data = {
          ...data,
          runs: [
            {
              ...run,
              nextStep,
              version: run.version + 1,
              status: nextStep === run.steps.length ? "completed" : status,
              activity: [
                ...run.activity,
                { at, action: action.action, step: run.nextStep, note: action.note },
              ],
            },
          ],
        };
        return data;
      },
    },
  });

  const openClient = () =>
    render(
      <QueryClientProvider client={client()}>
        <ReviewWorkflowPanel api={makeApi()} reference={ref} environmentId="host-a" />
      </QueryClientProvider>,
    );
  const desktop = await openClient();
  await page.getByRole("button", { name: "New workflow" }).click();
  await page.getByRole("button", { name: "Start at abc12340" }).click();
  await page.getByRole("button", { name: "Complete step" }).click();
  await page.getByRole("button", { name: "Pause workflow" }).click();
  await expect.element(page.getByText(/Review and verify.*Paused/)).toBeVisible();
  await desktop.unmount();

  await openClient();
  await page.getByRole("button", { name: "Resume workflow" }).click();
  await page.getByRole("button", { name: "Complete step" }).click();
  await page.getByLabelText("Decision or verification notes").fill("All acceptance checks passed.");
  await page.getByRole("button", { name: "Approve step" }).click();
  await expect.element(page.getByText(/Review and verify.*Completed/)).toBeVisible();
  await page.getByText("Activity", { exact: true }).click();
  await expect.element(page.getByText("All acceptance checks passed.")).toBeVisible();
  expect(data.runs[0]?.activity.map((entry) => entry.action)).toEqual([
    "complete-step",
    "pause",
    "resume",
    "complete-step",
    "approve",
  ]);
});
