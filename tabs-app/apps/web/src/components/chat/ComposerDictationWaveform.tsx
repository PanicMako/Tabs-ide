import { useComposerDictationSession } from "~/speech/composerDictationSession";
import "./composer-dictation.css";

const barHeights = [0.5, 0.82, 1, 0.72, 0.46];

/** Subscribe here so changing microphone levels never rerender the dictation controls. */
export function ComposerDictationWaveform({
  recording,
  reducedMotion,
}: {
  recording: boolean;
  reducedMotion: boolean;
}) {
  const liveLevel = useComposerDictationSession((session) =>
    recording && !reducedMotion ? session.level : 0,
  );
  const level = Math.max(0, Math.min(1, liveLevel));

  return (
    <span
      aria-hidden="true"
      className="composer-dictation-waveform"
      data-mode={recording ? "recording" : "processing"}
      data-reduced-motion={reducedMotion}
    >
      {barHeights.map((height) => (
        <span key={height} style={{ scale: `1 ${0.22 + height * (0.36 + level * 0.42)}` }} />
      ))}
    </span>
  );
}
