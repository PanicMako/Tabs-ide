import { memo, useEffect, useSyncExternalStore } from "react";
import { PauseIcon, PlayIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { useT } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  readAloudController,
  toastReadAloudError,
  type LocalReadAloudController,
  type ReadAloudStartOptions,
} from "./readAloud";
import { READ_ALOUD_SPEEDS, type ReadAloudSpeed } from "./readAloudText";

export interface ReadAloudButtonProps {
  readonly id: string;
  readonly text: string;
  readonly scopeKey?: string | null | undefined;
  readonly streaming?: boolean | undefined;
  readonly allowWhileStreaming?: boolean | undefined;
  readonly skipCodeBlocks?: boolean | undefined;
  readonly language?: string | undefined;
  readonly voiceURI?: string | undefined;
  readonly className?: string | undefined;
  readonly controller?: LocalReadAloudController | undefined;
}

/**
 * Stops active speech belonging to `scopeKey` when switching threads or unmounting the timeline.
 * Use at the timeline/view level rather than per-row so virtualized scrolling does not interrupt speech.
 */
export function useReadAloudCleanup(
  scopeKey: string | null | undefined,
  controller: LocalReadAloudController = readAloudController,
) {
  useEffect(() => {
    if (!scopeKey) return;
    return () => {
      controller.stopScope(scopeKey);
    };
  }, [controller, scopeKey]);
}

/** Accessible per-response local read-aloud controls (play, pause/resume, stop). */
export const ReadAloudButton = memo(function ReadAloudButton({
  id,
  text,
  scopeKey,
  streaming = false,
  allowWhileStreaming = false,
  skipCodeBlocks = true,
  language,
  voiceURI,
  className,
  controller = readAloudController,
}: ReadAloudButtonProps) {
  const t = useT();
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  if (!controller.isSupported()) {
    return null;
  }

  const isCurrent = state.id === id && (scopeKey === undefined || scopeKey === state.scopeKey);
  const isPlaying = isCurrent && state.status === "playing";
  const isPaused = isCurrent && state.status === "paused";
  const isActive = isPlaying || isPaused;
  const error = isCurrent && state.status === "error" ? state.error : undefined;
  const blockedWhileStreaming = streaming && !allowWhileStreaming;
  const hasText = text.trim().length > 0;

  const startOptions: ReadAloudStartOptions = {
    skipCodeBlocks,
    ...(scopeKey !== undefined ? { scopeKey } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(voiceURI !== undefined ? { voiceURI } : {}),
  };

  if (isActive) {
    const toggleLabel = isPaused ? t("Resume reading") : t("Pause reading");
    const stopLabel = t("Stop reading");
    return (
      <div
        role="group"
        aria-label={t("Read aloud controls")}
        data-read-aloud-controls="active"
        className={cn("inline-flex items-center gap-0.5", className)}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={toggleLabel}
                aria-pressed={isPlaying}
                data-read-aloud-action={isPaused ? "resume" : "pause"}
                className="text-foreground motion-reduce:transition-none"
                onClick={() => {
                  if (isPaused) {
                    controller.resume();
                  } else {
                    controller.pause();
                  }
                }}
              />
            }
          >
            {isPaused ? (
              <PlayIcon aria-hidden="true" className="size-3 fill-current" />
            ) : (
              <PauseIcon aria-hidden="true" className="size-3 fill-current" />
            )}
          </TooltipTrigger>
          <TooltipPopup>
            <p>{toggleLabel}</p>
          </TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={stopLabel}
                data-read-aloud-action="stop"
                className="text-muted-foreground hover:text-foreground motion-reduce:transition-none"
                onClick={() => controller.stop()}
              />
            }
          >
            <SquareIcon aria-hidden="true" className="size-2.5 fill-current" />
          </TooltipTrigger>
          <TooltipPopup>
            <p>{stopLabel}</p>
          </TooltipPopup>
        </Tooltip>
      </div>
    );
  }

  const label = t("Read aloud");
  const tooltipText = blockedWhileStreaming
    ? t("Available when response finishes")
    : (error ?? label);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            aria-pressed={false}
            data-read-aloud-action="play"
            disabled={blockedWhileStreaming || !hasText}
            className={cn(
              "text-muted-foreground/50 hover:text-foreground motion-reduce:transition-none",
              error && "text-destructive hover:text-destructive",
              className,
            )}
            onClick={() => {
              controller.start(id, text, startOptions);
              toastReadAloudError(id, t("Could not read aloud"), controller);
            }}
          />
        }
      >
        <Volume2Icon aria-hidden="true" className="size-3" />
      </TooltipTrigger>
      <TooltipPopup>
        <p>{tooltipText}</p>
      </TooltipPopup>
    </Tooltip>
  );
});

