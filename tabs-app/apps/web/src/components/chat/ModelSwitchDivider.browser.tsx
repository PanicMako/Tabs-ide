import "../../index.css";
import { MessageId, ProviderInstanceId } from "@tabs/contracts";
import { createModelCapabilities } from "@tabs/shared/model";
import { page } from "vitest/browser";
import { expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { MessagesTimeline } from "./MessagesTimeline";
import { ModelSwitchDivider } from "./ModelSwitchDivider";

const providers = ["Personal", "Work"].map((displayName) =>
  makeTestServerProvider({
    instanceId: "codex_" + displayName.toLowerCase(),
    driver: "codex",
    displayName,
    models: [
      {
        slug: "gpt",
        name: "GPT",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [] }),
      },
    ],
  }),
);
const from = { instanceId: ProviderInstanceId.make("codex_personal"), model: "gpt" };
const to = { instanceId: ProviderInstanceId.make("codex_work"), model: "gpt" };
const at = "2026-12-20T01:00:00.000Z";
const common = { createdAt: at, streaming: false };

it("anchors one divider to the triggering prompt and keeps earlier headers on their account", async () => {
  const { container } = await render(
    <MessagesTimeline
      hasMessages
      isWorking={false}
      activeTurnInProgress={false}
      activeTurnStartedAt={null}
      scrollContainer={null}
      providers={providers}
      providerInstanceId="other"
      timelineEntries={[
        {
          id: "a",
          kind: "message",
          createdAt: at,
          message: {
            ...common,
            id: MessageId.make("a"),
            role: "assistant",
            text: "Before",
            modelSelection: from,
          },
        },
        {
          id: "u",
          kind: "message",
          createdAt: at,
          message: {
            ...common,
            id: MessageId.make("u"),
            role: "user",
            text: "Go",
            modelSwitch: { from, to },
            contextHandoff: true,
          },
        },
        {
          id: "b",
          kind: "message",
          createdAt: at,
          message: {
            ...common,
            id: MessageId.make("b"),
            role: "assistant",
            text: "After",
            modelSelection: to,
          },
        },
      ]}
      completionDividerBeforeEntryId={null}
      completionSummary={null}
      turnDiffSummaryByAssistantMessageId={new Map()}
      nowIso={at}
      expandedWorkGroups={{}}
      onToggleWorkGroup={() => {}}
      onOpenTurnDiff={() => {}}
      revertTurnCountByUserMessageId={new Map()}
      onRevertUserMessage={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      markdownCwd={undefined}
      resolvedTheme="dark"
      timestampFormat="12-hour"
      workspaceRoot={undefined}
      latestTaskDescription={null}
    />,
  );
  const divider = page.getByRole("separator", { name: "Switched from Personal to Work" });
  await expect.element(divider).toBeVisible();
  expect(divider.element().getAttribute("title")).toContain("Conversation context carried over");
  expect(container.querySelectorAll("[data-model-switch]")).toHaveLength(1);
  expect(
    [...container.querySelectorAll("[data-assistant-provider]")].map((element) => [
      element.textContent,
      element.getAttribute("title"),
    ]),
  ).toEqual([
    ["Personal", "Personal · GPT"],
    ["Work", "Work · GPT"],
  ]);
});

it("keeps effort, model, and fresh session boundaries clear without displaying service-only changes", async () => {
  const effort = (value: string) => ({ ...from, options: [{ id: "effort", value }] });
  const { container } = await render(
    <div style={{ width: 220 }}>
      <ModelSwitchDivider
        providers={providers}
        message={{ modelSwitch: { from: effort("Medium"), to: effort("High") } }}
      />
      <ModelSwitchDivider
        providers={providers}
        message={{ modelSwitch: { from, to: { ...from, model: "Mini" } }, freshContext: true }}
      />
      <ModelSwitchDivider
        providers={providers}
        message={{
          modelSwitch: { from, to: { ...from, options: [{ id: "serviceTier", value: "fast" }] } },
        }}
      />
    </div>,
  );
  await expect.element(page.getByText("Effort changed from Medium to High")).toBeVisible();
  await expect
    .element(page.getByText("Fresh session started · Switched from GPT to Mini"))
    .toBeVisible();
  expect(container.querySelectorAll("[data-model-switch]")).toHaveLength(2);
  expect(container.firstElementChild!.scrollWidth).toBeLessThanOrEqual(220);
});
