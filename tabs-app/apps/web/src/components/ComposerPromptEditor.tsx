import { LexicalComposer, type InitialConfigType } from "@lexical/react/LexicalComposer";
import { useSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import "./composerMarkdownPresentation.css";
import { formatSelection, markdownFormatForKey } from "~/lib/composerMarkdownFormat";
import { composerMarkdownBlockEdit } from "~/lib/composerMarkdownBlocks";
import {
  composerMarkdownCodeBlocks,
  composerMarkdownControls,
  composerMarkdownFormatEnd,
  composerMarkdownMarks,
  composerMarkdownStyleRuns,
  MANAGED_MARKDOWN_STYLE,
  type ComposerMarkdownStyleRun,
} from "~/lib/composerMarkdownPresentation";
import { createComposerCodeHighlighting } from "~/lib/composerCodeHighlighting";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import {
  $applyNodeReplacement,
  $createRangeSelection,
  $getSelection,
  $getNearestNodeFromDOMNode,
  $setSelection,
  $isElementNode,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_LEFT_COMMAND,
  KEY_ARROW_RIGHT_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  COMMAND_PRIORITY_HIGH,
  HISTORIC_TAG,
  HISTORY_MERGE_TAG,
  KEY_BACKSPACE_COMMAND,
  PASTE_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  SKIP_SCROLL_INTO_VIEW_TAG,
  SKIP_SELECTION_FOCUS_TAG,
  $getRoot,
  $getNodeByKey,
  DecoratorNode,
  type ElementNode,
  type LexicalNode,
  type SerializedLexicalNode,
  TextNode,
  type EditorConfig,
  type EditorState,
  type NodeKey,
  type SerializedTextNode,
  type Spread,
} from "lexical";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";

import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  expandCollapsedComposerCursor,
  isCollapsedCursorAdjacentToInlineToken,
} from "~/composer-logic";
import {
  splitPastedPromptIntoComposerSegments,
  splitPromptIntoComposerSegments,
} from "~/composer-editor-mentions";
import { formatComposerModelChipLabel } from "./chat/composerModelMentions";
import {
  INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
  type TerminalContextDraft,
} from "~/lib/terminalContext";
import { serializeComposerFileLink } from "@tabs/shared/composerTrigger";
import { isMarkdownCodeCaret } from "@tabs/shared/markdownCodeRanges";
import { cn } from "~/lib/utils";
import { BookOpenIcon } from "lucide-react";
import { basenameOfPath } from "~/vscode-icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  COMPOSER_INLINE_CHIP_CLASS_NAME,
  COMPOSER_INLINE_CHIP_DECORATOR_CLASS_NAME,
  COMPOSER_INLINE_CHIP_ICON_CLASS_NAME,
  COMPOSER_INLINE_CHIP_LABEL_CLASS_NAME,
} from "./composerInlineChip";
import { FILE_TAG_CHIP_CLASS_NAME, FileTagChipContent } from "./chat/FileTagChip";
import { BotIcon, MessageCircleIcon, MessageSquareIcon } from "lucide-react";
import { ComposerPendingTerminalContextChip } from "./chat/ComposerPendingTerminalContexts";
import { ComposerCodeLanguageSelect } from "./chat/ComposerCodeLanguageSelect";
import { Button } from "./ui/button";
import {
  buildComposerPromptHistoryEntries,
  stepComposerPromptHistory,
  type ComposerPromptHistoryMessage,
  type ComposerPromptHistoryPosition,
} from "./chat/composerPromptHistory";
import {
  $consumeComposerCitationCommentRequest,
  $createComposerCitationNode,
  ComposerCitationCommentContext,
  ComposerCitationNode,
  type ComposerCitationCommentRequest,
  type ComposerCitationCommentTarget,
} from "./ComposerCitationNode";

export type { ComposerPromptHistoryMessage };

const COMPOSER_EDITOR_HMR_KEY = `composer-editor-${Math.random().toString(36).slice(2)}`;

