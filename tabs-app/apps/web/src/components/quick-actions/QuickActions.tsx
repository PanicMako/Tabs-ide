import { useEnvironmentKind } from "~/connection/environmentApiRegistry";
import { useTeammatesData } from "../teammates/useTeammates";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useSettings } from "~/hooks/useSettings";
import { useKeybindings } from "~/state/settings";
import { resolveShortcutCommand } from "~/keybindings";
import {
  DEFAULT_SUB_ACTIONS,
  normalizeLauncherDesign,
  clampLauncher,
  orderedActions,
  isGlanceAction,
  KEEP_LAUNCHER_OPEN,
  type GlanceId,
  type QuickSubAction,
  type QuickAction,
  type QuickActionId,
  type LauncherDesign,
} from "./actions";
import { RadialLauncher, type FlyoutShape, type ProjectPicker } from "./RadialActions";
import { useLauncherExtraActions } from "./terminalQuickCommandActions";
import { QuickGlance } from "./QuickGlance";
import { awaySummaryLine, deriveAwaySummary } from "./glanceLogic";
import { useAtomValue } from "@effect/atom-react";
import { projectsAtom, threadsAtom } from "~/state/threads";
import { toastManager } from "../ui/toast";

/** Coming back after at least this long offers the away summary. */
const AWAY_THRESHOLD_MS = 15 * 60 * 1000;
const EXIT_DURATION_MS = 90;
const FOCUSED_ACTIONS = new Set<QuickActionId>([
  "attach-surface",
  "browser-my-turn",
  "browser-stop",
  "review-browser-selection",
  "device-my-turn",
  "device-stop",
  "native-window-my-turn",
  "native-window-stop",
]);
import "./quick-actions.css";

export interface ActionContext {
  execute: (
    id: QuickActionId,
    query: string,
    source?: HTMLElement | null,
  ) => Promise<void | typeof KEEP_LAUNCHER_OPEN>;
  disabled: (id: QuickActionId) => string | undefined;
}
const Context = createContext<ActionContext | null>(null);
export const useQuickActions = () => useContext(Context);

export function LauncherSurface(props: {
  design: LauncherDesign;
  actions: readonly QuickAction[];
  execute: ActionContext["execute"];
  disabled: ActionContext["disabled"];
  onClose?: () => void;
  preview?: boolean;
  subActions?: readonly QuickSubAction[] | undefined;
  flyoutShape?: FlyoutShape | undefined;
  projectPicker?: ProjectPicker | undefined;
}) {
  return <RadialLauncher {...props} />;
}

