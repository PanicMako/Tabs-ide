import { FitAddon } from "@xterm/addon-fit";
import { openLink } from "../browserLinkTarget";
import {
  Plus,
  PaperclipIcon,
  ClipboardListIcon,
  RotateCcwIcon,
  SquareSplitHorizontal,
  SquareSplitVertical,
  TerminalSquare,
  Trash2,
  XIcon,
} from "lucide-react";
import {
  ProviderInstanceId,
  type ThreadId,
  type NativeApi,
  type TerminalAttachStreamEvent,
  type TerminalSessionSnapshot,
} from "@tabs/contracts";
import { Terminal, type ITheme } from "@xterm/xterm";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { terminalSelectionReviewText, type TerminalContextSelection } from "~/lib/terminalContext";
import { verifyTerminalAttachment } from "~/lib/terminalAttachmentTargets";
import {
  TerminalSelectionReview,
  type TerminalSelectionReviewRequest,
} from "./TerminalSelectionReview";
import { handleTerminalMiddleClick } from "~/lib/terminalMiddleClick";
import { openInPreferredEditor } from "../editorPreferences";
import {
  extractTerminalLinks,
  isTerminalLinkActivation,
  resolvePathLinkTarget,
} from "../terminal-links";
import { useClientSettings, useKeybindings } from "../state/settings";
import {
  resolveShortcutCommand,
  isTerminalClearShortcut,
  shortcutLabelForCommand,
  terminalNavigationShortcutData,
} from "../keybindings";
import {
  DEFAULT_THREAD_TERMINAL_HEIGHT,
  DEFAULT_THREAD_TERMINAL_ID,
  MAX_TERMINALS_PER_GROUP,
  type TerminalSplitDirection,
  type ThreadTerminalGroup,
} from "../types";
import { useQuery } from "@tanstack/react-query";
import { TerminalQuickCommandsMenu } from "./terminal-quick-commands/TerminalQuickCommandsMenu";
import {
  registerTerminalQuickCommandTarget,
  touchTerminalQuickCommandTarget,
} from "../terminalQuickCommandTarget";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { writeSurfaceDrag } from "~/lib/threadSurfaceAttachment";

const MIN_DRAWER_HEIGHT = 180;
const MAX_DRAWER_HEIGHT_RATIO = 0.75;
const MULTI_CLICK_SELECTION_ACTION_DELAY_MS = 260;

function maxDrawerHeight(): number {
  if (typeof window === "undefined") return DEFAULT_THREAD_TERMINAL_HEIGHT;
  return Math.max(MIN_DRAWER_HEIGHT, Math.floor(window.innerHeight * MAX_DRAWER_HEIGHT_RATIO));
}

function clampDrawerHeight(height: number): number {
  const safeHeight = Number.isFinite(height) ? height : DEFAULT_THREAD_TERMINAL_HEIGHT;
  const maxHeight = maxDrawerHeight();
  return Math.min(Math.max(Math.round(safeHeight), MIN_DRAWER_HEIGHT), maxHeight);
}

function writeSystemMessage(terminal: Terminal, message: string): void {
  terminal.write(`\r\n[terminal] ${message}\r\n`);
}

function terminalThemeFromApp(): ITheme {
  const isDark = document.documentElement.classList.contains("dark");
  const rootStyles = getComputedStyle(document.documentElement);
  const background =
    rootStyles.getPropertyValue("--background").trim() || (isDark ? "#141414" : "#f6f5f2");
  const foreground =
    rootStyles.getPropertyValue("--foreground").trim() || (isDark ? "#f5f5f5" : "#3a3936");

  if (isDark) {
    return {
      background,
      foreground,
      cursor: "var(--primary, rgb(180, 203, 255))",
      selectionBackground: "var(--accent-wash-bg, rgba(180, 203, 255, 0.25))",
      scrollbarSliderBackground: "var(--border, rgba(255, 255, 255, 0.1))",
      scrollbarSliderHoverBackground: "rgba(255, 255, 255, 0.18)",
      scrollbarSliderActiveBackground: "rgba(255, 255, 255, 0.22)",
      black: "rgb(24, 30, 38)",
      red: "rgb(255, 122, 142)",
      green: "rgb(134, 231, 149)",
      yellow: "rgb(244, 205, 114)",
      blue: "rgb(137, 190, 255)",
      magenta: "rgb(208, 176, 255)",
      cyan: "rgb(124, 232, 237)",
      white: "rgb(210, 218, 230)",
      brightBlack: "rgb(110, 120, 136)",
      brightRed: "rgb(255, 168, 180)",
      brightGreen: "rgb(176, 245, 186)",
      brightYellow: "rgb(255, 224, 149)",
      brightBlue: "rgb(174, 210, 255)",
      brightMagenta: "rgb(229, 203, 255)",
      brightCyan: "rgb(167, 244, 247)",
      brightWhite: "rgb(244, 247, 252)",
    };
  }

  return {
    background,
    foreground,
    cursor: "var(--primary, rgb(38, 56, 78))",
    selectionBackground: "var(--accent-wash-bg, rgba(37, 63, 99, 0.2))",
    scrollbarSliderBackground: "var(--border, rgba(0, 0, 0, 0.15))",
    scrollbarSliderHoverBackground: "rgba(0, 0, 0, 0.25)",
    scrollbarSliderActiveBackground: "rgba(0, 0, 0, 0.3)",
    black: "rgb(44, 53, 66)",
    red: "rgb(191, 70, 87)",
    green: "rgb(60, 126, 86)",
    yellow: "rgb(146, 112, 35)",
    blue: "rgb(72, 102, 163)",
    magenta: "rgb(132, 86, 149)",
    cyan: "rgb(53, 127, 141)",
    white: "rgb(210, 215, 223)",
    brightBlack: "rgb(112, 123, 140)",
    brightRed: "rgb(212, 95, 112)",
    brightGreen: "rgb(85, 148, 111)",
    brightYellow: "rgb(173, 133, 45)",
    brightBlue: "rgb(91, 124, 194)",
    brightMagenta: "rgb(153, 107, 172)",
    brightCyan: "rgb(70, 149, 164)",
    brightWhite: "rgb(236, 240, 246)",
  };
}

function getTerminalSelectionRect(mountElement: HTMLElement): DOMRect | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const commonAncestor = range.commonAncestorContainer;
  const selectionRoot =
    commonAncestor instanceof Element ? commonAncestor : commonAncestor.parentElement;
  if (!(selectionRoot instanceof Element) || !mountElement.contains(selectionRoot)) {
    return null;
  }

  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 || rect.height > 0,
  );
  if (rects.length > 0) {
    return rects[rects.length - 1] ?? null;
  }

  const boundingRect = range.getBoundingClientRect();
  return boundingRect.width > 0 || boundingRect.height > 0 ? boundingRect : null;
}