function resolvedThemeFromDocument(): "light" | "dark" {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

type SerializedComposerMentionNode = Spread<
  {
    path: string;
    source?: string;
    type: "composer-mention";
    version: 1;
  },
  SerializedLexicalNode
>;

type SerializedComposerTerminalContextNode = Spread<
  {
    context: TerminalContextDraft;
    type: "composer-terminal-context";
    version: 1;
  },
  SerializedLexicalNode
>;

type ComposerContextKind = "thread" | "review-comment" | "model" | "skill";
const composerContextPresentation = {
  thread: { Icon: MessageSquareIcon, label: "Conversation" },
  "review-comment": { Icon: MessageCircleIcon, label: "Review comment" },
  model: { Icon: BotIcon, label: "Model" },
  skill: { Icon: BookOpenIcon, label: "Skill" },
} satisfies Record<ComposerContextKind, { Icon: typeof BookOpenIcon; label: string }>;
type SerializedComposerContextNode = Spread<
  {
    title: string;
    source: string;
    kind?: ComposerContextKind;
    type: "composer-thread";
    version: 1;
  },
  SerializedLexicalNode
>;

const ComposerTerminalContextActionsContext = createContext<{
  onRemoveTerminalContext: (contextId: string) => void;
}>({
  onRemoveTerminalContext: () => {},
});

function ComposerMentionDecorator(props: { path: string }) {
  const theme = resolvedThemeFromDocument();
  // `@relay` addresses the notebook, not a file; it still serializes as the text `@relay`.
  if (props.path === "relay") {
    return (
      <span
        className={FILE_TAG_CHIP_CLASS_NAME}
        contentEditable={false}
        spellCheck={false}
        data-composer-mention-chip="true"
        data-composer-relay-chip="true"
      >
        <BookOpenIcon className={COMPOSER_INLINE_CHIP_ICON_CLASS_NAME} aria-hidden="true" />
        <span className={COMPOSER_INLINE_CHIP_LABEL_CLASS_NAME}>relay</span>
      </span>
    );
  }
  const chip = (
    <span
      className={FILE_TAG_CHIP_CLASS_NAME}
      contentEditable={false}
      spellCheck={false}
      data-composer-mention-chip="true"
    >
      <FileTagChipContent path={props.path} label={basenameOfPath(props.path)} theme={theme} />
    </span>
  );

  return (
    <Tooltip>
      <TooltipTrigger render={chip} />
      <TooltipPopup side="top" className="max-w-120 whitespace-normal leading-tight wrap-anywhere">
        {props.path}
      </TooltipPopup>
    </Tooltip>
  );
}

class ComposerMentionNode extends DecoratorNode<ReactElement> {
  __path: string;
  __source: string;

  static override getType(): string {
    return "composer-mention";
  }

  static override clone(node: ComposerMentionNode): ComposerMentionNode {
    return new ComposerMentionNode(node.__path, node.__source, node.__key);
  }

  static override importJSON(serializedNode: SerializedComposerMentionNode): ComposerMentionNode {
    return $createComposerMentionNode(serializedNode.path, serializedNode.source).updateFromJSON(
      serializedNode,
    );
  }

  constructor(path: string, source = serializeComposerFileLink(path), key?: NodeKey) {
    super(key);
    this.__path = path;
    this.__source = source;
  }

  override exportJSON(): SerializedComposerMentionNode {
    return {
      ...super.exportJSON(),
      path: this.__path,
      source: this.__source,
      type: "composer-mention",
      version: 1,
    };
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = COMPOSER_INLINE_CHIP_DECORATOR_CLASS_NAME;
    return dom;
  }

  override updateDOM(): false {
    return false;
  }

  override getTextContent(): string {
    return this.__source;
  }

  override isInline(): true {
    return true;
  }

  override decorate(): ReactElement {
    return <ComposerMentionDecorator path={this.__path} />;
  }
}

function $createComposerMentionNode(path: string, source?: string): ComposerMentionNode {
  return $applyNodeReplacement(new ComposerMentionNode(path, source));
}

class ComposerContextNode extends DecoratorNode<ReactElement> {
  __kind: ComposerContextKind;
  __title: string;
  __source: string;

  static override getType(): string {
    return "composer-thread";
  }

  static override clone(node: ComposerContextNode): ComposerContextNode {
    return new ComposerContextNode(node.__kind, node.__title, node.__source, node.__key);
  }

  static override importJSON(node: SerializedComposerContextNode): ComposerContextNode {
    return $createComposerContextNode(
      node.kind ?? "thread",
      node.title,
      node.source,
    ).updateFromJSON(node);
  }

  constructor(kind: ComposerContextKind, title: string, source: string, key?: NodeKey) {
    super(key);
    this.__kind = kind;
    this.__title = title;
    this.__source = source;
  }

  override exportJSON(): SerializedComposerContextNode {
    return {
      ...super.exportJSON(),
      title: this.__title,
      source: this.__source,
      kind: this.__kind,
      type: "composer-thread",
      version: 1,
    };
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = COMPOSER_INLINE_CHIP_DECORATOR_CLASS_NAME;
    return dom;
  }

  override updateDOM(): false {
    return false;
  }

  override getTextContent(): string {
    return this.__source;
  }

  override isInline(): true {
    return true;
  }

  override decorate(): ReactElement {
    const isThread = this.__kind === "thread";
    const isModel = this.__kind === "model";
    const { Icon, label } = composerContextPresentation[this.__kind];
    return (
      <span
        className={COMPOSER_INLINE_CHIP_CLASS_NAME}
        contentEditable={false}
        spellCheck={false}
        data-composer-thread-chip={isThread || undefined}
        data-composer-model-chip={isModel || undefined}
        data-composer-review-comment-chip={this.__kind === "review-comment" || undefined}
        aria-label={`${label}: ${this.__title}`}
        title={isModel ? this.__source : this.__title}
      >
        <Icon aria-hidden="true" className={COMPOSER_INLINE_CHIP_ICON_CLASS_NAME} />
        <span className={COMPOSER_INLINE_CHIP_LABEL_CLASS_NAME}>{this.__title}</span>
      </span>
    );
  }
}

function $createComposerContextNode(
  kind: ComposerContextKind,
  title: string,
  source: string,
): ComposerContextNode {
  return $applyNodeReplacement(new ComposerContextNode(kind, title, source));
}

function ComposerTerminalContextDecorator(props: { context: TerminalContextDraft }) {
  return <ComposerPendingTerminalContextChip context={props.context} />;
}

class ComposerTerminalContextNode extends DecoratorNode<ReactElement> {
  __context: TerminalContextDraft;

  static override getType(): string {
    return "composer-terminal-context";
  }

  static override clone(node: ComposerTerminalContextNode): ComposerTerminalContextNode {
    return new ComposerTerminalContextNode(node.__context, node.__key);
  }

  static override importJSON(
    serializedNode: SerializedComposerTerminalContextNode,
  ): ComposerTerminalContextNode {
    return $createComposerTerminalContextNode(serializedNode.context);
  }

  constructor(context: TerminalContextDraft, key?: NodeKey) {
    super(key);
    this.__context = context;
  }

  override exportJSON(): SerializedComposerTerminalContextNode {
    return {
      ...super.exportJSON(),
      context: this.__context,
      type: "composer-terminal-context",
      version: 1,
    };
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "inline-flex align-middle leading-none";
    return dom;
  }

  override updateDOM(): false {
    return false;
  }

  override getTextContent(): string {
    return INLINE_TERMINAL_CONTEXT_PLACEHOLDER;
  }

  override isInline(): true {
    return true;
  }

  override decorate(): ReactElement {
    return <ComposerTerminalContextDecorator context={this.__context} />;
  }
}

function $createComposerTerminalContextNode(
  context: TerminalContextDraft,
): ComposerTerminalContextNode {
  return $applyNodeReplacement(new ComposerTerminalContextNode(context));
}

type ComposerInlineTokenNode =
  | ComposerMentionNode
  | ComposerContextNode
  | ComposerCitationNode
  | ComposerTerminalContextNode;

function isComposerInlineTokenNode(candidate: unknown): candidate is ComposerInlineTokenNode {
  return (
    candidate instanceof ComposerMentionNode ||
    candidate instanceof ComposerContextNode ||
    candidate instanceof ComposerCitationNode ||
    candidate instanceof ComposerTerminalContextNode
  );
}

function terminalContextSignature(contexts: ReadonlyArray<TerminalContextDraft>): string {
  return contexts
    .map((context) =>
      [
        context.id,
        context.threadId,
        context.terminalId,
        context.terminalLabel,
        context.lineStart,
        context.lineEnd,
        context.createdAt,
        context.text,
      ].join("\u001f"),
    )
    .join("\u001e");
}

function clampExpandedCursor(value: string, cursor: number): number {
  if (!Number.isFinite(cursor)) return value.length;
  return Math.max(0, Math.min(value.length, Math.floor(cursor)));
}

function getComposerInlineTokenTextLength(_node: ComposerInlineTokenNode): 1 {
  return 1;
}

function getComposerInlineTokenExpandedTextLength(node: ComposerInlineTokenNode): number {
  return node.getTextContentSize();
}

function getAbsoluteOffsetForInlineTokenPoint(
  node: ComposerInlineTokenNode,
  absoluteOffset: number,
  pointOffset: number,
): number {
  return absoluteOffset + (pointOffset > 0 ? getComposerInlineTokenTextLength(node) : 0);
}

function getExpandedAbsoluteOffsetForInlineTokenPoint(
  node: ComposerInlineTokenNode,
  absoluteOffset: number,
  pointOffset: number,
): number {
  return absoluteOffset + (pointOffset > 0 ? getComposerInlineTokenExpandedTextLength(node) : 0);
}

function findSelectionPointForInlineToken(
  node: ComposerInlineTokenNode,
  remainingRef: { value: number },
): { key: string; offset: number; type: "element" } | null {
  const parent = node.getParent();
  if (!parent || !$isElementNode(parent)) return null;
  const index = node.getIndexWithinParent();
  if (remainingRef.value === 0) {
    return {
      key: parent.getKey(),
      offset: index,
      type: "element",
    };
  }
  if (remainingRef.value === getComposerInlineTokenTextLength(node)) {
    return {
      key: parent.getKey(),
      offset: index + 1,
      type: "element",
    };
  }
  remainingRef.value -= getComposerInlineTokenTextLength(node);
  return null;
}

function getComposerNodeTextLength(node: LexicalNode): number {
  if (isComposerInlineTokenNode(node)) {
    return getComposerInlineTokenTextLength(node);
  }
  if ($isTextNode(node)) {
    return node.getTextContentSize();
  }
  if ($isLineBreakNode(node)) {
    return 1;
  }
  if ($isElementNode(node)) {
    return node.getChildren().reduce((total, child) => total + getComposerNodeTextLength(child), 0);
  }
  return 0;
}

function getComposerNodeExpandedTextLength(node: LexicalNode): number {
  if (isComposerInlineTokenNode(node)) {
    return getComposerInlineTokenExpandedTextLength(node);
  }
  if ($isTextNode(node)) {
    return node.getTextContentSize();
  }
  if ($isLineBreakNode(node)) {
    return 1;
  }
  if ($isElementNode(node)) {
    return node
      .getChildren()
      .reduce((total, child) => total + getComposerNodeExpandedTextLength(child), 0);
  }
  return 0;
}

function getAbsoluteOffsetForPoint(node: LexicalNode, pointOffset: number): number {
  let offset = 0;
  let current: LexicalNode | null = node;

  while (current) {
    const nextParent = current.getParent() as LexicalNode | null;
    if (!nextParent || !$isElementNode(nextParent)) {
      break;
    }
    const siblings = nextParent.getChildren();
    const index = current.getIndexWithinParent();
    for (let i = 0; i < index; i += 1) {
      const sibling = siblings[i];
      if (!sibling) continue;
      offset += getComposerNodeTextLength(sibling);
    }
    current = nextParent;
  }

  if ($isTextNode(node)) {
    if (isComposerInlineTokenNode(node)) {
      return getAbsoluteOffsetForInlineTokenPoint(node, offset, pointOffset);
    }
    return offset + Math.min(pointOffset, node.getTextContentSize());
  }
  if (isComposerInlineTokenNode(node)) {
    return getAbsoluteOffsetForInlineTokenPoint(node, offset, pointOffset);
  }

  if ($isLineBreakNode(node)) {
    return offset + Math.min(pointOffset, 1);
  }

  if ($isElementNode(node)) {
    const children = node.getChildren();
    const clampedOffset = Math.max(0, Math.min(pointOffset, children.length));
    for (let i = 0; i < clampedOffset; i += 1) {
      const child = children[i];
      if (!child) continue;
      offset += getComposerNodeTextLength(child);
    }
    return offset;
  }

  return offset;
}

function getExpandedAbsoluteOffsetForPoint(node: LexicalNode, pointOffset: number): number {
  let offset = 0;
  let current: LexicalNode | null = node;

  while (current) {
    const nextParent = current.getParent() as LexicalNode | null;
    if (!nextParent || !$isElementNode(nextParent)) {
      break;
    }
    const siblings = nextParent.getChildren();
    const index = current.getIndexWithinParent();
    for (let i = 0; i < index; i += 1) {
      const sibling = siblings[i];
      if (!sibling) continue;
      offset += getComposerNodeExpandedTextLength(sibling);
    }
    current = nextParent;
  }

  if ($isTextNode(node)) {
    if (isComposerInlineTokenNode(node)) {
      return getExpandedAbsoluteOffsetForInlineTokenPoint(node, offset, pointOffset);
    }
    return offset + Math.min(pointOffset, node.getTextContentSize());
  }
  if (isComposerInlineTokenNode(node)) {
    return getExpandedAbsoluteOffsetForInlineTokenPoint(node, offset, pointOffset);
  }

  if ($isLineBreakNode(node)) {
    return offset + Math.min(pointOffset, 1);
  }

  if ($isElementNode(node)) {
    const children = node.getChildren();
    const clampedOffset = Math.max(0, Math.min(pointOffset, children.length));
    for (let i = 0; i < clampedOffset; i += 1) {
      const child = children[i];
      if (!child) continue;
      offset += getComposerNodeExpandedTextLength(child);
    }
    return offset;
  }

  return offset;
}

function findSelectionPointAtOffset(
  node: LexicalNode,
  remainingRef: { value: number },
): { key: string; offset: number; type: "text" | "element" } | null {
  if (isComposerInlineTokenNode(node)) {
    return findSelectionPointForInlineToken(node, remainingRef);
  }

  if ($isTextNode(node)) {
    const size = node.getTextContentSize();
    if (remainingRef.value <= size) {
      return {
        key: node.getKey(),
        offset: remainingRef.value,
        type: "text",
      };
    }
    remainingRef.value -= size;
    return null;
  }

  if ($isLineBreakNode(node)) {
    const parent = node.getParent();
    if (!parent) return null;
    const index = node.getIndexWithinParent();
    if (remainingRef.value === 0) {
      return {
        key: parent.getKey(),
        offset: index,
        type: "element",
      };
    }
    if (remainingRef.value === 1) {
      return {
        key: parent.getKey(),
        offset: index + 1,
        type: "element",
      };
    }
    remainingRef.value -= 1;
    return null;
  }

  if ($isElementNode(node)) {
    const children = node.getChildren();
    for (const child of children) {
      const point = findSelectionPointAtOffset(child, remainingRef);
      if (point) {
        return point;
      }
    }
    if (remainingRef.value === 0) {
      return {
        key: node.getKey(),
        offset: children.length,
        type: "element",
      };
    }
  }

  return null;
}

function $getComposerRootLength(): number {
  const root = $getRoot();
  const children = root.getChildren();
  return children.reduce((sum, child) => sum + getComposerNodeTextLength(child), 0);
}

function $setSelectionAtComposerOffset(nextOffset: number): void {
  $setComposerSelection(nextOffset, nextOffset);
}

function $setComposerSelection(start: number, end: number): void {
  const root = $getRoot();
  const composerLength = $getComposerRootLength();
  const fallback = {
    key: root.getKey(),
    offset: root.getChildren().length,
    type: "element" as const,
  };
  const pointAt = (offset: number) =>
    findSelectionPointAtOffset(root, { value: Math.max(0, Math.min(offset, composerLength)) }) ??
    fallback;
  const anchor = pointAt(start);
  const focus = start === end ? anchor : pointAt(end);
  const selection = $createRangeSelection();
  selection.anchor.set(anchor.key, anchor.offset, anchor.type);
  selection.focus.set(focus.key, focus.offset, focus.type);
  $setSelection(selection);
}

function $replaceComposerSource(source: string, start: number, end: number, text: string): void {
  $setComposerSelection(
    collapseExpandedComposerCursor(source, start),
    collapseExpandedComposerCursor(source, end),
  );
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return;
  if (text) selection.insertRawText(text);
  else selection.removeText();
}

function $readSelectionOffsetFromEditorState(fallback: number): number {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
    return fallback;
  }
  const anchorNode = selection.anchor.getNode();
  const offset = getAbsoluteOffsetForPoint(anchorNode, selection.anchor.offset);
  const composerLength = $getComposerRootLength();
  return Math.max(0, Math.min(offset, composerLength));
}

