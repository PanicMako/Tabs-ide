import type { EnvironmentId, CommandId, NativeApi, RunId, ThreadId } from "@tabs/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { newCommandId } from "~/lib/utils";
import { toastManager } from "../ui/toast";

const STUCK_AFTER_MS = 5_000;

interface StopAttempt {
  readonly key: string;
  readonly commandId: CommandId;
  readonly status: "requested" | "waiting" | "forcing";
}

/** Tracks Stop against a specific run so a late second click cannot escalate a follow-up. */
export function useChatRunStop(input: {
  readonly api: NativeApi["orchestration"] | undefined;
  readonly environmentId: EnvironmentId | undefined;
  readonly threadId: ThreadId | undefined;
  readonly runId: RunId | undefined;
  readonly running: boolean;
  readonly canForce: boolean;
}) {
  const { api, environmentId, threadId, runId, running, canForce } = input;
  const scopedApi = async () =>
    environmentId ? (await environmentApi(environmentId)).orchestration : api;
  const key =
    running && threadId && runId ? JSON.stringify([environmentId, threadId, runId]) : null;
  const currentKey = useRef(key);
  currentKey.current = key;
  const mounted = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const attempt = useRef<StopAttempt | null>(null);
  const [renderedAttempt, setRenderedAttempt] = useState<StopAttempt | null>(null);

  const writeAttempt = useCallback((next: StopAttempt | null) => {
    attempt.current = next;
    setRenderedAttempt(next);
  }, []);
  const clearTimer = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  const reset = useCallback(() => {
    clearTimer();
    writeAttempt(null);
  }, [clearTimer, writeAttempt]);

  useEffect(() => {
    if (attempt.current?.key !== key) reset();
    return clearTimer;
  }, [clearTimer, key, reset]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const forceStop = async () => {
    const pending = attempt.current;
    if (
      !api ||
      !threadId ||
      !runId ||
      !canForce ||
      pending?.key !== key ||
      key === null ||
      currentKey.current !== key
    )
      return;
    if (pending.status === "forcing") return;
    const forcing = { ...pending, status: "forcing" } as const;
    clearTimer();
    writeAttempt(forcing);
    try {
      const targetApi = await scopedApi();
      if (!targetApi || currentKey.current !== key || attempt.current !== forcing) return;
      const result = await targetApi.forceStopThread({ threadId, runId });
      if (!mounted.current || currentKey.current !== forcing.key || attempt.current !== forcing)
        return;
      reset();
      const status = {
        killed: { title: "Session stopped", description: "The thread's provider process stopped." },
        released: {
          title: "Turn stopped",
          description: "Tabs released the thread's provider session.",
        },
        releasing: {
          title: "Stop requested",
          description: "The provider session is still closing.",
        },
        shared: {
          title: "Turn stopped",
          description: "The shared provider remains available to other threads.",
        },
      }[result.outcome];
      toastManager.add({ type: "info", ...status });
    } catch (error) {
      if (!mounted.current || currentKey.current !== forcing.key || attempt.current !== forcing)
        return;
      if (
        typeof error === "object" &&
        error &&
        "reason" in error &&
        error.reason === "superseded"
      ) {
        reset();
        return;
      }
      writeAttempt({ ...forcing, status: "waiting" });
      toastManager.add({
        type: "error",
        title: "Could not force stop the turn",
        description:
          error instanceof Error ? error.message : "The provider did not confirm the stop.",
      });
    }
  };

  const stop = async () => {
    if (!api || !threadId || !runId || key === null || currentKey.current !== key) return;
    const previous = attempt.current;
    if (previous?.key === key) {
      if (previous.status === "forcing") return;
      if (canForce) {
        await forceStop();
        return;
      }
    }
    const requested = { key, commandId: newCommandId(), status: "requested" } as const;
    writeAttempt(requested);
    clearTimer();
    timer.current = window.setTimeout(() => {
      if (currentKey.current === key && attempt.current === requested) {
        writeAttempt({ ...requested, status: "waiting" });
      }
    }, STUCK_AFTER_MS);
    try {
      const targetApi = await scopedApi();
      if (!targetApi || currentKey.current !== key || attempt.current !== requested) return;
      await targetApi.dispatchCommand({
        type: "run.interrupt",
        commandId: requested.commandId,
        threadId,
        runId,
        holdQueue: true,
      });
    } catch (error) {
      if (
        !mounted.current ||
        currentKey.current !== key ||
        attempt.current?.commandId !== requested.commandId ||
        attempt.current.status === "forcing"
      )
        return;
      reset();
      toastManager.add({
        type: "error",
        title: "Could not interrupt turn",
        description: error instanceof Error ? error.message : "Failed to interrupt running turn.",
      });
    }
  };

  const current = renderedAttempt?.key === key ? renderedAttempt : null;
  return {
    stop,
    forceStop,
    reset: () => {
      if (currentKey.current === key) reset();
    },
    waiting: current?.status === "waiting",
    forcing: current?.status === "forcing",
    canEscalate: canForce && current !== null,
  };
}
