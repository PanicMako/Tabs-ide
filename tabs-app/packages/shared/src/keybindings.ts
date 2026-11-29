/**
 * Keybindings - pure parsing/encoding helpers shared by the server runtime and
 * the web settings UI.
 *
 * Keep this module free of Node and Effect-runtime dependencies so the browser
 * bundle can import it. The server re-exports these helpers and layers its
 * Effect/Schema persistence on top.
 *
 * @module @tabs/shared/keybindings
 */
import {
  type DesktopBrowserShortcutCommand,
  type KeybindingCommand,
  type KeybindingRule,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  MAX_WHEN_EXPRESSION_DEPTH,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
} from "@tabs/contracts";

type WhenToken =
  | { type: "identifier"; value: string }
  | { type: "not" }
  | { type: "and" }
  | { type: "or" }
  | { type: "lparen" }
  | { type: "rparen" };

export const DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus" },
  { key: "mod+p", command: "commandPalette.toggle" },
  { key: "mod+alt+shift+p", command: "filePicker.toggle", when: "!terminalFocus" },
  { key: "mod+alt+shift+f", command: "projectSearch.toggle", when: "!terminalFocus" },
  { key: "mod+,", command: "window.settings" },
  { key: "mod+shift+w", command: "window.close" },
  { key: "mod+r", command: "window.reload" },
  { key: "mod+shift+r", command: "window.reload" },
  { key: "mod+alt+i", command: "window.devtools" },
  { key: "f11", command: "window.fullscreen" },
  { key: "mod+=", command: "zoom.in" },
  { key: "mod+-", command: "zoom.out" },
  { key: "mod+0", command: "zoom.reset" },
  { key: "ctrl+tab", command: "tab.next" },
  { key: "ctrl+shift+tab", command: "tab.prev" },
  { key: "mod+shift+]", command: "tab.next" },
  { key: "mod+shift+[", command: "tab.prev" },
  { key: "]", command: "git.nextFile" },
  { key: "[", command: "git.prevFile" },
  { key: "s", command: "git.stageFile" },
  { key: "u", command: "git.unstageFile" },
  // Cmd+Shift+Space is reserved by Siri on newer macOS versions.
  { key: "mod+alt+k", command: "quickActions.toggle" },
  { key: "mod+alt+shift+y", command: "agent.takeOver" },
  { key: "mod+alt+shift+x", command: "agent.stopAll" },
  { key: "mod+u", command: "usage.open", when: "!terminalFocus" },
  { key: "mod+alt+u", command: "usage.open" },
  { key: "mod+alt+l", command: "usage.limits" },
  { key: "mod+alt+shift+c", command: "usage.cost" },
  { key: "mod+alt+shift+t", command: "usage.tokens" },
  { key: "mod+alt+shift+d", command: "usage.period.day" },
  { key: "mod+alt+shift+w", command: "usage.period.week" },
  { key: "mod+alt+shift+m", command: "usage.period.month" },
  { key: "mod+shift+t", command: "view.reopenClosed", when: "shellChromeFocus" },
  { key: "f6", command: "workspace.focusNext" },
  { key: "shift+f6", command: "workspace.focusPrevious" },
  { key: "mod+f6", command: "workspace.focusNext", when: "shellChromeFocus" },
  { key: "mod+shift+f6", command: "workspace.focusPrevious", when: "shellChromeFocus" },
  {
    key: "mod+b",
    command: "sidebar.toggle",
    when: "!editableFocus && !terminalFocus && shellChromeFocus",
  },
  { key: "mod+[", command: "navigation.back", when: "!terminalFocus" },
  { key: "mod+]", command: "navigation.forward", when: "!terminalFocus" },
  { key: "mod+alt+pageup", command: "thread.previous", when: "!terminalFocus" },
  { key: "mod+alt+pagedown", command: "thread.next", when: "!terminalFocus" },
  { key: "mod+alt+shift+a", command: "appearance.cycle", when: "!terminalFocus" },
  { key: "mod+alt+t", command: "appearance.cycle" },
  { key: "mod+alt+a", command: "theme.select", when: "!terminalFocus" },
  { key: "mod+alt+y", command: "theme.select" },
  { key: "mod+alt+shift+t", command: "themeEditor.toggle", when: "!terminalFocus" },
  { key: "mod+alt+e", command: "themeEditor.toggle" },
  { key: "mod+alt+b", command: "rightPanel.toggle", when: "!terminalFocus" },
  { key: "mod+shift+b", command: "threadPanel.toggle", when: "!terminalFocus" },
  { key: "mod+alt+d", command: "threadPanel.toggle", when: "!terminalFocus" },
  { key: "mod+alt+shift+s", command: "snapshot.capture", when: "!terminalFocus" },
  { key: "mod+alt+w", command: "rightPanel.close", when: "!terminalFocus" },
  { key: "mod+t", command: "rightPanel.new", when: "rightPanelOpen && !terminalFocus" },
  { key: "mod+alt+n", command: "rightPanel.new", when: "!terminalFocus" },
  { key: "mod+alt+m", command: "rightPanel.toggleMaximized", when: "!terminalFocus" },
  { key: "alt+1", command: "workspace.basicMode" },
  { key: "alt+2", command: "workspace.advancedMode" },
  { key: "mod+j", command: "terminal.toggle" },
  { key: "mod+shift+j", command: "thread.toggleSurface", when: "!previewFocus" },
  { key: "mod+shift+j", command: "preview.toggle", when: "previewFocus" },
  { key: "mod+alt+shift+j", command: "preview.toggle", when: "!terminalFocus" },
  { key: "mod+r", command: "preview.refresh", when: "previewFocus" },
  { key: "mod+l", command: "preview.focusUrl", when: "previewFocus" },
  { key: "mod+=", command: "preview.zoomIn", when: "previewFocus" },
  { key: "mod++", command: "preview.zoomIn", when: "previewFocus" },
  { key: "mod+shift+=", command: "preview.zoomIn", when: "previewFocus" },
  { key: "mod+-", command: "preview.zoomOut", when: "previewFocus" },
  { key: "mod+0", command: "preview.resetZoom", when: "previewFocus" },
  { key: "mod+d", command: "terminal.split", when: "terminalFocus" },
  { key: "mod+shift+d", command: "terminal.splitVertical", when: "terminalFocus" },
  { key: "mod+n", command: "terminal.new", when: "terminalFocus" },
  { key: "mod+w", command: "terminal.close", when: "terminalFocus" },
  { key: "ctrl+alt+[", command: "terminal.previous", when: "terminalFocus && !isMac" },
  { key: "ctrl+alt+]", command: "terminal.next", when: "terminalFocus && !isMac" },
  { key: "cmd+shift+[", command: "terminal.previous", when: "terminalFocus && isMac" },
  { key: "cmd+shift+]", command: "terminal.next", when: "terminalFocus && isMac" },
  { key: "mod+d", command: "diff.toggle", when: "!terminalFocus" },
  { key: "mod+n", command: "chat.new", when: "!terminalFocus" },
  { key: "mod+alt+s", command: "composer.stash", when: "!terminalFocus" },
  { key: "mod+s", command: "composer.stash", when: "!terminalFocus" },
  { key: "mod+alt+enter", command: "composer.sendAndNewThread", when: "!terminalFocus" },
  { key: "mod+shift+enter", command: "composer.sendAlternate", when: "!terminalFocus" },
  { key: "mod+alt+shift+enter", command: "composer.sendBackground", when: "!terminalFocus" },
  { key: "mod+enter", command: "composer.sendAlternate", when: "composerFocus && turnRunning" },
  {
    key: "mod+enter",
    command: "composer.sendBackground",
    when: "composerFocus && draftThreadRoute",
  },
  {
    key: "mod+alt+enter",
    command: "composer.sendBackground",
    when: "composerFocus && draftThreadRoute",
  },
  { key: "alt+arrowup", command: "thread.editQueuedMessage", when: "composerFocus" },
  { key: "mod+shift+m", command: "modelPicker.toggle", when: "!terminalFocus" },
  { key: "mod+shift+e", command: "composer.effort", when: "!terminalFocus" },
  { key: "mod+alt+shift+e", command: "composer.effort", when: "!terminalFocus" },
  { key: "mod+alt+arrowup", command: "composer.increaseEffort", when: "!terminalFocus" },
  { key: "mod+alt+arrowdown", command: "composer.decreaseEffort", when: "!terminalFocus" },
  { key: "mod+shift+g", command: "composer.branch", when: "!terminalFocus" },
  { key: "mod+alt+g", command: "composer.branch", when: "!terminalFocus" },
  { key: "mod+shift+x", command: "composer.workspace", when: "!terminalFocus" },
  { key: "mod+alt+o", command: "composer.workspace", when: "!terminalFocus" },
  { key: "mod+alt+j", command: "composer.previousWorktree", when: "!terminalFocus" },
  { key: "mod+shift+h", command: "composer.host", when: "!terminalFocus" },
  { key: "mod+alt+h", command: "composer.host", when: "!terminalFocus" },
  { key: "mod+alt+f", command: "preview.find", when: "!terminalFocus" },
  { key: "mod+alt+shift+h", command: "composer.cycleHost", when: "!terminalFocus" },
  { key: "mod+shift+a", command: "composer.mode", when: "!terminalFocus" },
  { key: "mod+alt+p", command: "composer.mode", when: "!terminalFocus" },
  { key: "mod+shift+d", command: "composer.dictation", when: "!terminalFocus" },
  { key: "mod+shift+o", command: "chat.new", when: "!terminalFocus" },
  { key: "mod+shift+l", command: "chat.newLocal", when: "!terminalFocus" },
  { key: "mod+alt+shift+n", command: "chat.newWithoutProject", when: "!terminalFocus" },
  { key: "mod+f", command: "chat.find", when: "!terminalFocus && !previewFocus" },
  { key: "mod+f", command: "preview.find", when: "previewFocus" },
  { key: "mod+shift+f", command: "editor.openFavorite" },
  { key: "mod+shift+c", command: "thread.copyReference", when: "!terminalFocus" },
  { key: "mod+shift+k", command: "pullRequest.copyNumber", when: "!terminalFocus" },
  { key: "mod+alt+c", command: "pullRequest.copyNumber", when: "!terminalFocus" },
  { key: "mod+.", command: "thread.stop", when: "!terminalFocus" },
  { key: "mod+z", command: "thread.undo", when: "!terminalFocus" },
  { key: "mod+alt+q", command: "thread.editQueuedMessage", when: "!terminalFocus" },
  { key: "mod+alt+shift+q", command: "thread.steerQueuedMessage", when: "!terminalFocus" },
  { key: "mod+alt+r", command: "thread.regenerateTitle", when: "!terminalFocus" },
  { key: "mod+shift+s", command: "thread.settle", when: "!terminalFocus" },
  { key: "mod+shift+p", command: "thread.pin", when: "!terminalFocus" },
  { key: "mod+shift+n", command: "tab.new", when: "shellChromeFocus" },
  { key: "mod+w", command: "tab.close", when: "!terminalFocus && shellChromeFocus" },
  { key: "alt+1", command: "tab.jumpTo1", when: "shellChromeFocus" },
  { key: "alt+2", command: "tab.jumpTo2", when: "shellChromeFocus" },
  { key: "alt+3", command: "tab.jumpTo3", when: "shellChromeFocus" },
  { key: "alt+4", command: "tab.jumpTo4", when: "shellChromeFocus" },
  { key: "alt+5", command: "tab.jumpTo5", when: "shellChromeFocus" },
  { key: "alt+6", command: "tab.jumpTo6", when: "shellChromeFocus" },
  { key: "alt+7", command: "tab.jumpTo7", when: "shellChromeFocus" },
  { key: "alt+8", command: "tab.jumpTo8", when: "shellChromeFocus" },
  { key: "alt+9", command: "tab.jumpTo9", when: "shellChromeFocus" },
  { key: "mod+1", command: "tool.jumpTo1", when: "shellChromeFocus" },
  { key: "mod+2", command: "tool.jumpTo2", when: "shellChromeFocus" },
  { key: "mod+3", command: "tool.jumpTo3", when: "shellChromeFocus" },
  { key: "mod+4", command: "tool.jumpTo4", when: "shellChromeFocus" },
  { key: "mod+5", command: "tool.jumpTo5", when: "shellChromeFocus" },
  { key: "mod+6", command: "tool.jumpTo6", when: "shellChromeFocus" },
  { key: "mod+7", command: "tool.jumpTo7", when: "shellChromeFocus" },
  { key: "mod+8", command: "tool.jumpTo8", when: "shellChromeFocus" },
  { key: "mod+9", command: "tool.jumpTo9", when: "shellChromeFocus" },
  { key: "mod+alt+shift+q", command: "usage.period.quarter", when: "usagePageOpen" },
  { key: "c", command: "usage.cost", when: "usagePageOpen && !editableFocus" },
  { key: "l", command: "usage.limits", when: "usagePageOpen && !editableFocus" },
  { key: "t", command: "usage.tokens", when: "usagePageOpen && !editableFocus" },
  { key: "mod+shift+1", command: "usage.period.day", when: "usagePageOpen" },
  { key: "mod+shift+2", command: "usage.period.week", when: "usagePageOpen" },
  { key: "mod+shift+3", command: "usage.period.month", when: "usagePageOpen" },
  { key: "mod+shift+4", command: "usage.period.quarter", when: "usagePageOpen" },
  // Only while the model picker is open: the picker passes `modelPickerOpen`, nothing else does.
  { key: "mod+shift+arrowdown", command: "modelPicker.nextProvider", when: "modelPickerOpen" },
  { key: "mod+shift+arrowup", command: "modelPicker.previousProvider", when: "modelPickerOpen" },
  { key: "mod+]", command: "modelPicker.nextProvider", when: "modelPickerOpen" },
  { key: "mod+[", command: "modelPicker.previousProvider", when: "modelPickerOpen" },
  { key: "mod+1", command: "modelPicker.jump.1", when: "modelPickerOpen" },
  { key: "mod+2", command: "modelPicker.jump.2", when: "modelPickerOpen" },
  { key: "mod+3", command: "modelPicker.jump.3", when: "modelPickerOpen" },
  { key: "mod+4", command: "modelPicker.jump.4", when: "modelPickerOpen" },
  { key: "mod+5", command: "modelPicker.jump.5", when: "modelPickerOpen" },
  { key: "mod+6", command: "modelPicker.jump.6", when: "modelPickerOpen" },
  { key: "mod+7", command: "modelPicker.jump.7", when: "modelPickerOpen" },
  { key: "mod+8", command: "modelPicker.jump.8", when: "modelPickerOpen" },
  { key: "mod+9", command: "modelPicker.jump.9", when: "modelPickerOpen" },
];

