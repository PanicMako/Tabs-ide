import { useCallback, useEffect, useRef, useState } from "react";
import type { DockPreset } from "./DockWorkspace";

export interface DockSaveCommandInput {
  label: string;
  command: string;
  /** Start the new preset as soon as it is part of the saved settings. */
  run: boolean;
}

const SAVE_TIMEOUT_MS = 5000;

interface Queued {
  preset: DockPreset;
  run: boolean;
}

/**
 * Creates presets from commands and starts the ones asked to run. `onCreatePreset` rewrites the
 * whole saved list from what it last saw, so several presets can't be created in one tick without
 * losing all but one: the first is created at once, each next one waits until the previous shows
 * up in `presets`. A preset starts only once it is part of the saved settings, because running
 * earlier would look it up before it exists.
 */
export function useDockPresetBatch({
  presets,
  createPreset,
  runPresets,
}: {
  presets: readonly DockPreset[];
  createPreset: (preset: DockPreset) => void;
  runPresets: (ids: string[]) => void;
}) {
  const queue = useRef<Queued[]>([]);
  const awaiting = useRef<string | null>(null);
  const [runIds, setRunIds] = useState<string[]>([]);
  const createRef = useRef(createPreset);
  createRef.current = createPreset;
  const runRef = useRef(runPresets);
  runRef.current = runPresets;

  const timer = useRef<number | null>(null);
  const createNext = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const next = queue.current.shift();
    if (!next) {
      awaiting.current = null;
      return;
    }
    awaiting.current = next.preset.id;
    if (next.run) setRunIds((ids) => [...ids, next.preset.id]);
    createRef.current(next.preset);
    // A save that never lands (it failed, or settings were reset) must not hold up the rest.
    const id = next.preset.id;
    timer.current = window.setTimeout(() => {
      if (awaiting.current !== id) return;
      setRunIds((ids) => ids.filter((runId) => runId !== id));
      createNext();
    }, SAVE_TIMEOUT_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    if (awaiting.current && presets.some((preset) => preset.id === awaiting.current)) createNext();
  }, [presets, createNext]);

  useEffect(() => {
    if (!runIds.length) return;
    const ready = runIds.filter((id) => presets.some((preset) => preset.id === id));
    if (!ready.length) return;
    setRunIds((ids) => ids.filter((id) => !ready.includes(id)));
    runRef.current(ready);
  }, [runIds, presets]);

  /** Returns the ids of the presets it will create, in order. */
  return useCallback(
    (inputs: readonly DockSaveCommandInput[]) => {
      const created = inputs.map(({ label, command, run }) => ({
        run,
        preset: {
          id: `preset-${crypto.randomUUID()}`,
          label,
          commands: [command.trim()],
          cwd: "",
          env: {},
          autoStart: false,
        } satisfies DockPreset,
      }));
      queue.current.push(...created);
      if (!awaiting.current) createNext();
      return created.map((entry) => entry.preset.id);
    },
    [createNext],
  );
}
