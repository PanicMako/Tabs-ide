import "../index.css";
import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type DesktopBrowserAnnotationEvent,
  type DesktopBrowserAnnotationResult,
  type DesktopBrowserAnnotationState,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../state/atomRegistry";
import { mockFieldDictation } from "../test/mockFieldDictation";
import { AssistantCitationCommentEditor } from "./chat/AssistantCitationCommentEditor";
import { DiffCommentAnnotation } from "./diffs/DiffCommentAnnotation";
import { BrowserAnnotationDraft } from "./BrowserAnnotationDraft";
import { PreviewAnnotationEditor } from "./PreviewAnnotationEditor";

vi.mock("../speech/browserVoiceInput", { spy: true });
vi.mock("../speech/primaryVoiceConnection", { spy: true });

it("adds a dictated diff comment from an initially blank field via the submit shortcut", async () => {
  const recording = mockFieldDictation();
  const onComment = vi.fn();
  const view = await render(
    <AppAtomRegistryProvider>
      <DiffCommentAnnotation
        kind="draft"
        text=""
        rangeLabel="12–13"
        onCancel={() => {}}
        onComment={onComment}
      />
    </AppAtomRegistryProvider>,
  );
  try {
    const textbox = page.getByRole("textbox", { name: "Comment on lines 12–13" });
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.element(textbox).toHaveAttribute("readonly");
    await textbox.click();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    expect(onComment).not.toHaveBeenCalled();
    recording.finish("Double-check this condition.");
    await expect.poll(() => onComment.mock.lastCall?.[0]).toBe("Double-check this condition.");
  } finally {
    await view.unmount();
    recording.restore();
  }
});

it("retains the existing citation text and waits to save-and-send its dictated comment", async () => {
  const recording = mockFieldDictation();
  const onSubmit = vi.fn(() => true);
  const onSubmitAndSend = vi.fn<(comment: string) => boolean>(() => true);
  const view = await render(
    <AppAtomRegistryProvider>
      <AssistantCitationCommentEditor
        citation={{
          version: 1,
          environmentId: EnvironmentId.make("local"),
          threadId: ThreadId.make("cited-thread"),
          messageId: MessageId.make("cited-message"),
          text: "Quoted text",
          comment: "Please expand.",
          start: 0,
          end: 11,
          prefix: "",
          suffix: "",
        }}
        onSubmit={onSubmit}
        onSubmitAndSend={onSubmitAndSend}
        onCancel={() => {}}
      />
    </AppAtomRegistryProvider>,
  );
  try {
    const textarea = page.getByRole("textbox", { name: "Comment on selected text" });
    const field = textarea.element() as HTMLTextAreaElement;
    field.setSelectionRange(field.value.length, field.value.length);
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.element(textarea).toHaveAttribute("readonly");
    await textarea.click();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    expect(onSubmitAndSend).not.toHaveBeenCalled();
    recording.finish("Include an example.");
    await expect
      .poll(() => onSubmitAndSend.mock.lastCall?.[0])
      .toBe("Please expand. Include an example.");
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    recording.restore();
  }
});

it("attaches a browser annotation only after its dictation completes", async () => {
  const recording = mockFieldDictation();
  const onAttach = vi.fn();
  const view = await render(
    <AppAtomRegistryProvider>
      <PreviewAnnotationEditor
        annotation={{
          id: "browser-annotation",
          pageTitle: "Preview",
          pageUrl: "https://example.test",
          comment: "",
          elements: [],
          regions: [],
          strokes: [],
          styleChanges: [],
          screenshot: null,
          createdAt: "2026-11-28T00:00:00Z",
        }}
        onCancel={() => {}}
        onAttach={onAttach}
      />
    </AppAtomRegistryProvider>,
  );
  try {
    const comment = page.getByRole("textbox", { name: "Comment", exact: true });
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.element(comment).toHaveAttribute("readonly");
    await page.getByRole("button", { name: "Attach to chat" }).click();
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    expect(onAttach).not.toHaveBeenCalled();
    recording.finish("Align the heading with the card.");
    await expect
      .poll(() => onAttach.mock.lastCall?.[0])
      .toMatchObject({
        id: "browser-annotation",
        comment: "Align the heading with the card.",
      });
  } finally {
    await view.unmount();
    recording.restore();
  }
});

it("keeps the guest comment and waits for dictation before attaching", async () => {
  const recording = mockFieldDictation();
  const onAttach = vi.fn();
  const previousBridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  let receive!: (event: DesktopBrowserAnnotationEvent) => void;
  let resolveOpen!: (result: DesktopBrowserAnnotationResult | null) => void;
  const update = vi.fn(async (_input: DesktopBrowserAnnotationState) => {});
  const complete = vi.fn(async (input: { result: DesktopBrowserAnnotationResult | null }) => {
    resolveOpen(input.result);
  });
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      browserAnnotationEditor: {
        open: vi.fn(
          () =>
            new Promise<DesktopBrowserAnnotationResult | null>((resolve) => {
              resolveOpen = resolve;
            }),
        ),
        update,
        complete,
        onEvent(callback: typeof receive) {
          receive = callback;
          return () => {};
        },
      },
    },
  });
  const view = await render(
    <AppAtomRegistryProvider>
      <BrowserAnnotationDraft
        projectId="project"
        sessionId="browser"
        annotation={{
          id: "guest-annotation",
          pageTitle: "Preview",
          pageUrl: "https://example.test",
          comment: "",
          elements: [],
          regions: [],
          strokes: [],
          styleChanges: [],
          screenshot: null,
          createdAt: "2026-11-28T00:00:00Z",
        }}
        onCancel={() => {}}
        onAttach={onAttach}
      />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.poll(() => update.mock.lastCall?.[0].available).toBe(true);
    const guest = {
      annotationId: "guest-annotation",
      draft: { text: "Keep this.", start: 10, end: 10 },
    };
    receive({ ...guest, annotationId: "different-pick", action: "start" });
    expect(recording.transcribe).not.toHaveBeenCalled();
    receive({ ...guest, action: "focus" });
    receive({ ...guest, action: "start" });
    await expect.poll(() => update.mock.lastCall?.[0].phase).toBe("recording");
    receive({ ...guest, action: "attach" });
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    expect(onAttach).not.toHaveBeenCalled();
    recording.finish("Align the heading.");
    await expect
      .poll(() => onAttach.mock.lastCall?.[0])
      .toMatchObject({
        id: "guest-annotation",
        comment: "Keep this. Align the heading.",
      });
    expect(update.mock.calls.find(([state]) => state.draft !== undefined)?.[0].draft?.text).toBe(
      "Keep this. Align the heading.",
    );
  } finally {
    await view.unmount();
    if (previousBridge) Object.defineProperty(window, "desktopBridge", previousBridge);
    else Reflect.deleteProperty(window, "desktopBridge");
    recording.restore();
  }
});