export function resolveTerminalSelectionActionPosition(options: {
  bounds: { left: number; top: number; width: number; height: number };
  selectionRect: { right: number; bottom: number } | null;
  pointer: { x: number; y: number } | null;
  viewport?: { width: number; height: number } | null;
}): { x: number; y: number } {
  const { bounds, selectionRect, pointer, viewport } = options;
  const viewportWidth =
    viewport?.width ??
    (typeof window === "undefined" ? bounds.left + bounds.width + 8 : window.innerWidth);
  const viewportHeight =
    viewport?.height ??
    (typeof window === "undefined" ? bounds.top + bounds.height + 8 : window.innerHeight);
  const drawerLeft = Math.round(bounds.left);
  const drawerTop = Math.round(bounds.top);
  const drawerRight = Math.round(bounds.left + bounds.width);
  const drawerBottom = Math.round(bounds.top + bounds.height);
  const preferredX =
    selectionRect !== null
      ? Math.round(selectionRect.right)
      : pointer === null
        ? Math.round(bounds.left + bounds.width - 140)
        : Math.max(drawerLeft, Math.min(Math.round(pointer.x), drawerRight));
  const preferredY =
    selectionRect !== null
      ? Math.round(selectionRect.bottom + 4)
      : pointer === null
        ? Math.round(bounds.top + 12)
        : Math.max(drawerTop, Math.min(Math.round(pointer.y), drawerBottom));
  return {
    x: Math.max(8, Math.min(preferredX, Math.max(viewportWidth - 8, 8))),
    y: Math.max(8, Math.min(preferredY, Math.max(viewportHeight - 8, 8))),
  };
}

export function terminalSelectionActionDelayForClickCount(clickCount: number): number {
  return clickCount >= 2 ? MULTI_CLICK_SELECTION_ACTION_DELAY_MS : 0;
}

export function shouldHandleTerminalSelectionMouseUp(
  selectionGestureActive: boolean,
  button: number,
): boolean {
  return selectionGestureActive && button === 0;
}

/**
 * Lets a host rename the selection menu item and skip the review dialog (Dock adds the
 * selection straight to its clip tray). A shortcut uses an inline action so the terminal
 * keeps focus after selecting text.
 */
export interface TerminalSelectionActionOptions {
  label: string;
  skipReview?: boolean;
  keyboardShortcut?: string;
}

function readTerminalSelection(
  terminal: Terminal,
  terminalId: string,
  terminalLabel: string,
): TerminalContextSelection | null {
  const position = terminal.getSelectionPosition();
  if (!position || !terminal.hasSelection()) return null;
  const text = terminalSelectionReviewText(terminal.getSelection());
  if (!text) return null;
  const lineStart = position.start.y + 1;
  const lineEnd = lineStart + text.split("\n").length - 1;
  return { terminalId, terminalLabel, lineStart, lineEnd, text };
}

interface TerminalViewportProps {
  threadId: ThreadId;
  terminalId: string;
  terminalLabel: string;
  cwd: string;
  runtimeEnv?: Record<string, string>;
  environmentId?: string | null | undefined;
  /** Provider instance whose environment (auth, home dirs) the shell inherits. */
  providerInstanceId?: string | undefined;
  /** Typed into the shell once when this session starts with no history. */
  launchCommand?: string | undefined;
  onSessionExited: () => void;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  selectionAction?: TerminalSelectionActionOptions | undefined;
  focusRequestId: number;
  autoFocus: boolean;
  visible: boolean;
  resizeEpoch: number;
  drawerHeight: number;
}

function TerminalViewport(props: TerminalViewportProps) {
  const connection = useQuery({
    queryKey: ["terminal-environment-api", props.environmentId ?? null],
    queryFn: () => environmentApi(props.environmentId),
    staleTime: Infinity,
  });
  if (!connection.data)
    return (
      <div role="status">
        {connection.error ? "Could not connect terminal" : "Connecting terminal…"}
      </div>
    );
  return (
    <ConnectedTerminalViewport
      key={JSON.stringify([props.environmentId, props.threadId, props.terminalId])}
      {...props}
      api={connection.data}
    />
  );
}