function normalizeKeyToken(token: string): string {
  if (token === "space") return " ";
  if (token === "esc") return "escape";
  return token;
}

export function parseKeybindingShortcut(value: string): KeybindingShortcut | null {
  const rawTokens = value
    .toLowerCase()
    .split("+")
    .map((token) => token.trim());
  const tokens = [...rawTokens];
  let trailingEmptyCount = 0;
  while (tokens[tokens.length - 1] === "") {
    trailingEmptyCount += 1;
    tokens.pop();
  }
  if (trailingEmptyCount > 0) {
    tokens.push("+");
  }
  if (tokens.some((token) => token.length === 0)) {
    return null;
  }
  if (tokens.length === 0) return null;

  let key: string | null = null;
  let metaKey = false;
  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;
  let modKey = false;

  for (const token of tokens) {
    switch (token) {
      case "cmd":
      case "meta":
        metaKey = true;
        break;
      case "ctrl":
      case "control":
        ctrlKey = true;
        break;
      case "shift":
        shiftKey = true;
        break;
      case "alt":
      case "option":
        altKey = true;
        break;
      case "mod":
        modKey = true;
        break;
      default: {
        if (key !== null) return null;
        key = normalizeKeyToken(token);
      }
    }
  }

  if (key === null) return null;
  return {
    key,
    metaKey,
    ctrlKey,
    shiftKey,
    altKey,
    modKey,
  };
}

