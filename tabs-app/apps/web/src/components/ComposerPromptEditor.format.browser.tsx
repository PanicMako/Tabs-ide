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
  onValue,
}: {
  initialValue?: string;
  editorRef?: Ref<ComposerPromptEditorHandle>;
  onCommandKeyDown?: ComponentProps<typeof ComposerPromptEditor>["onCommandKeyDown"];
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
