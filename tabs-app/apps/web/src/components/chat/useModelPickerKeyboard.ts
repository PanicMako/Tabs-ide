import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { modelPickerJumpIndexFromCommand, resolveShortcutCommand } from "~/keybindings";
import { MODEL_PICKER_SHORTCUT_CONTEXT, stepProviderTab } from "~/lib/modelPickerNav";
import { useKeybindings } from "~/state/settings";
import type { ProviderPickerKind } from "../../session-logic";

type Position = "vertical" | "horizontal";

/** Keep navigation inside the open picker's own window. The result elements
 * follow the rendered order, including grouped pins and folded variants. */
export function useModelPickerKeyboard(options: {
  rail: Position;
  account: ProviderPickerKind | "pinned";
  accounts: ReadonlyArray<ProviderPickerKind>;
  showAccount: (id: ProviderPickerKind) => void;
  query: string;
  openSearch: (initial: string) => void;
  close: () => void;
  choose: (index: number, extend: boolean) => void;
}) {
  const keybindings = useKeybindings();
  return (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const root = event.currentTarget;
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    if (
      !target?.closest ||
      !root.contains(target) ||
      root.ownerDocument.querySelector("[data-command-palette]")
    )
      return;
    const consume = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const command = resolveShortcutCommand(event.nativeEvent, keybindings, {
      context: MODEL_PICKER_SHORTCUT_CONTEXT,
    });
    const jump = command === null ? null : modelPickerJumpIndexFromCommand(command);
    if (jump !== null) {
      consume();
      if (!event.repeat) options.choose(jump, false);
      return;
    }
    if (command === "modelPicker.nextProvider" || command === "modelPicker.previousProvider") {
      consume();
      if (event.repeat) return;
      const next = stepProviderTab(
        options.accounts,
        options.account,
        command === "modelPicker.nextProvider" ? 1 : -1,
      );
      if (next) {
        options.showAccount(next);
        const button = Array.from(
          root.querySelectorAll<HTMLButtonElement>("[data-picker-account]"),
        ).find((item) => item.dataset.pickerAccount === next);
        button?.focus({ preventScroll: true });
        button?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { key, shiftKey } = event;
    const input = root.querySelector<HTMLInputElement>("[data-picker-search]");
    const focus = (element?: HTMLElement | null) => {
      if (!element) return;
      consume();
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    const search = () => {
      if (input) focus(input);
      else {
        consume();
        options.openSearch("");
      }
    };
    const rail = () =>
      Array.from(root.querySelectorAll<HTMLButtonElement>("[data-picker-account]:not(:disabled)"));
    const currentAccount = () => {
      const buttons = rail();
      return (
        buttons.find((button) => button.matches('[aria-pressed="true"], [aria-selected="true"]')) ??
        buttons[0]
      );
    };
    const results = () =>
      Array.from(root.querySelectorAll<HTMLButtonElement>("[data-picker-result]"));
    if (key === "Escape") {
      consume();
      options.close();
      return;
    }
    if (target === input) {
      if ((key === "ArrowLeft" && !shiftKey && !options.query) || (key === "Tab" && shiftKey)) {
        focus(currentAccount());
      } else if (!shiftKey && (key === "ArrowDown" || key === "Tab")) {
        focus(results()[0]);
      } else if (!shiftKey && key === "ArrowUp") {
        focus(results().at(-1));
      } else if (key === "Enter") {
        consume();
        if (!event.repeat) options.choose(0, shiftKey);
      }
      return;
    }
    if (target.matches('[role="slider"], [role="radio"], [role="switch"]')) return;
    if (key.length === 1 && key.trim() && !event.repeat && !target.isContentEditable) {
      consume();
      options.openSearch(options.query + key);
      return;
    }
    if (shiftKey && key !== "Tab") return;
    if (target.hasAttribute("data-picker-account")) {
      const vertical = options.rail === "vertical";
      if (key === (vertical ? "ArrowRight" : "ArrowDown")) {
        search();
        return;
      }
      const previous = key === (vertical ? "ArrowUp" : "ArrowLeft");
      if (
        previous ||
        key === (vertical ? "ArrowDown" : "ArrowRight") ||
        key === "Home" ||
        key === "End"
      ) {
        const buttons = rail();
        const index = buttons.indexOf(target as HTMLButtonElement);
        const next =
          key === "Home"
            ? 0
            : key === "End"
              ? buttons.length - 1
              : (index + (previous ? -1 : 1) + buttons.length) % buttons.length;
        focus(buttons[next]);
      }
      return;
    }
    if (target.hasAttribute("data-picker-result")) {
      if (key === "ArrowLeft" || (key === "Tab" && shiftKey)) {
        search();
      } else if (key === "ArrowRight") {
        focus(target.closest("[data-picker-row]")?.querySelector<HTMLElement>('[role="slider"]'));
      } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(key)) {
        const items = results();
        const index = items.indexOf(target as HTMLButtonElement);
        if (key === "ArrowUp" && index === 0) return search();
        const next =
          key === "Home"
            ? 0
            : key === "End"
              ? items.length - 1
              : index + (key === "ArrowUp" ? -1 : 1);
        focus(items[Math.min(items.length - 1, next)]);
      }
    }
  };
}