function tokenizeWhenExpression(expression: string): WhenToken[] | null {
  const tokens: WhenToken[] = [];
  let index = 0;

  while (index < expression.length) {
    const current = expression[index];
    if (!current) break;

    if (/\s/.test(current)) {
      index += 1;
      continue;
    }
    if (expression.startsWith("&&", index)) {
      tokens.push({ type: "and" });
      index += 2;
      continue;
    }
    if (expression.startsWith("||", index)) {
      tokens.push({ type: "or" });
      index += 2;
      continue;
    }
    if (current === "!") {
      tokens.push({ type: "not" });
      index += 1;
      continue;
    }
    if (current === "(") {
      tokens.push({ type: "lparen" });
      index += 1;
      continue;
    }
    if (current === ")") {
      tokens.push({ type: "rparen" });
      index += 1;
      continue;
    }

    const identifier = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(expression.slice(index));
    if (!identifier) {
      return null;
    }
    tokens.push({ type: "identifier", value: identifier[0] });
    index += identifier[0].length;
  }

  return tokens;
}

export function parseKeybindingWhenExpression(expression: string): KeybindingWhenNode | null {
  const tokens = tokenizeWhenExpression(expression);
  if (!tokens || tokens.length === 0) return null;
  let index = 0;

  const parsePrimary = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH) {
      return null;
    }
    const token = tokens[index];
    if (!token) return null;

    if (token.type === "identifier") {
      index += 1;
      return { type: "identifier", name: token.value };
    }

    if (token.type === "lparen") {
      index += 1;
      const expressionNode = parseOr(depth + 1);
      const closeToken = tokens[index];
      if (!expressionNode || !closeToken || closeToken.type !== "rparen") {
        return null;
      }
      index += 1;
      return expressionNode;
    }

    return null;
  };

  const parseUnary = (depth: number): KeybindingWhenNode | null => {
    let notCount = 0;
    while (tokens[index]?.type === "not") {
      index += 1;
      notCount += 1;
      if (notCount > MAX_WHEN_EXPRESSION_DEPTH) {
        return null;
      }
    }

    let node = parsePrimary(depth);
    if (!node) return null;

    while (notCount > 0) {
      node = { type: "not", node };
      notCount -= 1;
    }

    return node;
  };

  const parseAnd = (depth: number): KeybindingWhenNode | null => {
    let left = parseUnary(depth);
    if (!left) return null;

    while (tokens[index]?.type === "and") {
      index += 1;
      const right = parseUnary(depth);
      if (!right) return null;
      left = { type: "and", left, right };
    }

    return left;
  };

  const parseOr = (depth: number): KeybindingWhenNode | null => {
    let left = parseAnd(depth);
    if (!left) return null;

    while (tokens[index]?.type === "or") {
      index += 1;
      const right = parseAnd(depth);
      if (!right) return null;
      left = { type: "or", left, right };
    }

    return left;
  };

  const ast = parseOr(0);
  if (!ast || index !== tokens.length) return null;
  return ast;
}

