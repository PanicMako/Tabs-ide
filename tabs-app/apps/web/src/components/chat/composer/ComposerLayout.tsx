import gsap from "gsap";
import { CalendarClockIcon, PaperclipIcon, PlusIcon } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useT } from "~/i18n/I18nProvider";
import { cn } from "../../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { usePanelAnimationSettings } from "../../../panelAnimations";
import {
  type ComposerDraftsModel,
  type ComposerQueueModel,
  type ComposerSheetKind,
  ComposerSheet,
  DraftsButton,
  UpNextStrip,
} from "./composerSheets";
import "./composer-layout.css";

/**
 * The live controls the composer arranges. ChatView builds each one once,
 * wired to the real handlers; this layout only decides where they sit.
 */
export interface ComposerSlots {
  readonly banner: ReactNode;
  readonly model: ReactNode;
  readonly runtime: ReactNode;
  /** Build or plan and access in one control, used instead of the sentence when compact. */
  readonly modeAccess?: ReactNode;
  readonly planSidebar: ReactNode;
  readonly contextMeter: ReactNode;
  readonly pendingPanels: ReactNode;
  readonly pendingQuestion?: ReactNode;
  readonly attachments: ReactNode;
  readonly editor: ReactNode;
  readonly dictation: ReactNode;
  readonly primaryAction: ReactNode;
  readonly lengthValidation: ReactNode;
  readonly workspace: ReactNode;
}

export interface ComposerLayoutProps {
  readonly slots: ComposerSlots;
  readonly drafts: ComposerDraftsModel;
  readonly queue?: ComposerQueueModel | undefined;
  readonly cardRef: RefObject<HTMLDivElement | null>;
  readonly controlsRef: RefObject<HTMLDivElement | null>;
  readonly isDragOver: boolean;
  readonly pendingApproval?: boolean;
  /** A narrow composer: the setup sentence and the workspace row drop their filler words. */
  readonly compact?: boolean;
  /** Provider/Overmind frame classes for the card. */
  readonly frameClassName?: string | undefined;
  readonly interactionMode: "default" | "plan";
  readonly onToggleInteractionMode: () => void;
  readonly planRestriction?: string | undefined;
  /** Opens the file picker (images and files). */
  readonly onAttach?: (() => void) | undefined;
  /** Opens the send-later picker; undefined while there is nothing to send. */
  readonly onSchedule?: (() => void) | undefined;
}