export interface ReadAloudBarProps {
  readonly scopeKey?: string | null | undefined;
  readonly className?: string | undefined;
  readonly controller?: LocalReadAloudController | undefined;
}

/**
 * Compact accessible toolbar shown while local read-aloud is active.
 * Pauses automatically when page media begins playing.
 */
export const ReadAloudBar = memo(function ReadAloudBar({
  scopeKey,
  className,
  controller = readAloudController,
}: ReadAloudBarProps) {
  const t = useT();
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const shown =
    (scopeKey === undefined || scopeKey === state.scopeKey) &&
    (state.status === "playing" || state.status === "paused");

  useEffect(() => {
    if (!shown || typeof document === "undefined") return;
    // Media play events do not bubble; capture listener catches audio/video playback starting.
    const pauseForMedia = () => controller.pause();
    document.addEventListener("play", pauseForMedia, true);
    return () => document.removeEventListener("play", pauseForMedia, true);
  }, [controller, shown]);

  if (!shown) return null;

  const isPaused = state.status === "paused";
  const toggleLabel = isPaused ? t("Resume reading") : t("Pause reading");
  const stopLabel = t("Stop reading");
  const statusLabel = isPaused
    ? t("Paused")
    : state.mode === "selection"
      ? t("Reading selection")
      : t("Reading aloud");

  return (
    <div
      role="toolbar"
      aria-label={t("Read aloud")}
      data-read-aloud-bar="true"
      className={cn(
        "flex items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5 text-xs text-foreground",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={toggleLabel}
                aria-pressed={!isPaused}
                className="motion-reduce:transition-none"
                onClick={() => (isPaused ? controller.resume() : controller.pause())}
              />
            }
          >
            {isPaused ? (
              <PlayIcon aria-hidden="true" className="size-3 fill-current" />
            ) : (
              <PauseIcon aria-hidden="true" className="size-3 fill-current" />
            )}
          </TooltipTrigger>
          <TooltipPopup>
            <p>{toggleLabel}</p>
          </TooltipPopup>
        </Tooltip>
        <span aria-live="polite" className="min-w-0 truncate font-medium">
          {statusLabel}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Select
          value={String(state.speed)}
          onValueChange={(value) => {
            const next = Number(value) as ReadAloudSpeed;
            if (READ_ALOUD_SPEEDS.includes(next)) {
              controller.setSpeed(next);
            }
          }}
        >
          <SelectTrigger
            size="xs"
            variant="ghost"
            aria-label={t("Read-aloud speed")}
            className="w-16"
          >
            <SelectValue>{state.speed}×</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {READ_ALOUD_SPEEDS.map((speed) => (
              <SelectItem key={speed} value={String(speed)}>
                {speed}×
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={stopLabel}
                className="motion-reduce:transition-none"
                onClick={() => controller.stop()}
              />
            }
          >
            <SquareIcon aria-hidden="true" className="size-2.5 fill-current" />
          </TooltipTrigger>
          <TooltipPopup>
            <p>{stopLabel}</p>
          </TooltipPopup>
        </Tooltip>
      </div>
    </div>
  );
});