export function compileResolvedKeybindingRule(rule: KeybindingRule): ResolvedKeybindingRule | null {
  const shortcut = parseKeybindingShortcut(rule.key);
  if (!shortcut) return null;

  if (rule.when !== undefined) {
    const whenAst = parseKeybindingWhenExpression(rule.when);
    if (!whenAst) return null;
    return {
      command: rule.command,
      shortcut,
      whenAst,
    };
  }

  return {
    command: rule.command,
    shortcut,
  };
}

export function encodeShortcut(shortcut: KeybindingShortcut): string | null {
  const modifiers: string[] = [];
  if (shortcut.modKey) modifiers.push("mod");
  if (shortcut.metaKey) modifiers.push("meta");
  if (shortcut.ctrlKey) modifiers.push("ctrl");
  if (shortcut.altKey) modifiers.push("alt");
  if (shortcut.shiftKey) modifiers.push("shift");
  if (!shortcut.key) return null;
  if (shortcut.key !== "+" && shortcut.key.includes("+")) return null;
  const key = shortcut.key === " " ? "space" : shortcut.key;
  return [...modifiers, key].join("+");
}

export function encodeWhenAst(node: KeybindingWhenNode): string {
  switch (node.type) {
    case "identifier":
      return node.name;
    case "not":
      return `!(${encodeWhenAst(node.node)})`;
    case "and":
      return `(${encodeWhenAst(node.left)} && ${encodeWhenAst(node.right)})`;
    case "or":
      return `(${encodeWhenAst(node.left)} || ${encodeWhenAst(node.right)})`;
  }
}