/** Build / Plan as a word in the setup sentence. */
function ModeWord(props: {
  readonly interactionMode: "default" | "plan";
  readonly onToggle: () => void;
  readonly restriction?: string | undefined;
}) {
  const t = useT();
  const plan = props.interactionMode === "plan";
  if (props.restriction && !plan) {
    return (
      <span className="composer-joiner" title={props.restriction}>
        {t("builds")}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={props.onToggle}
      className="composer-word"
      title={
        plan
          ? t("Plans first — click to build directly")
          : t("Builds directly — click to plan first")
      }
      aria-label={plan ? t("Plan mode, switch to build") : t("Build mode, switch to plan")}
    >
      {plan ? t("plans") : t("builds")}
    </button>
  );
}

/** Speak or send: dictation and send as one joined control, always in the same corner. */
function SpeakOrSend(props: { readonly slots: ComposerSlots }) {
  const t = useT();
  return (
    <div className="composer-send" role="group" aria-label={t("Speak or send")}>
      <span className="composer-send-mic">{props.slots.dictation}</span>
      {props.slots.primaryAction}
    </div>
  );
}

/** "+": attach and send later stay folded until asked for. Pressing anything else folds them. */
function FoldedTools(props: {
  readonly leading: ReactNode;
  readonly children: ReactNode;
  readonly reducedMotion: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trayId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const trayRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // One thing open at a time: pressing anywhere else (the access picker, the model, the prompt)
  // folds the tools away, and the access picker closes the same way when "+" is pressed.
  useEffect(() => {
    if (!open) return;
    const isInDisclosure = (target: Node | null) =>
      triggerRef.current?.contains(target) || trayRef.current?.contains(target);
    const onClick = (event: MouseEvent) => {
      if (!isInDisclosure(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (isInDisclosure(document.activeElement)) {
        event.preventDefault();
        triggerRef.current?.focus();
      }
      setOpen(false);
    };
    // Let the clicked control activate before the leading buttons slide back.
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Keep the expanded width in the footer layout so revealing the tray cannot wrap the row
  // or move the toggle mid-click. Only the leading tools need to know the tray's width.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const tray = trayRef.current;
    if (!root || !tray) return;
    const syncWidth = () =>
      root.style.setProperty("--composer-fold-width", `${tray.offsetWidth}px`);
    syncWidth();
    const observer = new ResizeObserver(syncWidth);
    observer.observe(tray);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={rootRef}
      className="composer-folded-tools"
      data-open={open}
      data-reduced-motion={props.reducedMotion}
    >
      <div className="composer-fold-leading">{props.leading}</div>
      <button
        ref={triggerRef}
        type="button"
        className="composer-icon-button composer-fold-trigger"
        aria-expanded={open}
        aria-controls={trayId}
        aria-label={open ? t("Hide tools") : t("More: attach, send later")}
        title={open ? t("Hide tools") : t("Attach or send later")}
        onClick={() => setOpen((value) => !value)}
      >
        <PlusIcon className="composer-fold-icon size-4" aria-hidden="true" />
      </button>
      <div
        ref={trayRef}
        id={trayId}
        className="composer-fold-tray"
        aria-hidden={!open}
        inert={!open}
      >
        {props.children}
      </div>
    </div>
  );
}

/** Where the agent works (branch, checkout or worktree), as a labelled row inside the card. */
function WorkspaceRow(props: { readonly slots: ComposerSlots }) {
  const t = useT();
  return (
    <div className="composer-workspace" data-composer-stagger>
      <span className="composer-eyebrow">{t("Runs in")}</span>
      <div className="min-w-0 flex-1">{props.slots.workspace}</div>
    </div>
  );
}

/**
 * The composer: a full-width prompt, then one calm row that reads as a sentence —
 * "[model] builds with [Full access]" — with drafts, the folded tools and speak-or-send
 * beside it, and where the agent runs underneath. Everything lives in one card.
 */
export function ComposerLayout(props: ComposerLayoutProps) {
  const t = useT();
  const { slots } = props;
  const { reducedMotion } = usePanelAnimationSettings();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const queueTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [sheet, setSheet] = useState<ComposerSheetKind | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  const closeQueue = useCallback((restoreFocus?: boolean) => {
    if (restoreFocus) queueTriggerRef.current?.focus();
    setSheet(null);
  }, []);
  const toggleSheet = (kind: ComposerSheetKind) =>
    setSheet((current) => (current === kind ? null : kind));

  // First paint: the card rises in and its controls follow one by one.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || reducedMotion) return;
    const items = root.querySelectorAll("[data-composer-stagger]");
    const timeline = gsap.timeline({ defaults: { ease: "expo.out" } });
    timeline.fromTo(
      root,
      { opacity: 0, y: 14, scale: 0.985 },
      { opacity: 1, y: 0, scale: 1, duration: 0.4, clearProps: "transform,opacity" },
      0,
    );
    if (items.length > 0) {
      timeline.fromTo(
        items,
        { opacity: 0, y: 5 },
        { opacity: 1, y: 0, duration: 0.32, stagger: 0.035, clearProps: "transform,opacity" },
        0.1,
      );
    }
    return () => {
      timeline.progress(1).kill();
    };
  }, [reducedMotion]);

  // Attach takes any file, not only images.
  const attachButton = props.onAttach ? (
    <button
      type="button"
      className="composer-icon-button"
      onClick={props.onAttach}
      aria-label={t("Attach files")}
      title={t("Attach files or images — or drop them on the composer")}
    >
      <PaperclipIcon className="size-4" aria-hidden="true" />
    </button>
  ) : null;
  // Send later stays hoverable while it can't be used, so the tooltip can say why, instead of
  // a dead disabled button that gives no feedback at all.
  const canSendLater = props.onSchedule !== undefined;
  const sendLaterButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className={
              props.compact ? "composer-icon-button composer-schedule-icon" : "composer-textlink"
            }
            aria-disabled={!canSendLater}
            aria-label={canSendLater ? t("Send later") : t("Send later — write a message first")}
            onClick={() => {
              if (canSendLater) props.onSchedule?.();
            }}
          />
        }
      >
        <CalendarClockIcon className="size-3.5" aria-hidden="true" />
        {!props.compact && t("Send later")}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {canSendLater
          ? t("Pick when this message sends. It waits in the queue until then.")
          : t("Write a message first, then choose when it sends.")}
      </TooltipPopup>
    </Tooltip>
  );
  const leadingTools = (
    <>
      {slots.contextMeter}
      <DraftsButton
        drafts={props.drafts}
        open={sheet === "drafts"}
        onToggle={() => toggleSheet("drafts")}
      />
    </>
  );

  return (
    <div ref={rootRef} className="composer">
      {(sheet === "drafts" || (sheet === "queue" && props.queue)) && (
        <ComposerSheet
          kind={sheet}
          drafts={props.drafts}
          queue={props.queue}
          reducedMotion={reducedMotion}
          onClose={sheet === "queue" ? closeQueue : closeSheet}
        />
      )}
      {props.queue && props.queue.items.length > 0 && (
        <UpNextStrip
          queue={props.queue}
          triggerRef={queueTriggerRef}
          open={sheet === "queue"}
          compact={props.compact}
          onToggle={() => toggleSheet("queue")}
          reducedMotion={reducedMotion}
        />
      )}
      {slots.pendingQuestion}
      {props.pendingApproval ? (
        <div
          ref={props.cardRef}
          className="composer-card"
          data-chat-composer-card="true"
          data-shape="preview"
        >
          {slots.pendingPanels}
          <div
            role="group"
            aria-label={t("Approval choices")}
            className={cn(
              "items-stretch justify-end gap-1.5 px-3 py-2.5",
              props.compact
                ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))]"
                : "flex flex-wrap",
            )}
          >
            {slots.primaryAction}
          </div>
        </div>
      ) : slots.pendingQuestion ? (
        <div className="composer-card composer-waiting" data-shape="preview">
          <span role="status" className="min-w-0 text-sm text-muted-foreground">
            {t("Waiting for your answer")}
          </span>
          {slots.primaryAction}
        </div>
      ) : (
        <div
          ref={props.cardRef}
          data-chat-composer-card="true"
          data-shape="preview"
          data-compact={props.compact ? "true" : undefined}
          className={cn(
            "composer-card",
            props.isDragOver && "composer-card-drop",
            props.frameClassName,
          )}
        >
          {slots.banner}
          {slots.pendingPanels}
          <div className="composer-prompt">
            {slots.attachments}
            <div className="min-w-0">{slots.editor}</div>
          </div>
          <div ref={props.controlsRef} data-chat-composer-footer="true" className="composer-row">
            <div className="composer-essentials">
              <span data-composer-stagger>{slots.model}</span>
              {props.compact && slots.modeAccess ? (
                <span data-composer-stagger>{slots.modeAccess}</span>
              ) : (
                <>
                  <span data-composer-stagger>
                    <ModeWord
                      interactionMode={props.interactionMode}
                      onToggle={props.onToggleInteractionMode}
                      restriction={props.planRestriction}
                    />
                  </span>
                  <span className="composer-joiner" data-composer-stagger>
                    {t("with")}
                  </span>
                  <span data-composer-stagger>{slots.runtime}</span>
                </>
              )}
              {slots.planSidebar}
            </div>
            <div className="composer-tools" data-composer-stagger>
              {attachButton || props.queue ? (
                <FoldedTools leading={leadingTools} reducedMotion={reducedMotion}>
                  {attachButton}
                  {props.queue && sendLaterButton}
                </FoldedTools>
              ) : (
                leadingTools
              )}
              <SpeakOrSend slots={slots} />
            </div>
          </div>
          <WorkspaceRow slots={slots} />
          {slots.lengthValidation}
        </div>
      )}
    </div>
  );
}