export function QuickActionsHost({
  children,
  execute,
  disabled,
  projectPicker,
  environmentId,
}: ActionContext & {
  children: ReactNode;
  projectPicker?: ProjectPicker;
  environmentId?: string | null | undefined;
}) {
  const settings = useSettings((s) => s.quickActions);
  const sessionSearchEnabled = useSettings((s) => s.sessionSearchEnabled);
  const teammatesEnabled = useSettings((s) => s.teammatesEnabled);
  const showTeammates = useEnvironmentKind(environmentId) === "tabs" && teammatesEnabled;
  const teammateName = useTeammatesData().active?.name;
  const keybindings = useKeybindings();
  const extraActions = useLauncherExtraActions();
  const enabled = useRef(settings.enabled);
  enabled.current = settings.enabled;
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ x: 8, y: 8 });
  const [closing, setClosing] = useState(false);
  const [glance, setGlance] = useState<GlanceId | null>(null);
  // The away summary counts from when you last left the window.
  const [awaySince, setAwaySince] = useState(() => Date.now());
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const dismiss = useCallback(() => {
    setClosing(true);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(
      () => {
        setAnchor(null);
        setClosing(false);
        setGlance(null);
      },
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : EXIT_DURATION_MS,
    );
  }, []);
  const open = useCallback((point?: { x: number; y: number }) => {
    if (!enabled.current) return;
    clearTimeout(closeTimer.current);
    setClosing(false);
    setGlance(null);
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !popup.current?.contains(focused)) {
      previousFocus.current = focused;
    }
    setAnchor(point ?? pointer.current ?? { x: window.innerWidth / 2, y: window.innerHeight / 3 });
  }, []);
  useEffect(() => {
    void window.desktopBridge?.setQuickActionsEnabled?.(settings.enabled).catch(() => undefined);
  }, [settings.enabled]);

  // Glance actions open a panel in place of the ring; everything else runs.
  const hostExecute: ActionContext["execute"] = useCallback(
    async (id, query) => {
      if (isGlanceAction(id)) {
        setGlance(id);
        return KEEP_LAUNCHER_OPEN;
      }
      return FOCUSED_ACTIONS.has(id)
        ? execute(id, query, previousFocus.current)
        : execute(id, query);
    },
    [execute],
  );
  const runDirect = useCallback(
    async (id: QuickActionId, query: string) => {
      const source = document.activeElement;
      await execute(id, query, source instanceof HTMLElement ? source : null);
    },
    [execute],
  );

  // Back after a while: offer what happened, without opening anything unasked.
  const threads = useAtomValue(threadsAtom);
  const projects = useAtomValue(projectsAtom);
  const awayContext = useRef({ threads, projects });
  awayContext.current = { threads, projects };
  useEffect(() => {
    if (!settings.enabled) return;
    let leftAt: number | null = null;
    const leave = () => {
      leftAt ??= Date.now();
    };
    const back = () => {
      if (document.visibilityState === "hidden" || leftAt === null) return;
      const since = leftAt;
      leftAt = null;
      if (Date.now() - since < AWAY_THRESHOLD_MS) return;
      const names = new Map(
        awayContext.current.projects.map((project) => [project.id as string, project.name]),
      );
      const line = awaySummaryLine(deriveAwaySummary(awayContext.current.threads, names, since));
      if (!line) return;
      setAwaySince(since);
      toastManager.add({
        type: "info",
        title: "While you were away",
        description: line,
        actionProps: {
          children: "View",
          onClick: () => {
            open({ x: window.innerWidth / 2, y: window.innerHeight / 3 });
            setGlance("away");
          },
        },
      });
    };
    const visibility = () => (document.visibilityState === "hidden" ? leave() : back());
    window.addEventListener("blur", leave);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [settings.enabled, open]);
  useEffect(() => {
    if (!settings.enabled && anchor && !closing) dismiss();
  }, [settings.enabled, anchor, closing, dismiss]);
  useEffect(() => {
    if (!settings.enabled) return;
    const move = (event: PointerEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY };
    };
    const key = (event: KeyboardEvent) => {
      if (
        !event.isComposing &&
        resolveShortcutCommand(event, keybindings, {
          context: { terminalFocus: false, terminalOpen: false },
        }) === "quickActions.toggle"
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (anchor && !closing) dismiss();
        else open();
      }
    };
    const gesture = (event: MouseEvent) => {
      if (
        !settings.pointerGesture ||
        !event.altKey ||
        event.button !== 2 ||
        (event.target as Element).closest("input,textarea,[contenteditable],.monaco-editor,.xterm")
      )
        return;
      event.preventDefault();
      open({ x: event.clientX, y: event.clientY });
    };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("keydown", key, true);
    window.addEventListener("contextmenu", gesture);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("contextmenu", gesture);
    };
  }, [anchor, closing, keybindings, settings.enabled, settings.pointerGesture, dismiss, open]);
  useEffect(
    () =>
      window.desktopBridge?.onMenuAction((action) => {
        if (action !== "quick-actions" || !enabled.current) return;
        if (anchor && !closing) {
          dismiss();
          return;
        }
        const getCursor = window.desktopBridge?.getCursorPosition;
        if (getCursor)
          void getCursor()
            .then((point) => open(point))
            .catch(() => open());
        else open();
      }),
    [anchor, closing, dismiss, open],
  );
  useLayoutEffect(() => {
    const dialog = popup.current;
    const focused = document.activeElement;
    if (closing) {
      // The exiting launcher stays mounted for its fade while focus returns to the workspace.
      if (focused === document.body || dialog?.contains(focused)) {
        previousFocus.current?.focus({ preventScroll: true });
      }
    } else if (dialog && !dialog.contains(focused)) {
      // Reopening during the fade reuses the launcher DOM, including its focus target.
      const target =
        dialog.querySelector<HTMLInputElement>(".qa-radial-surface input") ??
        dialog.querySelector<HTMLElement>(".qa-radial-surface") ??
        dialog;
      target.focus({ preventScroll: true });
    }
  }, [anchor, closing]);
  useLayoutEffect(() => {
    if (!anchor || !popup.current) return;
    const place = () => {
      const rect = popup.current!.getBoundingClientRect();
      setPosition(
        clampLauncher(anchor, rect, { width: window.innerWidth, height: window.innerHeight }),
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(popup.current);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, settings.design]);
  return (
    <Context.Provider value={{ execute, disabled }}>
      {children}
      {settings.enabled &&
        anchor &&
        createPortal(
          <div
            className="qa-overlay"
            data-closing={closing}
            data-slot={closing ? undefined : "quick-actions-overlay"}
            inert={closing}
            onPointerDown={(e) => {
              if (!(e.target as Element).closest("button,input")) dismiss();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                dismiss();
              }
              if (e.key === "Tab" && popup.current) {
                const controls = [
                  ...popup.current.querySelectorAll<HTMLElement>("button:not(:disabled),input"),
                ];
                const first = controls[0],
                  last = controls[controls.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                  e.preventDefault();
                  last?.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                  e.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <div
              ref={popup}
              className="qa-popup"
              role="dialog"
              aria-modal="true"
              aria-label="Quick actions"
              tabIndex={-1}
              style={{ left: position.x, top: position.y }}
            >
              {glance ? (
                <QuickGlance
                  glance={glance}
                  awaySince={awaySince}
                  onBack={() => setGlance(null)}
                  onClose={dismiss}
                  run={runDirect}
                />
              ) : (
                <LauncherSurface
                  design={normalizeLauncherDesign(settings.design)}
                  actions={orderedActions(
                    settings.actionOrder,
                    [
                      ...settings.hiddenActions,
                      ...(sessionSearchEnabled ? [] : ["session-search"]),
                      ...(showTeammates ? [] : ["ask-teammate"]),
                    ],
                    settings.customActions,
                    extraActions,
                  ).map(
                    (action): QuickAction =>
                      action.id === "ask-teammate" && teammateName
                        ? ({ ...action, label: `Ask ${teammateName}` } as QuickAction)
                        : action,
                  )}
                  subActions={
                    sessionSearchEnabled
                      ? settings.subActions
                      : (settings.subActions ?? DEFAULT_SUB_ACTIONS).filter(
                          (entry) => entry.actionId !== "session-search",
                        )
                  }
                  flyoutShape={settings.flyoutShape}
                  execute={hostExecute}
                  disabled={disabled}
                  onClose={dismiss}
                  projectPicker={projectPicker}
                />
              )}
            </div>
          </div>,
          document.body,
        )}
    </Context.Provider>
  );
}
