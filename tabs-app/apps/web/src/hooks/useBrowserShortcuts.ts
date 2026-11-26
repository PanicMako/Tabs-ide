import { useEffect, useEffectEvent, type KeyboardEvent, type RefObject } from "react";
import type { DesktopBrowserShortcutCommand } from "@tabs/contracts";
import { isBrowserShortcutCommand } from "@tabs/shared/keybindings";
import { resolveShortcutCommand } from "~/keybindings";
import { useKeybindings } from "~/state/settings";

export function useBrowserShortcuts({
  root,
  projectId,
  sessionId,
  terminalOpen = false,
  handle,
}: {
  root: RefObject<HTMLDivElement | null>;
  projectId: string | undefined;
  sessionId: string;
  terminalOpen?: boolean;
  handle: (command: DesktopBrowserShortcutCommand) => boolean;
}): (event: KeyboardEvent<HTMLDivElement>) => void {
  const keybindings = useKeybindings();
  const handleNative = useEffectEvent((command: DesktopBrowserShortcutCommand) => {
    if (root.current?.getClientRects().length) handle(command);
  });
  useEffect(() => {
    return window.desktopBridge?.onBrowserShortcut?.((event) => {
      if (event.projectId === projectId && event.sessionId === sessionId) {
        handleNative(event.command);
      }
    });
  }, [projectId, sessionId]);

  return (event) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: { previewFocus: true, previewOpen: true, shellChromeFocus: true, terminalOpen },
    });
    if (!isBrowserShortcutCommand(command) || (!event.repeat && !handle(command))) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
