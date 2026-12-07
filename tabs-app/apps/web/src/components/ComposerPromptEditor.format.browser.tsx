import "../index.css";
import { createRef, useState, type ComponentProps, type Ref } from "react";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "./ComposerPromptEditor";

function Harness({
  initialValue = "",
  editorRef,
  onCommandKeyDown,
  pageScrollTarget,
  onValue,
}: {
  initialValue?: string;
  editorRef?: Ref<ComposerPromptEditorHandle>;
  onCommandKeyDown?: ComponentProps<typeof ComposerPromptEditor>["onCommandKeyDown"];
  pageScrollTarget?: HTMLElement;
  onValue: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [cursor, setCursor] = useState(0);
  return (
    <ComposerPromptEditor
      ref={editorRef}
      value={value}
      cursor={cursor}
      terminalContexts={[]}
      disabled={false}
      placeholder="Ask anything"
      onRemoveTerminalContext={() => {}}
      onPaste={() => {}}
      pageScrollTarget={pageScrollTarget}
      {...(onCommandKeyDown ? { onCommandKeyDown } : {})}
      onChange={(next, nextCursor) => {
        setValue(next);
        setCursor(nextCursor);
        onValue(next);
      }}
    />
  );
}

const mod = navigator.platform.includes("Mac") ? "Meta" : "Control";

it("wraps a selection in bold and unwraps it again with the keyboard", async () => {
  let latest = "";
  const view = await render(<Harness onValue={(value) => (latest = value)} />);
  try {
    const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
    editor.focus();
    await userEvent.keyboard("hello");
    await userEvent.keyboard(
      "{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
    );
    await userEvent.keyboard(`{${mod}>}b{/${mod}}`);
    await expect.poll(() => latest).toBe("**hello**");
    await userEvent.keyboard("{ArrowLeft}");
  } finally {
    await view.unmount();
  }
});

it("puts the caret between the markers when nothing is selected", async () => {
  let latest = "";
  const view = await render(<Harness onValue={(value) => (latest = value)} />);
  try {
    const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
    editor.focus();
    await userEvent.keyboard(`{${mod}>}e{/${mod}}`);
    await userEvent.keyboard("code");
    await expect.poll(() => latest).toBe("`code`");
  } finally {
    await view.unmount();
  }
});

it.each([
  ["bold", "b", "**"],
  ["italic", "i", "*"],
  ["inline code", "e", "`"],
])("leaves %s when the same shortcut is pressed again", async (_format, key, marker) => {
  let latest = "";
  const view = await render(<Harness onValue={(value) => (latest = value)} />);
  try {
    const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
    editor.focus();
    await userEvent.keyboard("ship it ");
    await userEvent.keyboard(`{${mod}>}${key}{/${mod}}`);
    await userEvent.keyboard("now");
    const formatted = `ship it ${marker}now${marker}`;
    await expect.poll(() => latest).toBe(formatted);

    await userEvent.keyboard(`{${mod}>}${key}{/${mod}}`);
    expect(latest).toBe(formatted);
    await userEvent.keyboard(" done");
    await expect.poll(() => latest).toBe(`${formatted} done`);
  } finally {
    await view.unmount();
  }
});

it("keeps chips and literal code in a restored draft when leaving italic", async () => {
  const initialValue = "@README.md `echo *literal*` then _now_";
  let latest = initialValue;
  const editorRef = createRef<ComposerPromptEditorHandle>();
  const view = await render(
    <Harness
      initialValue={initialValue}
      editorRef={editorRef}
      onValue={(value) => (latest = value)}
    />,
  );
  try {
    const chip = document.querySelector("[data-composer-mention-chip]");
    expect(chip).not.toBeNull();
    editorRef.current!.focusAtEnd();
    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard(`{${mod}>}i{/${mod}}`);
    expect(latest).toBe(initialValue);

    await userEvent.keyboard(" done");
    await expect.poll(() => latest).toBe(`${initialValue} done`);
    expect(document.querySelector("[data-composer-mention-chip]")).toBe(chip);
  } finally {
    await view.unmount();
  }
});

it.each([
  { input: "composition flag", init: { isComposing: true } },
  { input: "legacy IME key code", init: { keyCode: 229 } },
])("leaves Enter with a $input to the input method", async ({ init }) => {
  const onCommandKeyDown = vi.fn(() => true);
  const appKeyDown = vi.fn();
  const view = await render(<Harness onCommandKeyDown={onCommandKeyDown} onValue={() => {}} />);
  window.addEventListener("keydown", appKeyDown);
  try {
    const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
    editor.focus();
    const composingEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    editor.dispatchEvent(composingEnter);

    expect(onCommandKeyDown).not.toHaveBeenCalled();
    expect(appKeyDown).not.toHaveBeenCalled();
    expect(composingEnter.defaultPrevented).toBe(false);

    await userEvent.keyboard("{Enter}");
    expect(onCommandKeyDown).toHaveBeenCalledWith("Enter", expect.any(KeyboardEvent));
  } finally {
    window.removeEventListener("keydown", appKeyDown);
    await view.unmount();
  }
});

function makeScrollableTimeline() {
  const timeline = document.createElement("div");
  timeline.style.cssText = "height: 200px; overflow-y: auto";
  const content = document.createElement("div");
  content.style.height = "1000px";
  timeline.append(content);
  document.body.append(timeline);
  return timeline;
}

it("pages the timeline from the composer while keeping focus and the saved text", async () => {
  const timeline = makeScrollableTimeline();
  const onValue = vi.fn();
  const view = await render(
    <Harness initialValue="keep this draft" pageScrollTarget={timeline} onValue={onValue} />,
  );
  try {
    const editor = document.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
    editor.focus();
    timeline.scrollTop = 600;
    expect(editor.getAttribute("aria-keyshortcuts")).toContain("PageUp PageDown");

    await userEvent.keyboard("{PageUp}");
    expect(timeline.scrollTop).toBe(436);
    await userEvent.keyboard("{PageDown}");
    expect(timeline.scrollTop).toBe(600);
    expect(document.activeElement).toBe(editor);
    expect(editor.textContent).toBe("keep this draft");
    expect(onValue).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    timeline.remove();
  }
});

it("leaves Page Up and Down with the overflowing draft until its own scroll boundary", async () => {
  const timeline = makeScrollableTimeline();
  const view = await render(
    <Harness
      initialValue={Array.from({ length: 40 }, (_, index) => `draft line ${index}`).join("\n")}
      pageScrollTarget={timeline}
      onValue={() => {}}
    />,
  );
  try {
    const editor = document.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
    editor.focus();
    const maxEditorScroll = editor.scrollHeight - editor.clientHeight;
    expect(maxEditorScroll).toBeGreaterThan(200);
    timeline.scrollTop = 400;
    editor.scrollTop = maxEditorScroll / 2;

    await userEvent.keyboard("{PageUp}");
    expect(timeline.scrollTop).toBe(400);
    editor.scrollTop = 0;
    await userEvent.keyboard("{PageUp}");
    expect(timeline.scrollTop).toBe(236);

    editor.scrollTop = maxEditorScroll / 2;
    await userEvent.keyboard("{PageDown}");
    expect(timeline.scrollTop).toBe(236);
    editor.scrollTop = maxEditorScroll;
    await userEvent.keyboard("{PageDown}");
    expect(timeline.scrollTop).toBe(400);
  } finally {
    await view.unmount();
    timeline.remove();
  }
});

it("leaves modified and composing page keys alone", async () => {
  const timeline = makeScrollableTimeline();
  const view = await render(<Harness pageScrollTarget={timeline} onValue={() => {}} />);
  try {
    const editor = document.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
    editor.focus();
    timeline.scrollTop = 400;

    for (const modifiers of [
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      const event = new KeyboardEvent("keydown", {
        key: "PageUp",
        bubbles: true,
        cancelable: true,
        ...modifiers,
      });
      editor.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(timeline.scrollTop).toBe(400);
  } finally {
    await view.unmount();
    timeline.remove();
  }
});
