import type { ResolvedKeybindingsConfig } from "@tabs/contracts";
import { MicIcon, SkipForwardIcon, SquareIcon, XIcon } from "lucide-react";
import { useRef, type RefObject } from "react";

import { useComposerDictation, type ComposerDictationInput } from "~/speech/useComposerDictation";
import { composerDictationStatus } from "~/speech/composerDictationSession";
import { useDictationShortcut } from "~/speech/useDictationShortcut";
import { useT } from "~/i18n/I18nProvider";
import { useSurfaceMotionSettings } from "~/panelAnimations";
import { useClientSettings } from "~/state/settings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerDictationWaveform } from "./ComposerDictationWaveform";

function formatBytes(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

type ComposerDictationButtonProps = ComposerDictationInput & {
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly terminalOpen: boolean;
  readonly targetRef?: RefObject<HTMLElement | null>;
};

/** Labs: the composer microphone, mounted only once Voice input is switched on. */
export function ComposerDictationButton(props: ComposerDictationButtonProps) {
  const enabled = useClientSettings().voiceInputEnabled;
  return enabled ? <ComposerDictation {...props} /> : null;
}

function ComposerDictation(props: ComposerDictationButtonProps) {
  const t = useT();
  const dictation = useComposerDictation(props);
  const { reducedMotion } = useSurfaceMotionSettings();
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const shortcut = useDictationShortcut({
    keybindings: props.keybindings,
    speech: dictation,
    disabled: props.disabled ?? false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: false,
    ...(props.targetRef ? { targetRef: props.targetRef } : {}),
  });

  if (!dictation.available && !dictation.setup.open) return null;

  const { phase } = dictation.state;
  const recording = phase === "recording";
  const busy = phase === "preparing" || phase === "transcribing" || phase === "post-processing";
  const active = recording || busy;
  const status = composerDictationStatus(phase, t);
  const label = recording
    ? t("Stop dictation")
    : (status ?? (shortcut ? t("Dictate ({shortcut})", { shortcut }) : t("Dictate")));
  const setup = dictation.setup;
  const model = setup.model;
  const progress =
    model && model.size > 0 && model.downloaded !== undefined
      ? Math.min(100, Math.round((model.downloaded / model.size) * 100))
      : null;

  return (
    <>
      <div
        className={active ? "composer-dictation-control" : "inline-flex shrink-0"}
        role={active ? "group" : undefined}
        aria-label={active ? t("Dictation controls") : undefined}
        data-reduced-motion={reducedMotion}
      >
        {status && (
          <span className="sr-only" role="status">
            {status}
          </span>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={primaryRef}
                type="button"
                variant="ghost"
                size="sm"
                className={
                  active
                    ? "gap-2 px-2 text-foreground aria-disabled:cursor-default aria-disabled:hover:bg-transparent sm:px-2"
                    : "shrink-0 px-2 text-muted-foreground hover:text-foreground sm:px-2.5"
                }
                disabled={props.disabled}
                aria-disabled={busy || undefined}
                aria-label={label}
                onClick={() => {
                  if (!busy) void (recording ? dictation.stop() : dictation.start());
                }}
              >
                {recording ? (
                  <SquareIcon aria-hidden="true" className="size-3 fill-current text-destructive" />
                ) : (
                  <MicIcon
                    aria-hidden="true"
                    className={active ? "size-3 text-muted-foreground" : "size-4"}
                  />
                )}
                {active && (
                  <ComposerDictationWaveform recording={recording} reducedMotion={reducedMotion} />
                )}
              </Button>
            }
          />
          <TooltipPopup side="top" className="max-w-72">
            {recording && dictation.preview
              ? `${dictation.preview.committed}${dictation.preview.tentative}`.trim() || label
              : label}
          </TooltipPopup>
        </Tooltip>
        {phase === "post-processing" && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-8 text-muted-foreground hover:text-foreground sm:size-8"
            aria-label={t("Use original transcript")}
            title={t("Use original transcript")}
            onClick={dictation.skipCleanup}
          >
            <SkipForwardIcon aria-hidden="true" className="size-3.5" />
          </Button>
        )}
        {active && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-8 text-muted-foreground hover:text-foreground sm:size-8"
            aria-label={t("Cancel")}
            title={t("Cancel dictation")}
            onClick={() => {
              dictation.cancel();
              primaryRef.current?.focus();
            }}
          >
            <XIcon aria-hidden="true" className="size-3.5" />
          </Button>
        )}
      </div>
      <Dialog open={setup.open} onOpenChange={(open) => !open && setup.close()}>
        <DialogPopup className="max-w-md" closeLabel={t("Close")}>
          <DialogHeader>
            <DialogTitle>{t("Set up voice input")}</DialogTitle>
            <DialogDescription>
              {t("Dictation runs on this device. It needs a speech model the first time.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3 text-sm">
            {model ? (
              <div className="rounded-md border border-border/70 px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium">{model.name}</span>
                  <span className="text-xs text-muted-foreground">{formatBytes(model.size)}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{model.description}</p>
                {setup.downloading && (
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-[width] duration-300"
                      style={{ width: `${progress ?? 0}%` }}
                    />
                  </div>
                )}
              </div>
            ) : (
              !setup.error && <p className="text-muted-foreground">{t("Loading speech models…")}</p>
            )}
            {setup.error && <p className="text-destructive">{t(setup.error)}</p>}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={setup.close}>
              {setup.downloading ? t("Cancel download") : t("Not now")}
            </Button>
            <Button
              type="button"
              disabled={!model || setup.downloading}
              onClick={() => void setup.download()}
            >
              {setup.downloading
                ? progress === null
                  ? t("Downloading…")
                  : t("Downloading {percent}%", { percent: progress })
                : t("Download and start")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