function $readExpandedSelectionOffsetFromEditorState(fallback: number): number {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
    return fallback;
  }
  const anchorNode = selection.anchor.getNode();
  const offset = getExpandedAbsoluteOffsetForPoint(anchorNode, selection.anchor.offset);
  const expandedLength = $getRoot().getTextContent().length;
  return Math.max(0, Math.min(offset, expandedLength));
}

function $appendTextWithLineBreaks(parent: ElementNode, text: string): void {
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.length > 0) {
      parent.append($createTextNode(line));
    }
    if (index < lines.length - 1) {
      parent.append($createLineBreakNode());
    }
  }
}

function appendTextNodes(nodes: LexicalNode[], text: string): void {
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line) nodes.push($createTextNode(line));
    if (index < lines.length - 1) nodes.push($createLineBreakNode());
  }
}

const markdownPresentationTag = "composer-markdown-presentation";

function $applyComposerMarkdownStyles(runs: readonly ComposerMarkdownStyleRun[]): void {
  let offset = 0;
  let runIndex = 0;
  const visit = (node: LexicalNode) => {
    if ($isElementNode(node)) {
      node.getChildren().forEach(visit);
      return;
    }
    const start = offset;
    offset += getComposerNodeExpandedTextLength(node);
    if (!$isTextNode(node) || start === offset) return;
    const currentStyle = node.getStyle();
    if (currentStyle && !currentStyle.startsWith(MANAGED_MARKDOWN_STYLE)) return;

    while (runs[runIndex] && runs[runIndex]!.end <= start) runIndex++;
    const boundaries = new Set<number>();
    for (let index = runIndex; runs[index] && runs[index]!.start < offset; index++) {
      const run = runs[index]!;
      if (run.start > start) boundaries.add(run.start - start);
      if (run.end < offset) boundaries.add(run.end - start);
    }
    const parts = boundaries.size > 0 ? node.splitText(...boundaries) : [node];
    let partStart = start;
    for (const part of parts) {
      while (runs[runIndex] && runs[runIndex]!.end <= partStart) runIndex++;
      const run = runs[runIndex];
      const style = run && run.start <= partStart ? run.style : "";
      if (part.getStyle() !== style) part.setStyle(style);
      partStart += part.getTextContentSize();
    }
  };
  $getRoot().getChildren().forEach(visit);
}

