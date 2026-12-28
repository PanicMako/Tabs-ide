import { useEffect, useRef, type PointerEvent } from "react";
import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { connectedEnvironmentApi } from "../../connection/environmentApiRegistry";
import { subscribeThreadProjection } from "../../connection/threadProjectionSubscriptions";

// The subscription cache already holds a released projection for 1.5s and caps idle entries.
export function useThreadIntentPrefetch(
  environmentId: EnvironmentId | undefined,
  threadId: ThreadId,
  active: boolean,
) {
  const timer = useRef<number | undefined>(undefined);
  const release = useRef<(() => void) | undefined>(undefined);
  const cancel = () => {
    window.clearTimeout(timer.current);
    release.current?.();
    release.current = undefined;
  };
  useEffect(() => cancel, [active, environmentId, threadId]);
  const start = () => {
    window.clearTimeout(timer.current);
    if (active || !environmentId || release.current) return;
    const api = connectedEnvironmentApi(environmentId);
    if (api)
      release.current = subscribeThreadProjection(api, threadId, () => {}, true, { environmentId });
  };
  return {
    onPointerEnter(event: PointerEvent) {
      if (event.pointerType !== "mouse" || active || event.buttons !== 0) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(start, 150);
    },
    onPointerDown(event: PointerEvent) {
      if (event.pointerType === "mouse" && event.button === 0 && !event.shiftKey) start();
    },
    onPointerLeave: cancel,
    onPointerCancel: cancel,
  };
}