function ConnectedTerminalViewport({
  api,
  threadId,
  terminalId,
  terminalLabel,
  environmentId,
  cwd,
  runtimeEnv,
  providerInstanceId,
  launchCommand,
  onSessionExited,
  onAddTerminalContext,
  selectionAction,
  focusRequestId,
  autoFocus,
  visible,
  resizeEpoch,
  drawerHeight,
}: TerminalViewportProps & { api: NativeApi }) {
  const selectionActionOptionsRef = useRef(selectionAction);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  selectionActionOptionsRef.current = selectionAction;
  const launchCommandRef = useRef(launchCommand);
  launchCommandRef.current = launchCommand;
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const onSessionExitedRef = useRef(onSessionExited);
  const onAddTerminalContextRef = useRef(onAddTerminalContext);
  const terminalLabelRef = useRef(terminalLabel);
  const hasHandledExitRef = useRef(false);
  const selectionPointerRef = useRef<{ x: number; y: number } | null>(null);
  const selectionGestureActiveRef = useRef(false);
  const selectionActionRequestIdRef = useRef(0);
  const selectionActionOpenRef = useRef(false);
  const selectionActionTimerRef = useRef<number | null>(null);
  const [hasClipSelection, setHasClipSelection] = useState(false);
  const [selectionReview, setSelectionReview] = useState<TerminalSelectionReviewRequest | null>(
    null,
  );

  useEffect(() => {
    onSessionExitedRef.current = onSessionExited;
  }, [onSessionExited]);

  useEffect(() => {
    onAddTerminalContextRef.current = onAddTerminalContext;
  }, [onAddTerminalContext]);

  useEffect(() => {
    terminalLabelRef.current = terminalLabel;
  }, [terminalLabel]);

  useEffect(() => {
    if (visible) return;
    terminalRef.current?.blur();
    selectionActionRequestIdRef.current += 1;
    setSelectionReview(null);
  }, [visible]);

  const clipSelection = useCallback(() => {
    const terminal = terminalRef.current;
    if (!visibleRef.current || !terminal) return false;
    const selection = readTerminalSelection(terminal, terminalId, terminalLabelRef.current);
    if (!selection) return false;
    onAddTerminalContextRef.current(selection);
    terminal.clearSelection();
    terminal.focus();
    return true;
  }, [terminalId]);

  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    let disposed = false;
    let snapshotRevision = 0;
    let snapshotInstanceId: string | undefined;
    let displayedInstanceId: string | undefined;
    let selectionShortcutPressed = false;
    // The replacement renderer has no selection until xterm reports one.
    setHasClipSelection(false);

    const fitAddon = new FitAddon();
    const terminal = new Terminal({
      cursorBlink: true,
      lineHeight: 1.2,
      fontSize: 12,
      scrollback: 5_000,
      fontFamily:
        getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() ||
        "monospace",
      theme: terminalThemeFromApp(),
    });
    terminal.loadAddon(fitAddon);
    terminal.open(mount);
    fitAddon.fit();

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;

    const clearSelectionAction = () => {
      selectionActionRequestIdRef.current += 1;
      if (selectionActionTimerRef.current !== null) {
        window.clearTimeout(selectionActionTimerRef.current);
        selectionActionTimerRef.current = null;
      }
    };

    const invalidateSelectionSource = () => {
      snapshotRevision += 1;
      snapshotInstanceId = undefined;
      displayedInstanceId = undefined;
      clearSelectionAction();
      setSelectionReview(null);
    };

    const displaySnapshot = (snapshot: TerminalSessionSnapshot) => {
      invalidateSelectionSource();
      const revision = snapshotRevision;
      snapshotInstanceId = snapshot.status === "running" ? snapshot.instanceId : undefined;
      terminal.clearSelection();
      terminal.write(`\u001bc${snapshot.history}`, () => {
        if (!disposed && snapshotRevision === revision) displayedInstanceId = snapshotInstanceId;
      });
    };

    const readSelectionAction = (): {
      position: { x: number; y: number };
      selection: TerminalSelectionReviewRequest["selection"];
    } | null => {
      const activeTerminal = terminalRef.current;
      const mountElement = containerRef.current;
      if (!visibleRef.current || !displayedInstanceId || !activeTerminal || !mountElement) {
        return null;
      }
      const selection = readTerminalSelection(activeTerminal, terminalId, terminalLabelRef.current);
      if (!selection) return null;
      const bounds = mountElement.getBoundingClientRect();
      const selectionRect = getTerminalSelectionRect(mountElement);
      const position = resolveTerminalSelectionActionPosition({
        bounds,
        selectionRect:
          selectionRect === null
            ? null
            : { right: selectionRect.right, bottom: selectionRect.bottom },
        pointer: selectionPointerRef.current,
      });
      return {
        position,
        selection: {
          ...selection,
          source: {
            environmentId: environmentId ?? null,
            threadId,
            instanceId: displayedInstanceId,
          },
        },
      };
    };

    const showSelectionAction = async () => {
      if (selectionActionOpenRef.current) {
        return;
      }
      const nextAction = readSelectionAction();
      if (!nextAction) {
        clearSelectionAction();
        return;
      }
      const requestId = ++selectionActionRequestIdRef.current;
      selectionActionOpenRef.current = true;
      try {
        const clicked = await api.contextMenu.show(
          [
            {
              id: "review-for-chat",
              label: selectionActionOptionsRef.current?.label ?? "Review selection for chat",
            },
          ],
          nextAction.position,
        );
        if (
          disposed ||
          requestId !== selectionActionRequestIdRef.current ||
          clicked !== "review-for-chat"
        ) {
          return;
        }
        const { selection } = nextAction;
        if (selectionActionOptionsRef.current?.skipReview) {
          onAddTerminalContextRef.current(selection);
          terminal.clearSelection();
          return;
        }
        const { instanceId } = selection.source;
        const revision = snapshotRevision;
        const isSourceDisplayed = () =>
          !disposed && snapshotRevision === revision && displayedInstanceId === instanceId;
        setSelectionReview({
          selection,
          approve: async (isOpen) => {
            if (!isSourceDisplayed()) return false;
            const current = await verifyTerminalAttachment(api.terminal, {
              kind: "terminal",
              threadId,
              terminalId,
              instanceId,
            });
            if (!current || !isOpen() || !isSourceDisplayed()) return false;
            onAddTerminalContextRef.current(selection);
            return true;
          },
        });
        terminal.clearSelection();
      } finally {
        selectionActionOpenRef.current = false;
      }
    };

    const sendTerminalInput = async (data: string, fallbackError: string) => {
      const activeTerminal = terminalRef.current;
      if (!activeTerminal) return;
      try {
        await api.terminal.write({ threadId, terminalId, data });
      } catch (error) {
        writeSystemMessage(activeTerminal, error instanceof Error ? error.message : fallbackError);
      }
    };

    terminal.attachCustomKeyEventHandler((event) => {
      const shortcut = selectionActionOptionsRef.current?.keyboardShortcut;
      if (shortcut && event.key.toLowerCase() === shortcut) {
        if (event.type === "keyup") {
          selectionShortcutPressed = false;
        } else if (
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.shiftKey &&
          !event.isComposing &&
          event.keyCode !== 229
        ) {
          if (event.type === "keydown" && !event.repeat) {
            selectionShortcutPressed = clipSelection();
          }
          if (selectionShortcutPressed) {
            event.preventDefault();
            event.stopPropagation();
            return false;
          }
        }
      }
      const navigationData = terminalNavigationShortcutData(event);
      if (navigationData !== null) {
        event.preventDefault();
        event.stopPropagation();
        void sendTerminalInput(navigationData, "Failed to move cursor");
        return false;
      }

      if (!isTerminalClearShortcut(event)) return true;
      event.preventDefault();
      event.stopPropagation();
      void sendTerminalInput("\u000c", "Failed to clear terminal");
      return false;
    });

    const terminalLinksDisposable = terminal.registerLinkProvider({
      provideLinks: (bufferLineNumber, callback) => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) {
          callback(undefined);
          return;
        }

        const line = activeTerminal.buffer.active.getLine(bufferLineNumber - 1);
        if (!line) {
          callback(undefined);
          return;
        }

        const lineText = line.translateToString(true);
        const matches = extractTerminalLinks(lineText);
        if (matches.length === 0) {
          callback(undefined);
          return;
        }

        callback(
          matches.map((match) => ({
            text: match.text,
            range: {
              start: { x: match.start + 1, y: bufferLineNumber },
              end: { x: match.end, y: bufferLineNumber },
            },
            activate: (event: MouseEvent) => {
              if (!isTerminalLinkActivation(event)) return;

              const latestTerminal = terminalRef.current;
              if (!latestTerminal) return;

              if (match.kind === "url") {
                // Terminal links already need a modifier to activate, so the
                // modifier is not the "system browser" escape hatch here.
                void openLink(match.text).catch((error) => {
                  writeSystemMessage(
                    latestTerminal,
                    error instanceof Error ? error.message : "Unable to open link",
                  );
                });
                return;
              }

              const target = resolvePathLinkTarget(match.text, cwd);
              void openInPreferredEditor(api, target).catch((error) => {
                writeSystemMessage(
                  latestTerminal,
                  error instanceof Error ? error.message : "Unable to open path",
                );
              });
            },
          })),
        );
      },
    });

    const inputDisposable = terminal.onData((data) => {
      void api.terminal
        .write({ threadId, terminalId, data })
        .catch((err) =>
          writeSystemMessage(
            terminal,
            err instanceof Error ? err.message : "Terminal write failed",
          ),
        );
    });

    const selectionDisposable = terminal.onSelectionChange(() => {
      const hasSelection = terminal.hasSelection();
      if (selectionActionOptionsRef.current?.keyboardShortcut) setHasClipSelection(hasSelection);
      if (!hasSelection) clearSelectionAction();
    });

    const handleMouseUp = (event: MouseEvent) => {
      const shouldHandle = shouldHandleTerminalSelectionMouseUp(
        selectionGestureActiveRef.current,
        event.button,
      );
      selectionGestureActiveRef.current = false;
      if (!shouldHandle) return;
      if (selectionActionOptionsRef.current?.keyboardShortcut) {
        // xterm may omit its change event when the same range is selected again.
        setHasClipSelection(terminal.hasSelection());
        return;
      }
      selectionPointerRef.current = { x: event.clientX, y: event.clientY };
      const delay = terminalSelectionActionDelayForClickCount(event.detail);
      selectionActionTimerRef.current = window.setTimeout(() => {
        selectionActionTimerRef.current = null;
        window.requestAnimationFrame(() => {
          void showSelectionAction();
        });
      }, delay);
    };
    const handlePointerDown = (event: PointerEvent) => {
      clearSelectionAction();
      selectionGestureActiveRef.current = event.button === 0;
    };
    const handleAuxClick = (event: MouseEvent) => {
      const activeTerminal = terminalRef.current;
      if (!activeTerminal) return;
      void handleTerminalMiddleClick(event, activeTerminal, {
        readClipboardText: window.desktopBridge?.readClipboardText,
      });
    };
    window.addEventListener("mouseup", handleMouseUp);
    mount.addEventListener("pointerdown", handlePointerDown);
    mount.addEventListener("auxclick", handleAuxClick);

    const themeObserver = new MutationObserver(() => {
      const activeTerminal = terminalRef.current;
      if (!activeTerminal) return;
      activeTerminal.options.theme = terminalThemeFromApp();
      activeTerminal.options.fontFamily =
        getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() ||
        "monospace";
      fitAddonRef.current?.fit();
      activeTerminal.refresh(0, activeTerminal.rows - 1);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });

    let stopOutput: (() => void) | undefined;
    const openTerminal = async () => {
      try {
        const activeTerminal = terminalRef.current;
        const activeFitAddon = fitAddonRef.current;
        if (!activeTerminal || !activeFitAddon) return;
        activeFitAddon.fit();
        const revision = snapshotRevision;
        const snapshot = await api.terminal.open({
          threadId,
          terminalId,
          cwd,
          cols: activeTerminal.cols,
          rows: activeTerminal.rows,
          ...(runtimeEnv ? { env: runtimeEnv } : {}),
          ...(providerInstanceId
            ? { providerInstanceId: ProviderInstanceId.make(providerInstanceId) }
            : {}),
        });
        if (disposed) return;
        if (snapshotRevision !== revision) return;
        // The scoped stream starts with the current snapshot and buffers events during attach.
        // A separate render of the open response would replay output the stream already owns.
        stopOutput = api.terminal.observe({ threadId, terminalId }, handleOutput, {
          onError: (error) => {
            if (disposed) return;
            invalidateSelectionSource();
            writeSystemMessage(terminal, error.message);
          },
        });
        if (
          snapshot.history.length === 0 &&
          launchCommandRef.current &&
          snapshot.status === "running"
        ) {
          // A fresh shell: start the requested program in it. Leaving the
          // shell underneath means quitting the program drops to a prompt in
          // the same directory instead of closing the tab.
          await api.terminal.write({
            threadId,
            terminalId,
            data: `${launchCommandRef.current}\r`,
          });
        }
      } catch (err) {
        if (disposed) return;
        writeSystemMessage(
          terminal,
          err instanceof Error ? err.message : "Failed to open terminal",
        );
      }
    };

    const handleOutput = (event: TerminalAttachStreamEvent) => {
      if (disposed) return;
      const activeTerminal = terminalRef.current;
      if (!activeTerminal) return;

      if (event.type === "output") {
        if (snapshotInstanceId && event.instanceId !== snapshotInstanceId) {
          invalidateSelectionSource();
        }
        activeTerminal.write(event.data);
        clearSelectionAction();
        return;
      }

      if (event.type === "snapshot" || event.type === "restarted") {
        hasHandledExitRef.current = false;
        displaySnapshot(event.snapshot);
        return;
      }

      if (event.type === "cleared") {
        clearSelectionAction();
        activeTerminal.clear();
        activeTerminal.write("\u001bc");
        return;
      }

      if (event.type === "error") {
        invalidateSelectionSource();
        writeSystemMessage(activeTerminal, event.message);
        return;
      }

      if (event.type === "closed") {
        invalidateSelectionSource();
        return;
      }

      if (event.type === "exited") {
        invalidateSelectionSource();
        const details = [
          typeof event.exitCode === "number" ? `code ${event.exitCode}` : null,
          typeof event.exitSignal === "number" ? `signal ${event.exitSignal}` : null,
        ]
          .filter((value): value is string => value !== null)
          .join(", ");
        writeSystemMessage(
          activeTerminal,
          details.length > 0 ? `Process exited (${details})` : "Process exited",
        );
        if (hasHandledExitRef.current) {
          return;
        }
        hasHandledExitRef.current = true;
        window.setTimeout(() => {
          if (disposed || !hasHandledExitRef.current) {
            return;
          }
          onSessionExitedRef.current();
        }, 0);
      }
    };

    const fitTimer = window.setTimeout(() => {
      const activeTerminal = terminalRef.current;
      const activeFitAddon = fitAddonRef.current;
      if (!activeTerminal || !activeFitAddon) return;
      const wasAtBottom =
        activeTerminal.buffer.active.viewportY >= activeTerminal.buffer.active.baseY;
      activeFitAddon.fit();
      if (wasAtBottom) {
        activeTerminal.scrollToBottom();
      }
      void api.terminal
        .resize({
          threadId,
          terminalId,
          cols: activeTerminal.cols,
          rows: activeTerminal.rows,
        })
        .catch(() => undefined);
    }, 30);
    void openTerminal();

    return () => {
      disposed = true;
      window.clearTimeout(fitTimer);
      stopOutput?.();
      inputDisposable.dispose();
      selectionDisposable.dispose();
      terminalLinksDisposable.dispose();
      if (selectionActionTimerRef.current !== null) {
        window.clearTimeout(selectionActionTimerRef.current);
      }
      window.removeEventListener("mouseup", handleMouseUp);
      mount.removeEventListener("pointerdown", handlePointerDown);
      mount.removeEventListener("auxclick", handleAuxClick);
      themeObserver.disconnect();
      terminalRef.current = null;
      fitAddonRef.current = null;
      terminal.dispose();
    };
  }, [
    api,
    clipSelection,
    cwd,
    environmentId,
    runtimeEnv,
    providerInstanceId,
    terminalId,
    threadId,
  ]);

  useEffect(() => {
    if (!autoFocus || !visible) return;
    const terminal = terminalRef.current;
    if (!terminal) return;
    const frame = window.requestAnimationFrame(() => {
      terminal.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [
    api,
    autoFocus,
    cwd,
    environmentId,
    focusRequestId,
    providerInstanceId,
    runtimeEnv,
    terminalId,
    threadId,
    visible,
  ]);

  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    let animationFrameId: number | null = null;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || entry.contentRect.width === 0 || entry.contentRect.height === 0) return;

      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }

      animationFrameId = window.requestAnimationFrame(() => {
        animationFrameId = null;
        const terminal = terminalRef.current;
        const fitAddon = fitAddonRef.current;
        if (!api || !terminal || !fitAddon) return;

        const wasAtBottom = terminal.buffer.active.viewportY >= terminal.buffer.active.baseY;
        fitAddon.fit();
        if (wasAtBottom) {
          terminal.scrollToBottom();
        }
        void api.terminal
          .resize({
            threadId,
            terminalId,
            cols: terminal.cols,
            rows: terminal.rows,
          })
          .catch(() => undefined);
      });
    });

    observer.observe(mount);

    return () => {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
      observer.disconnect();
    };
  }, [api, terminalId, threadId]);
  return (
    <>
      <div className="relative h-full w-full overflow-hidden rounded-none">
        <div ref={containerRef} className="relative h-full w-full" />
        {visible && hasClipSelection && selectionAction?.keyboardShortcut && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="absolute end-3 bottom-3 z-10"
            aria-keyshortcuts={selectionAction.keyboardShortcut.toUpperCase()}
            onPointerDown={(event) => event.preventDefault()}
            onClick={clipSelection}
          >
            <ClipboardListIcon aria-hidden="true" className="size-3.5" />
            {selectionAction.label}
            <kbd aria-hidden="true">{selectionAction.keyboardShortcut.toUpperCase()}</kbd>
          </Button>
        )}
      </div>
      {selectionReview && (
        <TerminalSelectionReview
          request={selectionReview}
          onClose={() => setSelectionReview(null)}
        />
      )}
    </>
  );
}