function ComposerMarkdownPresentationPlugin() {
  const [editor] = useLexicalComposerContext();
  const enabled = useSettings((settings) => settings.composerRichTextEnabled);
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    let lastText: string | undefined;
    let marks: ReturnType<typeof composerMarkdownMarks> = [];
    let lastRuns: string | undefined;
    const codeHighlighting = createComposerCodeHighlighting(
      resolveDiffThemeName(resolvedTheme),
      () => refresh(),
    );
    const refresh = (force = false) => {
      if (editor.isComposing()) return;
      const root = editor.getRootElement();
      const focused = Boolean(root?.contains(root.ownerDocument.activeElement));
      const { text, selection } = editor.getEditorState().read(() => {
        const text = $getRoot().getTextContent();
        const range = focused ? $getSelection() : null;
        if (!$isRangeSelection(range)) return { text, selection: null };
        const from = getExpandedAbsoluteOffsetForPoint(range.anchor.getNode(), range.anchor.offset);
        const to = getExpandedAbsoluteOffsetForPoint(range.focus.getNode(), range.focus.offset);
        return { text, selection: { start: Math.min(from, to), end: Math.max(from, to) } };
      });
      const changed = lastText !== text;
      if (changed) {
        lastText = text;
        marks = enabled ? composerMarkdownMarks(text) : [];
        codeHighlighting.update(text, composerMarkdownCodeBlocks(text, marks));
      }
      const runs = composerMarkdownStyleRuns(marks, selection, codeHighlighting.colors());
      const signature = JSON.stringify(runs);
      if (!force && !changed && signature === lastRuns) return;
      lastRuns = signature;
      editor.update(
        () => {
          if ($getRoot().getTextContent() === text) $applyComposerMarkdownStyles(runs);
        },
        {
          tag: [
            markdownPresentationTag,
            HISTORY_MERGE_TAG,
            SKIP_SCROLL_INTO_VIEW_TAG,
            SKIP_SELECTION_FOCUS_TAG,
          ],
        },
      );
    };
    const onFocus = () => refresh();
    const unregisterRoot = editor.registerRootListener((root, previous) => {
      previous?.removeEventListener("focusin", onFocus);
      previous?.removeEventListener("focusout", onFocus);
      root?.addEventListener("focusin", onFocus);
      root?.addEventListener("focusout", onFocus);
    });
    const unregisterUpdate = editor.registerUpdateListener(({ tags }) => {
      if (!tags.has(markdownPresentationTag)) refresh(tags.has(HISTORIC_TAG));
    });
    refresh(true);
    return () => {
      const root = editor.getRootElement();
      root?.removeEventListener("focusin", onFocus);
      root?.removeEventListener("focusout", onFocus);
      unregisterRoot();
      unregisterUpdate();
      codeHighlighting.dispose();
    };
  }, [editor, enabled, resolvedTheme]);
  return null;
}

/**
 * Cmd/Ctrl+B, I and E wrap the selection in Markdown bold, italic and code
 * markers (and unwrap it again), so formatting is a keystroke instead of typing
 * the markers by hand. The draft stays plain Markdown text.
 */
