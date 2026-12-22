import "./setup-typography.css";
import { ImageIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useWindowControlsInset } from "../../hooks/useWindowControlsInset";
import { cn } from "../../lib/utils";

const captionGap = 8;

export function SetupHeader({
  logoSrc,
  musicPlaying,
  disabled = false,
  onToggleMusic,
  onWallpaper,
  onSkip,
  className,
}: {
  readonly logoSrc: string;
  readonly musicPlaying: boolean;
  readonly disabled?: boolean;
  readonly onToggleMusic: () => void;
  readonly onWallpaper: () => void;
  readonly onSkip: () => void;
  readonly className?: string;
}) {
  const { style: caption } = useWindowControlsInset(0);
  const rowRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const [belowCaption, setBelowCaption] = useState(false);
  const captionWidth = Math.max(caption.paddingLeft, caption.paddingRight);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const header = headerRef.current;
    if (!row || !header || captionWidth === 0) return;

    const update = () => {
      // Measure the gaps around the centered banner before deciding whether it clears the caption.
      const sideSpace = (row.clientWidth - header.offsetWidth) / 2;
      setBelowCaption(sideSpace < captionWidth + captionGap);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(row, { box: "border-box" });
    observer.observe(header, { box: "border-box" });
    return () => observer.disconnect();
  }, [captionWidth]);

  const captionClearance =
    belowCaption && captionWidth > 0 ? (caption.minHeight ?? 0) + captionGap : 0;
  const MusicIcon = musicPlaying ? Volume2Icon : VolumeXIcon;
  const controlClass =
    "inline-flex min-h-9 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full px-2 text-xs sm:px-3 font-medium text-white/90 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50 sm:flex-none";
  return (
    <div
      ref={rowRef}
      className="drag-region relative z-40 flex w-full shrink-0 px-2 pt-[max(0.75rem,var(--setup-caption-clearance))] sm:pt-[max(1rem,var(--setup-caption-clearance))]"
      style={{ "--setup-caption-clearance": `${captionClearance}px` } as CSSProperties}
    >
      <header
        ref={headerRef}
        aria-label="Setup controls"
        className={cn(
          "setup-typography setup-surface no-drag relative mx-auto flex w-full max-w-[960px] flex-wrap items-center justify-between gap-3 rounded-shell border border-white/15 bg-black/75 px-3 py-3 text-white sm:px-5 transition-[transform,opacity] duration-700 ease-in-out",
          className,
        )}
      >
        <div className="flex shrink-0 items-center gap-2.5">
          <img src={logoSrc} alt="" className="size-8 object-contain" />
          <h1 className="setup-brand-title font-normal">Tabs Setup</h1>
        </div>
        <div className="flex w-full items-center gap-1 min-[510px]:w-auto">
          <button
            type="button"
            aria-pressed={musicPlaying}
            disabled={disabled}
            onClick={onToggleMusic}
            title={musicPlaying ? "Pause background music" : "Play background music"}
            className={cn(controlClass, "sm:min-w-28", musicPlaying && "bg-white/10")}
          >
            <MusicIcon aria-hidden="true" className="size-3.5" />
            Music {musicPlaying ? "on" : "off"}
          </button>
          <button type="button" disabled={disabled} onClick={onWallpaper} className={controlClass}>
            <ImageIcon aria-hidden="true" className="size-3.5" />
            Wallpaper
          </button>
          <button type="button" disabled={disabled} onClick={onSkip} className={controlClass}>
            Skip setup
          </button>
        </div>
      </header>
    </div>
  );
}