export interface TerminalLaunchProfile {
  readonly providerInstanceId?: string | null | undefined;
  /**
   * Launch context for this terminal when it differs from the drawer's. Every
   * caller that opens the same terminal must pass the same cwd and env: the
   * server restarts a session whose launch context changes, wiping whatever was
   * running in it.
   */
  readonly cwd?: string | undefined;
  readonly env?: Record<string, string> | undefined;
  readonly command?: string | null | undefined;
}

export interface ThreadTerminalDrawerProps {
  threadId: ThreadId;
  cwd: string;
  runtimeEnv?: Record<string, string>;
  environmentId?: string | null | undefined;
  /**
   * terminalId → how that shell starts: the provider instance whose
   * environment it inherits and a program typed into it on first start.
   */
  launchProfiles?: Record<string, TerminalLaunchProfile> | undefined;
  height: number;
  variant?: "drawer" | "embedded";
  showControls?: boolean;
  autoFocus?: boolean;
  visible?: boolean;
  terminalIds: string[];
  activeTerminalId: string;
  terminalGroups: ReadonlyArray<ThreadTerminalGroup>;
  activeTerminalGroupId: string;
  focusRequestId: number;
  /** Optional map of terminalId → display label (e.g. preset name). */
  terminalLabels?: Record<string, string>;
  attachmentFor?: ((id: string) => File | null) | undefined;
  onAttachFile?: ((file: File | null) => void) | undefined;
  onSplitTerminal?: (direction: TerminalSplitDirection) => void;
  onNewTerminal: () => void;
  splitShortcutLabel?: string | undefined;
  newShortcutLabel?: string | undefined;
  closeShortcutLabel?: string | undefined;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string) => void;
  /** Optional kill/reset callback: closes the current session and opens a fresh one. */
  onKillTerminal?: ((terminalId: string) => void) | undefined;
  onHeightChange: (height: number) => void;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  /** Rename the selection menu item and skip the review dialog (used by Dock). */
  selectionAction?: TerminalSelectionActionOptions | undefined;
}