function ComposerMarkdownFormatPlugin() {
  const [editor] = useLexicalComposerContext();
  const enabled = useSettings((settings) => settings.composerRichTextEnabled);
  useEffect(() => {
    if (!enabled) return;
    return editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event: KeyboardEvent) => {
        const format = markdownFormatForKey({
          key: event.key,
          mod: event.metaKey || event.ctrlKey,
          shift: event.shiftKey,
          alt: event.altKey,
        });
        if (format === null) return false;
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return false;
        event.preventDefault();
        if (selection.isCollapsed()) {
          const source = $getRoot().getTextContent();
          const caret = getExpandedAbsoluteOffsetForPoint(
            selection.anchor.getNode(),
            selection.anchor.offset,
          );
          const formatEnd = composerMarkdownFormatEnd(source, caret, format);
          if (formatEnd !== undefined) {
            $setSelectionAtComposerOffset(collapseExpandedComposerCursor(source, formatEnd));
            return true;
          }
        }

        const edit = formatSelection(selection.getTextContent(), format);
        selection.insertText(edit.text);
        if (edit.caretBack > 0) {
          // Sit between the markers, using the same offset helpers the token plugins use.
          $setSelectionAtComposerOffset($readSelectionOffsetFromEditorState(0) - edit.caretBack);
        }
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [editor, enabled]);
  return null;
}

function ComposerInlineTokenPastePlugin({
  modelMentionLabels,
}: {
  modelMentionLabels?: ReadonlyMap<string, string> | undefined;
}) {
  const [editor] = useLexicalComposerContext();
  const modelMentionLabelsRef = useRef(modelMentionLabels);
  modelMentionLabelsRef.current = modelMentionLabels;
  useEffect(
    () =>
      editor.registerCommand(
        PASTE_COMMAND,
        (event) => {
          if (!(event instanceof ClipboardEvent)) {
            return false;
          }
          const clipboardData = event.clipboardData;
          if (!clipboardData || clipboardData.files.length > 0) return false;
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return false;
          const start = selection.isBackward() ? selection.focus : selection.anchor;
          const offset = getExpandedAbsoluteOffsetForPoint(start.getNode(), start.offset);
          if (isMarkdownCodeCaret($getRoot().getTextContent(), offset)) return false;
          const text = clipboardData.getData("text/plain");
          const segments = splitPastedPromptIntoComposerSegments(text);
          if (!segments.some((segment) => "source" in segment)) return false;
          const nodes: LexicalNode[] = [];
          const first = segments[0];
          if (first && "source" in first) {
            const preceding = $getRoot()
              .getTextContent()
              .slice(offset - 1, offset);
            if (preceding && !/\s/.test(preceding)) nodes.push($createTextNode(" "));
          }
          for (const segment of segments) {
            if (segment.type === "citation") {
              nodes.push($createComposerCitationNode(segment.citation, segment.source));
            } else if (segment.type === "mention") {
              nodes.push($createComposerMentionNode(segment.path, segment.source));
            } else if (segment.type === "thread" || segment.type === "review-comment") {
              nodes.push($createComposerContextNode(segment.type, segment.title, segment.source));
            } else if (segment.type === "model") {
              nodes.push(
                $createComposerContextNode(
                  "model",
                  formatComposerModelChipLabel(
                    segment.instanceId,
                    segment.model,
                    modelMentionLabelsRef.current,
                  ),
                  segment.source,
                ),
              );
            } else if (segment.type === "text") {
              appendTextNodes(nodes, segment.text);
            }
          }
          const last = segments.at(-1);
          if (last && "source" in last) {
            nodes.push($createTextNode(" "));
          }
          selection.insertNodes(nodes);
          event.preventDefault();
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
    [editor],
  );
  return null;
}

function $setComposerEditorPrompt(
  prompt: string,
  terminalContexts: ReadonlyArray<TerminalContextDraft>,
  modelMentionLabels?: ReadonlyMap<string, string>,
): void {
  const root = $getRoot();
  root.clear();
  const paragraph = $createParagraphNode();
  root.append(paragraph);

  const segments = splitPromptIntoComposerSegments(prompt, terminalContexts);
  for (const segment of segments) {
    if (segment.type === "citation") {
      paragraph.append($createComposerCitationNode(segment.citation, segment.source));
      continue;
    }
    if (segment.type === "mention") {
      paragraph.append($createComposerMentionNode(segment.path, segment.source));
      continue;
    }
    if (segment.type === "thread" || segment.type === "review-comment") {
      paragraph.append($createComposerContextNode(segment.type, segment.title, segment.source));
      continue;
    }
    if (segment.type === "model") {
      paragraph.append(
        $createComposerContextNode(
          "model",
          formatComposerModelChipLabel(segment.instanceId, segment.model, modelMentionLabels),
          segment.source,
        ),
      );
      continue;
    }
    if (segment.type === "terminal-context") {
      if (segment.context) {
        paragraph.append($createComposerTerminalContextNode(segment.context));
      }
      continue;
    }
    if (segment.type === "skill") {
      paragraph.append($createComposerContextNode("skill", segment.name, segment.source));
      continue;
    }
    if (segment.type === "text") {
      $appendTextWithLineBreaks(paragraph, segment.text);
      continue;
    }
  }
}

function collectTerminalContextIds(node: LexicalNode): string[] {
  if (node instanceof ComposerTerminalContextNode) {
    return [node.__context.id];
  }
  if ($isElementNode(node)) {
    return node.getChildren().flatMap((child) => collectTerminalContextIds(child));
  }
  return [];
}

export interface ComposerPromptEditorHandle {
  readSelectionRange: () => { start: number; end: number } | null;
  focus: () => void;
  focusAt: (cursor: number) => void;
  focusAtEnd: () => void;
  requestCitationComment: (request: ComposerCitationCommentRequest) => void;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    terminalContextIds: string[];
  };
}

interface ComposerPromptEditorProps {
  ariaLabel?: string | undefined;
  suggestions?: { listId: string; activeOptionId?: string | undefined } | undefined;
  value: string;
  cursor: number;
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  modelMentionLabels?: ReadonlyMap<string, string> | undefined;
  disabled: boolean;
  placeholder: string;
  placeholderSuffix?: ReactNode;
  className?: string | undefined;
  historyMessages?: ReadonlyArray<ComposerPromptHistoryMessage> | undefined;
  onRemoveTerminalContext: (contextId: string) => void;
  onChange: (
    nextValue: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    terminalContextIds: string[],
  ) => void;
  onCommandKeyDown?: (
    key: "ArrowDown" | "ArrowUp" | "Enter" | "Escape" | "Tab",
    event: KeyboardEvent,
  ) => boolean;
  pageScrollTarget?: HTMLElement | null | undefined;
  onCitationSubmitAndSend?: () => void;
  onPaste: ClipboardEventHandler<HTMLElement>;
}

interface ComposerPromptEditorInnerProps extends ComposerPromptEditorProps {
  editorRef: Ref<ComposerPromptEditorHandle>;
}

function ComposerCommandKeyPlugin(props: {
  value: string;
  hasSuggestions: boolean;
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  historyMessages?: ReadonlyArray<ComposerPromptHistoryMessage> | undefined;
  onChange: (
    nextValue: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    terminalContextIds: string[],
  ) => void;
  onCommandKeyDown?: (
    key: "ArrowDown" | "ArrowUp" | "Enter" | "Escape" | "Tab",
    event: KeyboardEvent,
  ) => boolean;
}) {
  const [editor] = useLexicalComposerContext();
  const richText = useSettings((settings) => settings.composerRichTextEnabled);
  const promptHistoryPositionRef = useRef<ComposerPromptHistoryPosition | null>(null);
  const unsentDraftRef = useRef<string>("");
  const historyMessagesRef = useRef(props.historyMessages ?? []);
  const valueRef = useRef(props.value);

  useEffect(() => {
    historyMessagesRef.current = props.historyMessages ?? [];
  }, [props.historyMessages]);

  useEffect(() => {
    if (
      promptHistoryPositionRef.current !== null &&
      promptHistoryPositionRef.current.recalled !== props.value
    ) {
      promptHistoryPositionRef.current = null;
    }
    valueRef.current = props.value;
  }, [props.value]);

  useEffect(() => {
    const handleCommand = (
      key: "ArrowDown" | "ArrowUp" | "Enter" | "Escape" | "Tab" | "Backspace",
      event: KeyboardEvent | null,
    ): boolean => {
      if (!event) {
        return false;
      }
      if (
        richText &&
        (key === "Enter" || key === "Tab" || key === "Backspace") &&
        !(props.hasSuggestions && (key === "Tab" || event.shiftKey)) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.isComposing
      ) {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) {
          const text = $getRoot().getTextContent();
          const anchor = getExpandedAbsoluteOffsetForPoint(
            selection.anchor.getNode(),
            selection.anchor.offset,
          );
          const focus = getExpandedAbsoluteOffsetForPoint(
            selection.focus.getNode(),
            selection.focus.offset,
          );
          const blockEdit = composerMarkdownBlockEdit(
            text,
            Math.min(anchor, focus),
            Math.max(anchor, focus),
            key,
            event.shiftKey,
          );
          if (blockEdit) {
            event.preventDefault();
            event.stopPropagation();
            for (const edit of blockEdit.edits) {
              $replaceComposerSource(text, edit.start, edit.end, edit.text);
            }
            const updated = $getRoot().getTextContent();
            const start = collapseExpandedComposerCursor(updated, blockEdit.selectionStart);
            const end = collapseExpandedComposerCursor(updated, blockEdit.selectionEnd);
            $setComposerSelection(anchor <= focus ? start : end, anchor <= focus ? end : start);
            return true;
          }
        }
      }
      if (key === "Backspace") return false;
      if (props.onCommandKeyDown) {
        const handled = props.onCommandKeyDown(key, event);
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
      }

      if (key === "ArrowUp" || key === "ArrowDown") {
        if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) {
          return false;
        }
        const direction = key === "ArrowUp" ? "backward" : "forward";
        const entries = buildComposerPromptHistoryEntries(historyMessagesRef.current);
        if (entries.length === 0) return false;

        if (promptHistoryPositionRef.current === null) {
          if (direction === "backward") {
            if (valueRef.current.trim().length > 0) return false;
            unsentDraftRef.current = valueRef.current;
          } else {
            return false;
          }
        }

        const step = stepComposerPromptHistory({
          direction,
          entries,
          position: promptHistoryPositionRef.current,
          currentPrompt: valueRef.current,
        });

        if (!step) return false;
        promptHistoryPositionRef.current = step.position;
        const nextPrompt = step.position === null ? unsentDraftRef.current : step.prompt;

        event.preventDefault();
        event.stopPropagation();

        editor.update(() => {
          const root = $getRoot();
          root.clear();
          const paragraph = $createParagraphNode();
          if (nextPrompt.length > 0) {
            paragraph.append($createTextNode(nextPrompt));
          }
          root.append(paragraph);
          paragraph.select();
        });

        props.onChange(
          nextPrompt,
          nextPrompt.length,
          nextPrompt.length,
          false,
          props.terminalContexts.map((t) => t.id),
        );
        return true;
      }

      return false;
    };

    const unregisterArrowDown = editor.registerCommand(
      KEY_ARROW_DOWN_COMMAND,
      (event) => handleCommand("ArrowDown", event),
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterArrowUp = editor.registerCommand(
      KEY_ARROW_UP_COMMAND,
      (event) => handleCommand("ArrowUp", event),
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterEnter = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => handleCommand("Enter", event),
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterEscape = editor.registerCommand(
      KEY_ESCAPE_COMMAND,
      (event) => handleCommand("Escape", event),
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterTab = editor.registerCommand(
      KEY_TAB_COMMAND,
      (event) => handleCommand("Tab", event),
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterBackspace = editor.registerCommand(
      KEY_BACKSPACE_COMMAND,
      (event) => handleCommand("Backspace", event),
      COMMAND_PRIORITY_HIGH,
    );

    return () => {
      unregisterArrowDown();
      unregisterArrowUp();
      unregisterEnter();
      unregisterEscape();
      unregisterTab();
      unregisterBackspace();
    };
  }, [editor, props, richText]);

  return null;
}

function ComposerInlineTokenArrowPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const unregisterLeft = editor.registerCommand(
      KEY_ARROW_LEFT_COMMAND,
      (event) => {
        let nextOffset: number | null = null;
        editor.getEditorState().read(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
          const currentOffset = $readSelectionOffsetFromEditorState(0);
          if (currentOffset <= 0) return;
          const promptValue = $getRoot().getTextContent();
          if (!isCollapsedCursorAdjacentToInlineToken(promptValue, currentOffset, "left")) {
            return;
          }
          nextOffset = currentOffset - 1;
        });
        if (nextOffset === null) return false;
        const selectionOffset = nextOffset;
        event?.preventDefault();
        event?.stopPropagation();
        editor.update(() => {
          $setSelectionAtComposerOffset(selectionOffset);
        });
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterRight = editor.registerCommand(
      KEY_ARROW_RIGHT_COMMAND,
      (event) => {
        let nextOffset: number | null = null;
        editor.getEditorState().read(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
          const currentOffset = $readSelectionOffsetFromEditorState(0);
          const composerLength = $getComposerRootLength();
          if (currentOffset >= composerLength) return;
          const promptValue = $getRoot().getTextContent();
          if (!isCollapsedCursorAdjacentToInlineToken(promptValue, currentOffset, "right")) {
            return;
          }
          nextOffset = currentOffset + 1;
        });
        if (nextOffset === null) return false;
        const selectionOffset = nextOffset;
        event?.preventDefault();
        event?.stopPropagation();
        editor.update(() => {
          $setSelectionAtComposerOffset(selectionOffset);
        });
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    return () => {
      unregisterLeft();
      unregisterRight();
    };
  }, [editor]);

  return null;
}

function ComposerInlineTokenSelectionNormalizePlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    return editor.registerUpdateListener(({ editorState }) => {
      let afterOffset: number | null = null;
      editorState.read(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
        const anchorNode = selection.anchor.getNode();
        if (!isComposerInlineTokenNode(anchorNode)) return;
        if (selection.anchor.offset === 0) return;
        const beforeOffset = getAbsoluteOffsetForPoint(anchorNode, 0);
        afterOffset = beforeOffset + 1;
      });
      if (afterOffset !== null) {
        queueMicrotask(() => {
          editor.update(() => {
            $setSelectionAtComposerOffset(afterOffset!);
          });
        });
      }
    });
  }, [editor]);

  return null;
}