/**
 * The built-in keybindings compiled to their resolved (parsed) form. Used by
 * the settings UI to classify Default vs Custom rows and to reset a binding.
 */
export const DEFAULT_RESOLVED_KEYBINDINGS: ReadonlyArray<ResolvedKeybindingRule> =
  DEFAULT_KEYBINDINGS.flatMap((rule) => {
    const resolved = compileResolvedKeybindingRule(rule);
    return resolved ? [resolved] : [];
  });

export interface ShortcutEventLike {
  type?: string;
  code?: string;
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface ShortcutModifierStateLike {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export const EVENT_CODE_SHORTCUT_KEYS: Readonly<Record<string, string>> = {
  Backquote: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Digit0: "0",
  Digit1: "1",
  Digit2: "2",
  Digit3: "3",
  Digit4: "4",
  Digit5: "5",
  Digit6: "6",
  Digit7: "7",
  Digit8: "8",
  Digit9: "9",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/",
};

export function normalizeEventKey(key: string): string {
  const normalized = key.toLowerCase();
  if (normalized === "esc") return "escape";
  return normalized;
}

export function shortcutKeyFromEvent(event: Pick<ShortcutEventLike, "key" | "code">): string {
  const layoutKey = normalizeEventKey(event.key);
  if (/^[a-z]$/.test(layoutKey)) return layoutKey;
  const physicalKey = event.code ? EVENT_CODE_SHORTCUT_KEYS[event.code] : undefined;
  return physicalKey ?? layoutKey;
}

function resolveEventKeys(event: ShortcutEventLike): Set<string> {
  const layoutKey = normalizeEventKey(event.key);
  const keys = new Set([layoutKey]);
  // The physical-position fallback exists for layouts that type non-Latin
  // letters (Cyrillic, Greek) and for Option-modified symbols on macOS.
  // When the layout already produces a Latin letter, match on it alone;
  // otherwise a remapped physical key triggers shortcuts for two different
  // letters at once and shadows system shortcuts on non-QWERTY layouts.
  const letterCode = event.code?.match(/^Key([A-Z])$/)?.[1];
  if (letterCode && !/^[a-z]$/.test(layoutKey)) {
    keys.add(letterCode.toLowerCase());
  }
  keys.add(shortcutKeyFromEvent(event));
  return keys;
}

export function matchesShortcutModifiers(
  event: ShortcutModifierStateLike,
  shortcut: KeybindingShortcut,
  platform: string,
): boolean {
  const useMetaForMod = /mac|iphone|ipad|ipod/i.test(platform);
  const expectedMeta = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const expectedCtrl = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  return (
    event.metaKey === expectedMeta &&
    event.ctrlKey === expectedCtrl &&
    event.shiftKey === shortcut.shiftKey &&
    event.altKey === shortcut.altKey
  );
}

export function matchesShortcut(
  event: ShortcutEventLike,
  shortcut: KeybindingShortcut,
  platform: string,
): boolean {
  if (!matchesShortcutModifiers(event, shortcut, platform)) return false;
  return resolveEventKeys(event).has(shortcut.key);
}

function evaluateWhenNode(
  node: KeybindingWhenNode,
  context: Readonly<Record<string, boolean | undefined>>,
): boolean {
  switch (node.type) {
    case "identifier":
      if (node.name === "true") return true;
      if (node.name === "false") return false;
      return Boolean(context[node.name]);
    case "not":
      return !evaluateWhenNode(node.node, context);
    case "and":
      return evaluateWhenNode(node.left, context) && evaluateWhenNode(node.right, context);
    case "or":
      return evaluateWhenNode(node.left, context) || evaluateWhenNode(node.right, context);
  }
}

export function matchesWhenClause(
  whenAst: KeybindingWhenNode | undefined,
  context: Readonly<Record<string, boolean | undefined>>,
): boolean {
  if (!whenAst) return true;
  return evaluateWhenNode(whenAst, context);
}

export function shortcutForContext(
  binding: ResolvedKeybindingRule,
  context: Readonly<Record<string, boolean | undefined>>,
): KeybindingShortcut {
  const shortcut = binding.shortcut;
  if (
    context.composerRequiresModifier &&
    (binding.command === "composer.sendAlternate" ||
      binding.command === "composer.sendBackground") &&
    shortcut.key === "enter" &&
    shortcut.modKey &&
    !shortcut.metaKey &&
    !shortcut.ctrlKey &&
    !shortcut.altKey &&
    !shortcut.shiftKey
  ) {
    return { ...shortcut, shiftKey: true };
  }
  return shortcut;
}

export function resolveShortcutCommand(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  platform: string,
  context: Readonly<Record<string, boolean | undefined>>,
): KeybindingCommand | null {
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (!binding) continue;
    if (!matchesWhenClause(binding.whenAst, context)) continue;
    if (!matchesShortcut(event, shortcutForContext(binding, context), platform)) continue;
    return binding.command;
  }
  return null;
}

export function isBrowserShortcutCommand(
  command: KeybindingCommand | null,
): command is DesktopBrowserShortcutCommand {
  return (
    command === "preview.focusUrl" ||
    command === "preview.refresh" ||
    command === "preview.zoomIn" ||
    command === "preview.zoomOut" ||
    command === "preview.resetZoom" ||
    command === "preview.find" ||
    command === "preview.toggle"
  );
}