interface TerminalActionButtonProps {
  label: string;
  className: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
  attachment?: (() => File | null) | undefined;
}

function TerminalActionButton({
  label,
  className,
  onClick,
  disabled = false,
  children,
  attachment,
}: TerminalActionButtonProps) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={
          <button
            type="button"
            draggable={Boolean(attachment)}
            onDragStart={attachment ? (event) => writeSurfaceDrag(event, attachment()) : undefined}
            className={cn("rounded-md", className)}
            onClick={onClick}
            aria-label={label}
            aria-disabled={disabled || undefined}
          />
        }
      >
        {children}
      </PopoverTrigger>
      <PopoverPopup
        tooltipStyle
        side="bottom"
        sideOffset={6}
        align="center"
        className="pointer-events-none select-none"
      >
        {label}
      </PopoverPopup>
    </Popover>
  );
}

export default function ThreadTerminalDrawer({
  threadId,
  cwd,
  runtimeEnv,
  environmentId,
  launchProfiles,
  height,
  variant = "drawer",
  showControls = true,
  autoFocus = true,
  visible = true,
  terminalIds,
  activeTerminalId,
  terminalGroups,
  activeTerminalGroupId,
  focusRequestId,
  terminalLabels,
  attachmentFor,
  onAttachFile,
  onSplitTerminal,
  onNewTerminal,
  splitShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
  onActiveTerminalChange,
  onCloseTerminal,
  onKillTerminal,
  onHeightChange,
  onAddTerminalContext,
  selectionAction,
}: ThreadTerminalDrawerProps) {
  // Streamed output and layout changes must not reconnect a terminal merely
  // because its caller reconstructed an equivalent environment object.
  const runtimeEnvKey = JSON.stringify(runtimeEnv);
  const stableRuntimeEnv = useMemo(() => runtimeEnv, [runtimeEnvKey]);
  const launchProfilesKey = JSON.stringify(launchProfiles ?? null);
  const stableLaunchProfiles = useMemo(() => launchProfiles, [launchProfilesKey]);
  const keybindings = useKeybindings();
  const { confirmTerminalClose } = useClientSettings();
  const [terminalToCloseId, setTerminalToCloseId] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) setTerminalToCloseId(null);
  }, [visible]);
  const requestCloseTerminal = (id: string) => {
    if (confirmTerminalClose) setTerminalToCloseId(id);
    else onCloseTerminal(id);
  };
  const [drawerHeight, setDrawerHeight] = useState(() => clampDrawerHeight(height));
  const [resizeEpoch, setResizeEpoch] = useState(0);
  const drawerHeightRef = useRef(drawerHeight);
  const lastSyncedHeightRef = useRef(clampDrawerHeight(height));
  const onHeightChangeRef = useRef(onHeightChange);
  const resizeStateRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
  } | null>(null);
  const didResizeDuringDragRef = useRef(false);

  const normalizedTerminalIds = useMemo(() => {
    const cleaned = [...new Set(terminalIds.map((id) => id.trim()).filter((id) => id.length > 0))];
    return cleaned.length > 0 ? cleaned : [DEFAULT_THREAD_TERMINAL_ID];
  }, [terminalIds]);

  const resolvedActiveTerminalId = normalizedTerminalIds.includes(activeTerminalId)
    ? activeTerminalId
    : (normalizedTerminalIds[0] ?? DEFAULT_THREAD_TERMINAL_ID);

  const resolvedTerminalGroups = useMemo(() => {
    const validTerminalIdSet = new Set(normalizedTerminalIds);
    const assignedTerminalIds = new Set<string>();
    const usedGroupIds = new Set<string>();
    const nextGroups: ThreadTerminalGroup[] = [];

    const assignUniqueGroupId = (groupId: string): string => {
      if (!usedGroupIds.has(groupId)) {
        usedGroupIds.add(groupId);
        return groupId;
      }
      let suffix = 2;
      while (usedGroupIds.has(`${groupId}-${suffix}`)) {
        suffix += 1;
      }
      const uniqueGroupId = `${groupId}-${suffix}`;
      usedGroupIds.add(uniqueGroupId);
      return uniqueGroupId;
    };

    for (const terminalGroup of terminalGroups) {
      const nextTerminalIds = [
        ...new Set(terminalGroup.terminalIds.map((id) => id.trim()).filter((id) => id.length > 0)),
      ].filter((terminalId) => {
        if (!validTerminalIdSet.has(terminalId)) return false;
        if (assignedTerminalIds.has(terminalId)) return false;
        return true;
      });
      if (nextTerminalIds.length === 0) continue;

      for (const terminalId of nextTerminalIds) {
        assignedTerminalIds.add(terminalId);
      }

      const baseGroupId =
        terminalGroup.id.trim().length > 0
          ? terminalGroup.id.trim()
          : `group-${nextTerminalIds[0] ?? DEFAULT_THREAD_TERMINAL_ID}`;
      nextGroups.push({
        id: assignUniqueGroupId(baseGroupId),
        terminalIds: nextTerminalIds,
        ...(terminalGroup.splitDirection === "vertical"
          ? { splitDirection: "vertical" as const }
          : {}),
      });
    }

    for (const terminalId of normalizedTerminalIds) {
      if (assignedTerminalIds.has(terminalId)) continue;
      nextGroups.push({
        id: assignUniqueGroupId(`group-${terminalId}`),
        terminalIds: [terminalId],
      });
    }

    if (nextGroups.length > 0) {
      return nextGroups;
    }

    return [
      {
        id: `group-${resolvedActiveTerminalId}`,
        terminalIds: [resolvedActiveTerminalId],
      },
    ];
  }, [normalizedTerminalIds, resolvedActiveTerminalId, terminalGroups]);

  const terminalCycleOrder = useMemo(() => {
    const positions = new Map(normalizedTerminalIds.map((id, index) => [id, index]));
    const groupPosition = (group: ThreadTerminalGroup) =>
      Math.min(...group.terminalIds.map((id) => positions.get(id) ?? Number.POSITIVE_INFINITY));
    return resolvedTerminalGroups
      .toSorted((left, right) => groupPosition(left) - groupPosition(right))
      .flatMap((group) => group.terminalIds);
  }, [normalizedTerminalIds, resolvedTerminalGroups]);

  const resolvedActiveGroupIndex = useMemo(() => {
    const indexById = resolvedTerminalGroups.findIndex(
      (terminalGroup) => terminalGroup.id === activeTerminalGroupId,
    );
    if (indexById >= 0) return indexById;
    const indexByTerminal = resolvedTerminalGroups.findIndex((terminalGroup) =>
      terminalGroup.terminalIds.includes(resolvedActiveTerminalId),
    );
    return indexByTerminal >= 0 ? indexByTerminal : 0;
  }, [activeTerminalGroupId, resolvedActiveTerminalId, resolvedTerminalGroups]);

  const activeTerminalGroup = resolvedTerminalGroups[resolvedActiveGroupIndex];
  const visibleTerminalIds = activeTerminalGroup?.terminalIds ?? [resolvedActiveTerminalId];
  const splitVertically = activeTerminalGroup?.splitDirection === "vertical";
  const hasTerminalSidebar = normalizedTerminalIds.length > 1;
  const isSplitView = visibleTerminalIds.length > 1;
  const showGroupHeaders =
    resolvedTerminalGroups.length > 1 ||
    resolvedTerminalGroups.some((terminalGroup) => terminalGroup.terminalIds.length > 1);
  const hasReachedSplitLimit = visibleTerminalIds.length >= MAX_TERMINALS_PER_GROUP;
  const terminalLabelById = useMemo(
    () =>
      new Map(
        normalizedTerminalIds.map((terminalId, index) => [
          terminalId,
          terminalLabels?.[terminalId] ?? `Terminal ${index + 1}`,
        ]),
      ),
    [normalizedTerminalIds, terminalLabels],
  );
  const splitActions = [
    {
      direction: "horizontal",
      label: "Split Terminal Horizontally",
      shortcut: splitShortcutLabel ?? shortcutLabelForCommand(keybindings, "terminal.split"),
      Icon: SquareSplitHorizontal,
    },
    {
      direction: "vertical",
      label: "Split Terminal Vertically",
      shortcut: shortcutLabelForCommand(keybindings, "terminal.splitVertical"),
      Icon: SquareSplitVertical,
    },
  ] as const;
  const newTerminalActionLabel = newShortcutLabel
    ? `New Terminal (${newShortcutLabel})`
    : "New Terminal";
  const closeTerminalActionLabel = closeShortcutLabel
    ? `Close Terminal (${closeShortcutLabel})`
    : "Close Terminal";
  const onSplitTerminalAction = (direction: TerminalSplitDirection) => {
    if (!hasReachedSplitLimit) onSplitTerminal?.(direction);
  };
  const renderSplitActions = (className: string, hoverClassName: string) =>
    onSplitTerminal &&
    splitActions.map(({ direction, label, shortcut, Icon }) => (
      <TerminalActionButton
        key={direction}
        className={cn(
          className,
          hasReachedSplitLimit ? "cursor-not-allowed opacity-45" : hoverClassName,
        )}
        onClick={() => onSplitTerminalAction(direction)}
        disabled={hasReachedSplitLimit}
        label={
          hasReachedSplitLimit
            ? `${label} (max ${MAX_TERMINALS_PER_GROUP} per group)`
            : shortcut
              ? `${label} (${shortcut})`
              : label
        }
      >
        <Icon aria-hidden="true" className="size-3.25" />
      </TerminalActionButton>
    ));
  const onNewTerminalAction = useCallback(() => {
    onNewTerminal();
  }, [onNewTerminal]);

  useEffect(() => {
    onHeightChangeRef.current = onHeightChange;
  }, [onHeightChange]);

  useEffect(() => {
    drawerHeightRef.current = drawerHeight;
  }, [drawerHeight]);

  const syncHeight = useCallback((nextHeight: number) => {
    const clampedHeight = clampDrawerHeight(nextHeight);
    if (lastSyncedHeightRef.current === clampedHeight) return;
    lastSyncedHeightRef.current = clampedHeight;
    onHeightChangeRef.current(clampedHeight);
  }, []);

  useEffect(() => {
    const clampedHeight = clampDrawerHeight(height);
    setDrawerHeight(clampedHeight);
    drawerHeightRef.current = clampedHeight;
    lastSyncedHeightRef.current = clampedHeight;
  }, [height, threadId]);

  const handleResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    didResizeDuringDragRef.current = false;
    resizeStateRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: drawerHeightRef.current,
    };
  }, []);

  const handleResizePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const resizeState = resizeStateRef.current;
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    event.preventDefault();
    const clampedHeight = clampDrawerHeight(
      resizeState.startHeight + (resizeState.startY - event.clientY),
    );
    if (clampedHeight === drawerHeightRef.current) {
      return;
    }
    didResizeDuringDragRef.current = true;
    drawerHeightRef.current = clampedHeight;
    setDrawerHeight(clampedHeight);
  }, []);

  const handleResizePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const resizeState = resizeStateRef.current;
      if (!resizeState || resizeState.pointerId !== event.pointerId) return;
      resizeStateRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!didResizeDuringDragRef.current) {
        return;
      }
      syncHeight(drawerHeightRef.current);
      setResizeEpoch((value) => value + 1);
    },
    [syncHeight],
  );

  useEffect(() => {
    const onWindowResize = () => {
      const clampedHeight = clampDrawerHeight(drawerHeightRef.current);
      const changed = clampedHeight !== drawerHeightRef.current;
      if (changed) {
        setDrawerHeight(clampedHeight);
        drawerHeightRef.current = clampedHeight;
      }
      if (!resizeStateRef.current) {
        syncHeight(clampedHeight);
      }
      setResizeEpoch((value) => value + 1);
    };
    window.addEventListener("resize", onWindowResize);
    return () => {
      window.removeEventListener("resize", onWindowResize);
    };
  }, [syncHeight]);

  useEffect(() => {
    return () => {
      syncHeight(drawerHeightRef.current);
    };
  }, [syncHeight]);

  // Saved quick commands are typed into whichever terminal was focused last.
  const quickCommandKey = useId();
  const quickCommandTarget = useMemo(
    () => ({
      threadId,
      terminalId: resolvedActiveTerminalId,
      environmentId: environmentId ?? null,
    }),
    [environmentId, resolvedActiveTerminalId, threadId],
  );
  useEffect(
    () =>
      visible ? registerTerminalQuickCommandTarget(quickCommandKey, quickCommandTarget) : undefined,
    [quickCommandKey, quickCommandTarget, visible],
  );

  const activeAttachment = attachmentFor
    ? () => attachmentFor(resolvedActiveTerminalId)
    : undefined;

  return (
    <aside
      data-terminal-thread-id={threadId}
      data-terminal-environment-id={environmentId ?? ""}
      data-terminal-id={resolvedActiveTerminalId}
      className={
        variant === "embedded"
          ? "thread-terminal-drawer relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
          : "thread-terminal-drawer relative flex min-w-0 shrink-0 flex-col overflow-hidden border-t border-border/80 bg-background"
      }
      style={variant === "embedded" ? undefined : { height: `${drawerHeight}px` }}
      onKeyDownCapture={(event) => {
        if (!(event.target instanceof HTMLElement) || !event.target.closest(".xterm")) return;
        const command = resolveShortcutCommand(event.nativeEvent, keybindings, {
          context: { terminalFocus: true, terminalOpen: true },
        });
        if (
          onSplitTerminal &&
          (command === "terminal.split" || command === "terminal.splitVertical")
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) {
            onSplitTerminalAction(command === "terminal.splitVertical" ? "vertical" : "horizontal");
          }
          return;
        }
        if (
          command !== "terminal.previous" &&
          command !== "terminal.next" &&
          command !== "terminal.close"
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (command === "terminal.close") {
          if (!event.repeat) requestCloseTerminal(resolvedActiveTerminalId);
          return;
        }
        const index = terminalCycleOrder.indexOf(resolvedActiveTerminalId);
        const offset = command === "terminal.previous" ? -1 : 1;
        const next =
          terminalCycleOrder[
            (index + offset + terminalCycleOrder.length) % terminalCycleOrder.length
          ];
        if (next) onActiveTerminalChange(next);
      }}
      onFocusCapture={() => touchTerminalQuickCommandTarget(quickCommandKey)}
      onPointerDownCapture={() => touchTerminalQuickCommandTarget(quickCommandKey)}
    >
      {variant === "drawer" ? (
        <div
          className="absolute inset-x-0 top-0 z-20 h-1.5 cursor-row-resize"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
        />
      ) : null}

      {visible && showControls && !hasTerminalSidebar && (
        <div className="pointer-events-none absolute right-2 top-2 z-20">
          <div className="pointer-events-auto inline-flex items-center rounded-control [&>*:first-child]:rounded-l-control [&>*:last-child]:rounded-r-control border border-border/80 bg-background/70">
            {activeAttachment && onAttachFile && (
              <TerminalActionButton
                className="border-r border-border/80 p-1 text-foreground/90 transition-colors hover:bg-accent"
                label="Attach terminal to thread"
                attachment={activeAttachment}
                onClick={() => onAttachFile(activeAttachment())}
              >
                <PaperclipIcon className="size-3.25" />
              </TerminalActionButton>
            )}
            {renderSplitActions("p-1 text-foreground/90 transition-colors", "hover:bg-accent")}
            <TerminalQuickCommandsMenu
              target={quickCommandTarget}
              className="border-l border-border/80 p-1 text-foreground/90 transition-colors hover:bg-accent"
            />
            <div className="h-4 w-px bg-border/80" />
            <TerminalActionButton
              className="p-1 text-foreground/90 transition-colors hover:bg-accent"
              onClick={onNewTerminalAction}
              label={newTerminalActionLabel}
            >
              <Plus className="size-3.25" />
            </TerminalActionButton>
            {onKillTerminal && (
              <>
                <div className="h-4 w-px bg-border/80" />
                <TerminalActionButton
                  className="p-1 text-amber-500/80 transition-colors hover:bg-amber-500/10 hover:text-amber-500"
                  onClick={() => onKillTerminal(resolvedActiveTerminalId)}
                  label="Reset terminal (kill process and restart)"
                >
                  <RotateCcwIcon className="size-3.25" />
                </TerminalActionButton>
              </>
            )}
            <div className="h-4 w-px bg-border/80" />
            <TerminalActionButton
              className="p-1 text-foreground/90 transition-colors hover:bg-accent"
              onClick={() => requestCloseTerminal(resolvedActiveTerminalId)}
              label={closeTerminalActionLabel}
            >
              <Trash2 className="size-3.25" />
            </TerminalActionButton>
          </div>
        </div>
      )}

      <div className="min-h-0 w-full flex-1">
        <div className={`flex h-full min-h-0 ${hasTerminalSidebar ? "gap-1.5" : ""}`}>
          <div className="min-w-0 flex-1">
            {isSplitView ? (
              <div
                className="grid h-full w-full min-w-0 gap-0 overflow-hidden"
                role="group"
                aria-label={
                  splitVertically ? "Vertical terminal split" : "Horizontal terminal split"
                }
                style={
                  splitVertically
                    ? { gridTemplateRows: `repeat(${visibleTerminalIds.length}, minmax(0, 1fr))` }
                    : {
                        gridTemplateColumns: `repeat(${visibleTerminalIds.length}, minmax(0, 1fr))`,
                      }
                }
              >
                {visibleTerminalIds.map((terminalId) => (
                  <div
                    key={terminalId}
                    className={cn(
                      "min-h-0 min-w-0",
                      splitVertically ? "border-t first:border-t-0" : "border-l first:border-l-0",
                      terminalId === resolvedActiveTerminalId
                        ? "border-border"
                        : "border-border/70",
                    )}
                    onMouseDown={() => {
                      if (terminalId !== resolvedActiveTerminalId) {
                        onActiveTerminalChange(terminalId);
                      }
                    }}
                  >
                    <div className="h-full p-1">
                      <TerminalViewport
                        environmentId={environmentId}
                        threadId={threadId}
                        terminalId={terminalId}
                        terminalLabel={`Terminal ${normalizedTerminalIds.indexOf(terminalId) + 1}`}
                        cwd={stableLaunchProfiles?.[terminalId]?.cwd ?? cwd}
                        {...((stableLaunchProfiles?.[terminalId]?.env ?? stableRuntimeEnv)
                          ? {
                              runtimeEnv:
                                stableLaunchProfiles?.[terminalId]?.env ?? stableRuntimeEnv!,
                            }
                          : {})}
                        providerInstanceId={
                          stableLaunchProfiles?.[terminalId]?.providerInstanceId ?? undefined
                        }
                        launchCommand={stableLaunchProfiles?.[terminalId]?.command ?? undefined}
                        onSessionExited={() => onCloseTerminal(terminalId)}
                        onAddTerminalContext={onAddTerminalContext}
                        selectionAction={selectionAction}
                        focusRequestId={focusRequestId}
                        visible={visible}
                        autoFocus={autoFocus && terminalId === resolvedActiveTerminalId}
                        resizeEpoch={resizeEpoch}
                        drawerHeight={drawerHeight}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="h-full p-1">
                <TerminalViewport
                  environmentId={environmentId}
                  key={resolvedActiveTerminalId}
                  threadId={threadId}
                  terminalId={resolvedActiveTerminalId}
                  terminalLabel={`Terminal ${normalizedTerminalIds.indexOf(resolvedActiveTerminalId) + 1}`}
                  cwd={stableLaunchProfiles?.[resolvedActiveTerminalId]?.cwd ?? cwd}
                  {...((stableLaunchProfiles?.[resolvedActiveTerminalId]?.env ?? stableRuntimeEnv)
                    ? {
                        runtimeEnv:
                          stableLaunchProfiles?.[resolvedActiveTerminalId]?.env ??
                          stableRuntimeEnv!,
                      }
                    : {})}
                  providerInstanceId={
                    stableLaunchProfiles?.[resolvedActiveTerminalId]?.providerInstanceId ??
                    undefined
                  }
                  launchCommand={
                    stableLaunchProfiles?.[resolvedActiveTerminalId]?.command ?? undefined
                  }
                  onSessionExited={() => onCloseTerminal(resolvedActiveTerminalId)}
                  onAddTerminalContext={onAddTerminalContext}
                  selectionAction={selectionAction}
                  focusRequestId={focusRequestId}
                  visible={visible}
                  autoFocus={autoFocus}
                  resizeEpoch={resizeEpoch}
                  drawerHeight={drawerHeight}
                />
              </div>
            )}
          </div>

          {visible && showControls && hasTerminalSidebar && (
            <aside className="flex w-36 min-w-36 flex-col border border-border/70 bg-muted/10">
              <div className="flex h-[22px] items-stretch justify-end border-b border-border/70">
                <div className="inline-flex h-full items-stretch">
                  {renderSplitActions(
                    "inline-flex h-full items-center px-1 text-foreground/90 transition-colors",
                    "hover:bg-accent/70",
                  )}
                  <TerminalQuickCommandsMenu
                    target={quickCommandTarget}
                    className="inline-flex h-full items-center border-l border-border/70 px-1 text-foreground/90 transition-colors hover:bg-accent/70"
                  />
                  <TerminalActionButton
                    className="inline-flex h-full items-center border-l border-border/70 px-1 text-foreground/90 transition-colors hover:bg-accent/70"
                    onClick={onNewTerminalAction}
                    label={newTerminalActionLabel}
                  >
                    <Plus className="size-3.25" />
                  </TerminalActionButton>
                  <TerminalActionButton
                    className="inline-flex h-full items-center border-l border-border/70 px-1 text-foreground/90 transition-colors hover:bg-accent/70"
                    onClick={() => {
                      requestCloseTerminal(resolvedActiveTerminalId);
                    }}
                    label={closeTerminalActionLabel}
                  >
                    <Trash2 className="size-3.25" />
                  </TerminalActionButton>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1">
                {resolvedTerminalGroups.map((terminalGroup, groupIndex) => {
                  const isGroupActive =
                    terminalGroup.terminalIds.includes(resolvedActiveTerminalId);
                  const groupActiveTerminalId = isGroupActive
                    ? resolvedActiveTerminalId
                    : (terminalGroup.terminalIds[0] ?? resolvedActiveTerminalId);

                  return (
                    <div key={terminalGroup.id} className="pb-0.5">
                      {showGroupHeaders && (
                        <button
                          type="button"
                          className={`flex w-full items-center rounded px-1 py-0.5 text-[10px] uppercase tracking-[0.08em] ${
                            isGroupActive
                              ? "bg-accent/70 text-foreground"
                              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                          }`}
                          onClick={() => onActiveTerminalChange(groupActiveTerminalId)}
                        >
                          {terminalGroup.terminalIds.length > 1
                            ? `Split ${groupIndex + 1}`
                            : (terminalLabelById.get(terminalGroup.terminalIds[0] ?? "") ??
                              `Terminal ${groupIndex + 1}`)}
                        </button>
                      )}

                      <div
                        className={showGroupHeaders ? "ml-1 border-l border-border/60 pl-1.5" : ""}
                      >
                        {terminalGroup.terminalIds.map((terminalId) => {
                          const isActive = terminalId === resolvedActiveTerminalId;
                          const closeTerminalLabel = `Close ${
                            terminalLabelById.get(terminalId) ?? "terminal"
                          }${isActive && closeShortcutLabel ? ` (${closeShortcutLabel})` : ""}`;
                          return (
                            <div
                              key={terminalId}
                              className={`group flex items-center gap-1 rounded px-1 py-0.5 text-[11px] ${
                                isActive
                                  ? "bg-accent text-foreground"
                                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                              }`}
                            >
                              {showGroupHeaders && (
                                <span className="text-[10px] text-muted-foreground/80">└</span>
                              )}
                              <button
                                type="button"
                                data-terminal-id={terminalId}
                                draggable={Boolean(attachmentFor)}
                                onDragStart={
                                  attachmentFor
                                    ? (event) => writeSurfaceDrag(event, attachmentFor(terminalId))
                                    : undefined
                                }
                                className="flex min-w-0 flex-1 items-center gap-1 text-left"
                                onClick={() => onActiveTerminalChange(terminalId)}
                              >
                                <TerminalSquare className="size-3 shrink-0" />
                                <span className="truncate">
                                  {terminalLabelById.get(terminalId) ?? "Terminal"}
                                </span>
                              </button>
                              {normalizedTerminalIds.length > 1 && (
                                <Popover>
                                  <PopoverTrigger
                                    openOnHover
                                    render={
                                      <button
                                        type="button"
                                        className="inline-flex size-3.5 items-center justify-center rounded text-xs font-medium leading-none text-muted-foreground opacity-0 transition hover:bg-accent hover:text-foreground group-hover:opacity-100"
                                        onClick={() => requestCloseTerminal(terminalId)}
                                        aria-label={closeTerminalLabel}
                                      />
                                    }
                                  >
                                    <XIcon className="size-2.5" />
                                  </PopoverTrigger>
                                  <PopoverPopup
                                    tooltipStyle
                                    side="bottom"
                                    sideOffset={6}
                                    align="center"
                                    className="pointer-events-none select-none"
                                  >
                                    {closeTerminalLabel}
                                  </PopoverPopup>
                                </Popover>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </aside>
          )}
        </div>
      </div>

      <AlertDialog
        open={!!terminalToCloseId}
        onOpenChange={(open) => {
          if (!open) setTerminalToCloseId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close Terminal?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to close{" "}
              {terminalToCloseId
                ? (terminalLabelById.get(terminalToCloseId) ?? "this terminal")
                : "this terminal"}
              ?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (terminalToCloseId) {
                  onCloseTerminal(terminalToCloseId);
                  setTerminalToCloseId(null);
                }
              }}
            >
              Close Terminal
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}