function ComposerInlineTokenBackspacePlugin() {
  const [editor] = useLexicalComposerContext();
  const { onRemoveTerminalContext } = useContext(ComposerTerminalContextActionsContext);

  useEffect(() => {
    return editor.registerCommand(
      KEY_BACKSPACE_COMMAND,
      (event) => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
          return false;
        }

        const anchorNode = selection.anchor.getNode();
        const selectionOffset = $readSelectionOffsetFromEditorState(0);
        const removeInlineTokenNode = (candidate: unknown): boolean => {
          if (!isComposerInlineTokenNode(candidate)) {
            return false;
          }
          const tokenStart = getAbsoluteOffsetForPoint(candidate, 0);
          candidate.remove();
          if (candidate instanceof ComposerTerminalContextNode) {
            onRemoveTerminalContext(candidate.__context.id);
            $setSelectionAtComposerOffset(selectionOffset);
          } else {
            $setSelectionAtComposerOffset(tokenStart);
          }
          event?.preventDefault();
          return true;
        };
        if (removeInlineTokenNode(anchorNode)) {
          return true;
        }

        if ($isTextNode(anchorNode)) {
          if (selection.anchor.offset > 0) {
            return false;
          }
          if (removeInlineTokenNode(anchorNode.getPreviousSibling())) {
            return true;
          }
          const parent = anchorNode.getParent();
          if ($isElementNode(parent)) {
            const index = anchorNode.getIndexWithinParent();
            if (index > 0 && removeInlineTokenNode(parent.getChildAtIndex(index - 1))) {
              return true;
            }
          }
          return false;
        }

        if ($isElementNode(anchorNode)) {
          const childIndex = selection.anchor.offset - 1;
          if (childIndex >= 0 && removeInlineTokenNode(anchorNode.getChildAtIndex(childIndex))) {
            return true;
          }
        }

        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [editor, onRemoveTerminalContext]);

  return null;
}

function ComposerPromptEditorInner({
  suggestions,
  value,
  cursor,
  terminalContexts,
  modelMentionLabels,
  disabled,
  placeholder,
  placeholderSuffix,
  className,
  ariaLabel,
  historyMessages,
  onRemoveTerminalContext,
  onChange,
  onCommandKeyDown,
  pageScrollTarget,
  onCitationSubmitAndSend,
  onPaste,
  editorRef,
}: ComposerPromptEditorInnerProps) {
  const [editor] = useLexicalComposerContext();
  const richText = useSettings((settings) => settings.composerRichTextEnabled);
  const markdownControls = useMemo(
    () => (richText && !disabled ? composerMarkdownControls(value) : null),
    [disabled, richText, value],
  );
  const markdownControl = markdownControls?.(expandCollapsedComposerCursor(value, cursor));
  const markdownControlsRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  const initialCursor = clampCollapsedComposerCursor(value, cursor);
  const terminalContextsSignature = terminalContextSignature(terminalContexts);
  const terminalContextsSignatureRef = useRef(terminalContextsSignature);
  const modelMentionLabelsRef = useRef(modelMentionLabels);
  const snapshotRef = useRef({
    value,
    cursor: initialCursor,
    expandedCursor: expandCollapsedComposerCursor(value, initialCursor),
    terminalContextIds: terminalContexts.map((context) => context.id),
  });
  const isApplyingControlledUpdateRef = useRef(false);
  const citationCommentRequestRef = useRef<ComposerCitationCommentRequest | null>(null);
  const [openCitationComment, setOpenCitationComment] =
    useState<ComposerCitationCommentTarget | null>(null);
  const citationCommentActions = useMemo(
    () => ({
      openComment: openCitationComment,
      onOpenChange: (nodeKey: NodeKey, open: boolean) => {
        setOpenCitationComment((current: ComposerCitationCommentTarget | null) =>
          open ? { nodeKey } : current?.nodeKey === nodeKey ? null : current,
        );
      },
      onSubmitAndSend: onCitationSubmitAndSend ?? (() => {}),
    }),
    [onCitationSubmitAndSend, openCitationComment],
  );
  const terminalContextActions = useMemo(
    () => ({ onRemoveTerminalContext }),
    [onRemoveTerminalContext],
  );

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    editor.setEditable(!disabled);
  }, [disabled, editor]);

  useEffect(() => {
    const openCitationNodeKey = openCitationComment?.nodeKey;
    if (!openCitationNodeKey) return;
    return editor.registerUpdateListener(({ editorState }) => {
      const isAttached = editorState.read(() => {
        const node = $getNodeByKey(openCitationNodeKey);
        return node instanceof ComposerCitationNode && node.isAttached();
      });
      if (!isAttached) {
        setOpenCitationComment((current: ComposerCitationCommentTarget | null) =>
          current?.nodeKey === openCitationNodeKey ? null : current,
        );
      }
    });
  }, [editor, openCitationComment?.nodeKey]);

  useLayoutEffect(() => {
    const normalizedCursor = clampCollapsedComposerCursor(value, cursor);
    const previousSnapshot = snapshotRef.current;
    const contextsChanged = terminalContextsSignatureRef.current !== terminalContextsSignature;
    const labelsChanged =
      modelMentionLabelsRef.current !== modelMentionLabels && value.includes("model:");
    modelMentionLabelsRef.current = modelMentionLabels;
    if (
      previousSnapshot.value === value &&
      previousSnapshot.cursor === normalizedCursor &&
      !contextsChanged &&
      !labelsChanged
    ) {
      return;
    }

    snapshotRef.current = {
      value,
      cursor: normalizedCursor,
      expandedCursor: expandCollapsedComposerCursor(value, normalizedCursor),
      terminalContextIds: terminalContexts.map((context) => context.id),
    };
    terminalContextsSignatureRef.current = terminalContextsSignature;

    const rootElement = editor.getRootElement();
    const isFocused = Boolean(rootElement && document.activeElement === rootElement);
    if (previousSnapshot.value === value && !contextsChanged && !isFocused) {
      return;
    }

    isApplyingControlledUpdateRef.current = true;
    let citationToOpen: ComposerCitationCommentTarget | null = null;
    editor.update(
      () => {
        const shouldRewriteEditorState =
          previousSnapshot.value !== value || contextsChanged || labelsChanged;
        if (shouldRewriteEditorState) {
          $setComposerEditorPrompt(value, terminalContexts, modelMentionLabels);
        }
        if (shouldRewriteEditorState || isFocused) {
          $setSelectionAtComposerOffset(normalizedCursor);
        }
        citationToOpen = $consumeComposerCitationCommentRequest(citationCommentRequestRef);
      },
      {
        // A controlled draft update can arrive while the user is on another control.
        ...(!isFocused ? { tag: SKIP_DOM_SELECTION_TAG } : {}),
        onUpdate: () => {
          if (citationToOpen) setOpenCitationComment(citationToOpen);
        },
      },
    );
    queueMicrotask(() => {
      isApplyingControlledUpdateRef.current = false;
    });
  }, [cursor, editor, terminalContexts, terminalContextsSignature, value]);

  const focusAt = useCallback(
    (nextCursor: number) => {
      const rootElement = editor.getRootElement();
      if (!rootElement) return;
      const boundedCursor = clampCollapsedComposerCursor(snapshotRef.current.value, nextCursor);
      rootElement.focus();
      editor.update(() => {
        $setSelectionAtComposerOffset(boundedCursor);
      });
      snapshotRef.current = {
        value: snapshotRef.current.value,
        cursor: boundedCursor,
        expandedCursor: expandCollapsedComposerCursor(snapshotRef.current.value, boundedCursor),
        terminalContextIds: snapshotRef.current.terminalContextIds,
      };
      onChangeRef.current(
        snapshotRef.current.value,
        boundedCursor,
        snapshotRef.current.expandedCursor,
        false,
        snapshotRef.current.terminalContextIds,
      );
    },
    [editor],
  );

  const readSnapshot = useCallback((): {
    value: string;
    cursor: number;
    expandedCursor: number;
    terminalContextIds: string[];
  } => {
    let snapshot = snapshotRef.current;
    editor.getEditorState().read(() => {
      const nextValue = $getRoot().getTextContent();
      const fallbackCursor = clampCollapsedComposerCursor(nextValue, snapshotRef.current.cursor);
      const nextCursor = clampCollapsedComposerCursor(
        nextValue,
        $readSelectionOffsetFromEditorState(fallbackCursor),
      );
      const fallbackExpandedCursor = clampExpandedCursor(
        nextValue,
        snapshotRef.current.expandedCursor,
      );
      const nextExpandedCursor = clampExpandedCursor(
        nextValue,
        $readExpandedSelectionOffsetFromEditorState(fallbackExpandedCursor),
      );
      const terminalContextIds = collectTerminalContextIds($getRoot());
      snapshot = {
        value: nextValue,
        cursor: nextCursor,
        expandedCursor: nextExpandedCursor,
        terminalContextIds,
      };
    });
    snapshotRef.current = snapshot;
    return snapshot;
  }, [editor]);

  useImperativeHandle(
    editorRef,
    () => ({
      focus: () => {
        focusAt(snapshotRef.current.cursor);
      },
      focusAt,
      focusAtEnd: () => {
        focusAt(
          collapseExpandedComposerCursor(
            snapshotRef.current.value,
            snapshotRef.current.value.length,
          ),
        );
      },
      requestCitationComment: (request) => {
        citationCommentRequestRef.current = request;
        const target = editor
          .getEditorState()
          .read(() => $consumeComposerCitationCommentRequest(citationCommentRequestRef));
        if (target) setOpenCitationComment(target);
      },
      readSnapshot,
      readSelectionRange: () =>
        editor.getEditorState().read(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return null;
          const anchor = getExpandedAbsoluteOffsetForPoint(
            selection.anchor.getNode(),
            selection.anchor.offset,
          );
          const focus = getExpandedAbsoluteOffsetForPoint(
            selection.focus.getNode(),
            selection.focus.offset,
          );
          return { start: Math.min(anchor, focus), end: Math.max(anchor, focus) };
        }),
    }),
    [editor, focusAt, readSnapshot],
  );

  const handleEditorChange = useCallback((editorState: EditorState) => {
    editorState.read(() => {
      const nextValue = $getRoot().getTextContent();
      const fallbackCursor = clampCollapsedComposerCursor(nextValue, snapshotRef.current.cursor);
      const nextCursor = clampCollapsedComposerCursor(
        nextValue,
        $readSelectionOffsetFromEditorState(fallbackCursor),
      );
      const fallbackExpandedCursor = clampExpandedCursor(
        nextValue,
        snapshotRef.current.expandedCursor,
      );
      const nextExpandedCursor = clampExpandedCursor(
        nextValue,
        $readExpandedSelectionOffsetFromEditorState(fallbackExpandedCursor),
      );
      const terminalContextIds = collectTerminalContextIds($getRoot());
      const previousSnapshot = snapshotRef.current;
      if (
        previousSnapshot.value === nextValue &&
        previousSnapshot.cursor === nextCursor &&
        previousSnapshot.expandedCursor === nextExpandedCursor &&
        previousSnapshot.terminalContextIds.length === terminalContextIds.length &&
        previousSnapshot.terminalContextIds.every((id, index) => id === terminalContextIds[index])
      ) {
        return;
      }
      if (isApplyingControlledUpdateRef.current) {
        return;
      }
      snapshotRef.current = {
        value: nextValue,
        cursor: nextCursor,
        expandedCursor: nextExpandedCursor,
        terminalContextIds,
      };
      const cursorAdjacentToMention =
        isCollapsedCursorAdjacentToInlineToken(nextValue, nextCursor, "left") ||
        isCollapsedCursorAdjacentToInlineToken(nextValue, nextCursor, "right");
      onChangeRef.current(
        nextValue,
        nextCursor,
        nextExpandedCursor,
        cursorAdjacentToMention,
        terminalContextIds,
      );
    });
  }, []);

  const changeMarkdownControl = (start: number, end: number, replacement: string) => {
    const current = readSnapshot();
    if (current.value !== value) return;
    editor.update(() => {
      $replaceComposerSource(value, start, end, replacement);
      const previousCaret = current.expandedCursor;
      const caret =
        previousCaret < start
          ? previousCaret
          : previousCaret >= end
            ? previousCaret + replacement.length - (end - start)
            : start + replacement.length;
      $setSelectionAtComposerOffset(
        collapseExpandedComposerCursor($getRoot().getTextContent(), caret),
      );
    });
    window.requestAnimationFrame(() => editor.focus());
  };
  const taskMarker = (target: EventTarget) =>
    target instanceof Element ? target.closest('[style*="--tabs-composer-md-task-"]') : null;

  return (
    <ComposerTerminalContextActionsContext.Provider value={terminalContextActions}>
      <ComposerCitationCommentContext.Provider value={citationCommentActions}>
        {markdownControl && (
          <div
            ref={markdownControlsRef}
            className="mb-1 flex items-center justify-end"
            role="group"
            aria-label="Markdown controls"
          >
            {markdownControl.kind === "language" ? (
              <ComposerCodeLanguageSelect
                info={value.slice(markdownControl.start, markdownControl.end)}
                onChange={(next) =>
                  changeMarkdownControl(markdownControl.start, markdownControl.end, next)
                }
              />
            ) : (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-pressed={markdownControl.checked}
                onClick={() =>
                  changeMarkdownControl(
                    markdownControl.offset,
                    markdownControl.offset + 1,
                    markdownControl.checked ? " " : "x",
                  )
                }
              >
                Checklist item
              </Button>
            )}
          </div>
        )}
        <div className="relative">
          <PlainTextPlugin
            contentEditable={
              <ContentEditable
                className={cn(
                  // Short windows (or high zoom) shrink the editor so Send stays on screen.
                  "block max-h-[clamp(70px,calc(100dvh-340px),200px)] min-h-17.5 w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent text-[14px] leading-relaxed text-foreground focus:outline-none",
                  className,
                )}
                data-testid="composer-editor"
                data-composer-editable=""
                aria-label={ariaLabel}
                aria-placeholder={placeholder}
                aria-autocomplete="list"
                aria-controls={suggestions?.listId}
                aria-activedescendant={suggestions?.activeOptionId}
                aria-keyshortcuts={
                  [markdownControl && "Alt+F10", pageScrollTarget && "PageUp PageDown"]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                placeholder={<span />}
                onPaste={onPaste}
                onKeyDownCapture={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.nativeEvent.isComposing || event.keyCode === 229)
                  ) {
                    // Leave the native IME confirmation intact and skip composer commands.
                    event.stopPropagation();
                  }
                }}
                onKeyDown={(event) => {
                  if (
                    (event.key === "PageUp" || event.key === "PageDown") &&
                    pageScrollTarget &&
                    pageScrollTarget.clientHeight > 0 &&
                    pageScrollTarget.scrollHeight > pageScrollTarget.clientHeight &&
                    event.target === event.currentTarget &&
                    !event.defaultPrevented &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229 &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.shiftKey
                  ) {
                    const editable = event.currentTarget;
                    const pageUp = event.key === "PageUp";
                    const canScrollEditor = pageUp
                      ? editable.scrollTop > 1
                      : editable.scrollTop < editable.scrollHeight - editable.clientHeight - 1;
                    if (canScrollEditor) return;
                    event.preventDefault();
                    event.stopPropagation();
                    pageScrollTarget.scrollBy({
                      top: (pageUp ? -1 : 1) * Math.max(1, pageScrollTarget.clientHeight - 36),
                      behavior: "instant",
                    });
                    return;
                  }
                  if (event.key !== "F10" || !event.altKey || event.ctrlKey || event.metaKey)
                    return;
                  const button = markdownControlsRef.current?.querySelector("button");
                  if (!button) return;
                  event.preventDefault();
                  event.stopPropagation();
                  button.focus();
                }}
                onMouseDown={(event) => {
                  if (richText && !disabled && event.button === 0 && taskMarker(event.target)) {
                    event.preventDefault();
                  }
                }}
                onClick={(event) => {
                  if (!richText || disabled) return;
                  const marker = taskMarker(event.target);
                  if (!marker) return;
                  event.preventDefault();
                  editor.update(() => {
                    const node = $getNearestNodeFromDOMNode(marker);
                    if (!$isTextNode(node)) return;
                    const source = $getRoot().getTextContent();
                    const controls =
                      source === value ? markdownControls : composerMarkdownControls(source);
                    const control = controls?.(getExpandedAbsoluteOffsetForPoint(node, 0));
                    if (control?.kind === "checkbox") {
                      const caret = $readSelectionOffsetFromEditorState(cursor);
                      $replaceComposerSource(
                        source,
                        control.offset,
                        control.offset + 1,
                        control.checked ? " " : "x",
                      );
                      $setSelectionAtComposerOffset(caret);
                    }
                  });
                }}
              />
            }
            placeholder={
              terminalContexts.length > 0 ? null : (
                <div className="pointer-events-none absolute inset-0 text-[14px] leading-relaxed text-muted-foreground/35">
                  {placeholder}
                  {placeholderSuffix}
                </div>
              )
            }
            ErrorBoundary={LexicalErrorBoundary}
          />
          <OnChangePlugin onChange={handleEditorChange} />
          <ComposerCommandKeyPlugin
            value={value}
            hasSuggestions={suggestions !== undefined}
            terminalContexts={terminalContexts}
            {...(historyMessages !== undefined ? { historyMessages } : {})}
            onChange={onChange}
            {...(onCommandKeyDown ? { onCommandKeyDown } : {})}
          />
          <ComposerInlineTokenArrowPlugin />
          <ComposerInlineTokenSelectionNormalizePlugin />
          <ComposerInlineTokenBackspacePlugin />
          <ComposerInlineTokenPastePlugin modelMentionLabels={modelMentionLabels} />
          <ComposerMarkdownFormatPlugin />
          <ComposerMarkdownPresentationPlugin />
          <HistoryPlugin />
        </div>
      </ComposerCitationCommentContext.Provider>
    </ComposerTerminalContextActionsContext.Provider>
  );
}

