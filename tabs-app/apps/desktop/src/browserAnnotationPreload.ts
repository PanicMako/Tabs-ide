import type {
  DesktopBrowserAnnotationEvent,
  DesktopBrowserAnnotationOpen,
  DesktopBrowserAnnotationState,
} from "@tabs/contracts";
import { resolveShortcutCommand } from "@tabs/shared/keybindings";
import { ipcRenderer } from "electron";
import {
  BROWSER_ANNOTATION_GUEST_CLOSE,
  BROWSER_ANNOTATION_GUEST_EVENT,
  BROWSER_ANNOTATION_GUEST_OPEN,
  BROWSER_ANNOTATION_GUEST_UPDATE,
} from "./browserAnnotationChannels";

type Editor = {
  id: string;
  host: HTMLElement;
  onKey: (event: KeyboardEvent) => void;
  update: (state: DesktopBrowserAnnotationState) => void;
  close: () => void;
};
let editor: Editor | null = null;

function open(input: DesktopBrowserAnnotationOpen): Editor {
  const labels = input.labels;
  const events = new AbortController();
  const listen = { signal: events.signal };
  const previousFocus = document.activeElement;
  const host = document.createElement("div");
  host.style.setProperty("all", "initial", "important");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    dialog {
      all: initial; box-sizing: border-box; display: block; position: fixed;
      inset: 12px 12px auto auto; margin: 0; width: min(25rem, 100% - 24px);
      padding: 1rem; color-scheme: light dark; color: CanvasText; background: Canvas;
      border: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
      border-radius: ${input.surfaceRadius}px; font: 13px/1.4 system-ui, sans-serif;
      box-shadow: 0 8px 28px rgb(0 0 0 / 25%);
    }
    dialog::backdrop { background: rgb(0 0 0 / 8%); }
    h2 { margin: 0 0 .65rem; font-size: 1rem; }
    label { display: block; font-weight: 550; }
    textarea, button { box-sizing: border-box; border-radius: ${input.controlRadius}px; font: inherit; }
    textarea {
      margin: .3rem 0; width: 100%; min-height: 5rem; max-height: 40vh;
      padding: .45rem; color: FieldText; background: Field;
      border: 1px solid color-mix(in srgb, CanvasText 25%, transparent);
    }
    :focus-visible { outline: 2px solid AccentColor; outline-offset: 2px; }
    button {
      padding: .3rem .5rem; color: ButtonText; background: ButtonFace;
      border: 1px solid color-mix(in srgb, CanvasText 25%, transparent);
    }
    button[type=submit] { background: AccentColor; color: AccentColorText; }
    button:disabled { opacity: .6; }
    form, .actions { display: flex; gap: .45rem; flex-wrap: wrap; align-items: center; }
    label, .status { width: 100%; }
    .status { font-size: .85rem; overflow-wrap: anywhere; }
    .actions { justify-content: flex-end; width: 100%; margin-block-start: .3rem; }
    [hidden] { display: none !important; }
  `;
  const dialog = document.createElement("dialog");
  const title = document.createElement("h2");
  title.id = "tabs-browser-annotation-title";
  title.textContent = labels.title;
  dialog.setAttribute("aria-labelledby", title.id);
  const form = document.createElement("form");
  const label = document.createElement("label");
  label.textContent = labels.comment;
  const comment = document.createElement("textarea");
  comment.maxLength = 20_000;
  comment.rows = 3;
  comment.placeholder = labels.placeholder;
  label.append(comment);

  const status = document.createElement("div");
  status.className = "status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-atomic", "true");
  status.hidden = true;

  const send = (action: DesktopBrowserAnnotationEvent["action"], key?: KeyboardEvent) => {
    if (!host.isConnected || !dialog.open) return;
    const event: DesktopBrowserAnnotationEvent = {
      annotationId: input.annotationId,
      draft: { text: comment.value, start: comment.selectionStart, end: comment.selectionEnd },
      action,
      ...(key && {
        key: {
          type: key.type === "keyup" ? "keyup" : "keydown",
          key: key.key,
          code: key.code,
          metaKey: key.metaKey,
          ctrlKey: key.ctrlKey,
          shiftKey: key.shiftKey,
          altKey: key.altKey,
          repeat: key.repeat,
        },
      }),
    };
    ipcRenderer.send(BROWSER_ANNOTATION_GUEST_EVENT, event);
  };
  let pressedKey: string | null = null;
  let phase: DesktopBrowserAnnotationState["phase"] = "idle";
  let available = false;
  let starting = false;
  const busy = () => phase !== "idle" && phase !== "error";
  const startOrStop = () => {
    if (phase === "recording") {
      send("stop");
    } else if (available && !busy() && !starting) {
      starting = true;
      comment.readOnly = true;
      send("start");
    }
  };
  const button = (name: string, action: () => void) => {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = name;
    control.addEventListener(
      "click",
      (event) => {
        if (event.isTrusted) action();
      },
      listen,
    );
    return control;
  };
  const dictate = button(labels.dictate, startOrStop);
  dictate.hidden = true;
  const skip = button(labels.skipCleanup, () => send("skip-cleanup"));
  skip.hidden = true;
  const cancelVoice = button(labels.cancelDictation, () => send("cancel-dictation"));
  cancelVoice.hidden = true;
  const cancel = button(labels.cancel, () => send("cancel"));
  const edit = button(labels.edit, () => send("edit"));
  const attach = document.createElement("button");
  attach.type = "submit";
  attach.textContent = labels.attach;
  form.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      if (event.isTrusted && !attach.disabled) send("attach");
    },
    listen,
  );
  dialog.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault();
      if (event.isTrusted) send(busy() || starting ? "cancel-dictation" : "cancel");
    },
    listen,
  );
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(cancel, edit, attach);
  form.append(label, dictate, skip, cancelVoice, status, actions);
  dialog.append(title, form);
  root.append(style, dialog);
  document.documentElement.append(host);

  const close = () => {
    events.abort();
    observer.disconnect();
    dialog.close();
    host.remove();
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
  };
  const observer = new MutationObserver(() => {
    // The page can remove the outer host. Release the editor instead of
    // continuing to collect audio for a transcription it can no longer show.
    if (!host.isConnected || !dialog.open) {
      editor = null;
      ipcRenderer.send(BROWSER_ANNOTATION_GUEST_EVENT, {
        annotationId: input.annotationId,
        draft: { text: "", start: 0, end: 0 },
        action: "cancel",
      } satisfies DesktopBrowserAnnotationEvent);
      close();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  try {
    dialog.showModal();
  } catch (error) {
    close();
    throw error;
  }

  window.addEventListener(
    "blur",
    () => {
      pressedKey = null;
      send("blur");
    },
    listen,
  );
  window.addEventListener("focus", () => send("focus"), listen);
  comment.focus({ preventScroll: true });
  send("focus");

  return {
    id: input.annotationId,
    host,
    onKey(event) {
      if (!event.isTrusted || event.isComposing) return;
      const code = event.code || event.key;
      if (event.type === "keyup" && pressedKey === code) {
        pressedKey = null;
        event.preventDefault();
        send("key", event);
      }
      if (event.type !== "keydown") return;
      if (event.key === "Escape") {
        event.preventDefault();
        send(busy() || starting ? "cancel-dictation" : "cancel");
        return;
      }
      if (root.activeElement !== comment) return;
      const platform = navigator.platform;
      const command = resolveShortcutCommand(event, input.keybindings, platform, {
        isMac: /mac/i.test(platform),
        terminalFocus: false,
        terminalOpen: false,
        modelPickerOpen: false,
        previewFocus: true,
        previewOpen: true,
        editableFocus: true,
      });
      if (command === "composer.dictation" && (available || busy())) {
        event.preventDefault();
        if (!event.repeat && !starting) {
          starting = !busy();
          if (starting) comment.readOnly = true;
          pressedKey = code;
          send("key", event);
        }
      } else if (
        event.key === "Enter" &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !attach.disabled
      ) {
        event.preventDefault();
        send("attach");
      }
    },
    update(state) {
      starting = false;
      available = state.available;
      phase = state.phase;
      comment.readOnly = busy();
      if (state.draft) {
        comment.value = state.draft.text;
        comment.setSelectionRange(state.draft.start, state.draft.end);
      }
      const recording = phase === "recording";
      dictate.hidden = !available && !busy();
      dictate.disabled = busy() && !recording;
      dictate.textContent = recording ? labels.stopDictation : labels.dictate;
      dictate.title = state.shortcutLabel ?? "";
      dictate.setAttribute("aria-pressed", String(recording));
      cancelVoice.hidden = !busy();
      skip.hidden = phase !== "post-processing";
      edit.disabled = busy();
      attach.disabled = phase === "preparing";
      status.textContent = state.status ?? "";
      status.hidden = !state.status;
    },
    close,
  };
}

// Install before page scripts. A closed shadow root hides the field, but
// composed DOM events would otherwise expose comments or chords to the page.
for (const type of [
  "keydown",
  "keypress",
  "keyup",
  "beforeinput",
  "input",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "copy",
  "cut",
  "paste",
  "dragstart",
  "dragover",
  "drop",
  "focusin",
  "focusout",
]) {
  window.addEventListener(
    type,
    (event) => {
      if (!editor || event.target !== editor.host) return;
      if (event instanceof KeyboardEvent) editor.onKey(event);
      if (type === "dragstart" || type === "dragover" || type === "drop") event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
}

ipcRenderer.on(BROWSER_ANNOTATION_GUEST_OPEN, (_event, input: DesktopBrowserAnnotationOpen) => {
  editor?.close();
  editor = open(input);
});
ipcRenderer.on(BROWSER_ANNOTATION_GUEST_UPDATE, (_event, input: DesktopBrowserAnnotationState) => {
  if (editor?.id === input.annotationId) editor.update(input);
});
ipcRenderer.on(BROWSER_ANNOTATION_GUEST_CLOSE, (_event, id: string) => {
  if (editor?.id !== id) return;
  editor.close();
  editor = null;
});