export const ComposerPromptEditor = forwardRef<
  ComposerPromptEditorHandle,
  ComposerPromptEditorProps
>(function ComposerPromptEditor(
  {
    suggestions,
    value,
    cursor,
    terminalContexts,
    modelMentionLabels,
    disabled,
    placeholder,
    placeholderSuffix,
    className,
    ariaLabel,
    historyMessages,
    onRemoveTerminalContext,
    onChange,
    onCommandKeyDown,
    pageScrollTarget,
    onCitationSubmitAndSend,
    onPaste,
  },
  ref,
) {
  const initialValueRef = useRef(value);
  const initialTerminalContextsRef = useRef(terminalContexts);
  const initialModelMentionLabelsRef = useRef(modelMentionLabels);
  const initialConfig = useMemo<InitialConfigType>(
    () => ({
      namespace: "tabs-composer-editor",
      editable: true,
      nodes: [
        ComposerMentionNode,
        ComposerCitationNode,
        ComposerTerminalContextNode,
        ComposerContextNode,
      ],
      editorState: () => {
        $setComposerEditorPrompt(
          initialValueRef.current,
          initialTerminalContextsRef.current,
          initialModelMentionLabelsRef.current,
        );
      },
      onError: (error) => {
        throw error;
      },
    }),
    [],
  );

  return (
    <LexicalComposer key={COMPOSER_EDITOR_HMR_KEY} initialConfig={initialConfig}>
      <ComposerPromptEditorInner
        suggestions={suggestions}
        value={value}
        cursor={cursor}
        terminalContexts={terminalContexts}
        modelMentionLabels={modelMentionLabels}
        disabled={disabled}
        ariaLabel={ariaLabel}
        placeholder={placeholder}
        placeholderSuffix={placeholderSuffix}
        {...(historyMessages !== undefined ? { historyMessages } : {})}
        onRemoveTerminalContext={onRemoveTerminalContext}
        onChange={onChange}
        onPaste={onPaste}
        pageScrollTarget={pageScrollTarget}
        {...(onCitationSubmitAndSend ? { onCitationSubmitAndSend } : {})}
        editorRef={ref}
        {...(onCommandKeyDown ? { onCommandKeyDown } : {})}
        {...(className ? { className } : {})}
      />
    </LexicalComposer>
  );
});
