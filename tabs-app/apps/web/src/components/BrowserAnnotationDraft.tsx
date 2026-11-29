import {
  MAX_BROWSER_ANNOTATION_COMMENT_LENGTH,
  type DesktopBridge,
  type DesktopBrowserAnnotationDraft,
  type DesktopBrowserAnnotationIdentity,
  type DesktopBrowserAnnotationState,
  type PreviewAnnotationPayload,
} from "@tabs/contracts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MessageResolver } from "../i18n/messages";
import { useT } from "../i18n/I18nProvider";
import {
  cancelComposerDictation,
  composerDictationStatus,
  finishComposerDictationForSend,
} from "../speech/composerDictationSession";
import { useComposerDictation } from "../speech/useComposerDictation";
import { useDictationShortcut, type DictationKeyHandlers } from "../speech/useDictationShortcut";
import { useClientSettings, useKeybindings } from "../state/settings";
import { PreviewAnnotationEditor } from "./PreviewAnnotationEditor";
import { toastManager } from "./ui/toast";

type AnnotationBridge = NonNullable<DesktopBridge["browserAnnotationEditor"]>;

export function BrowserAnnotationDraft(props: {
  annotation: PreviewAnnotationPayload;
  projectId: string;
  sessionId?: string | undefined;
  onCancel: () => void;
  onAttach: (annotation: PreviewAnnotationPayload) => void;
}) {
  const [advanced, setAdvanced] = useState<PreviewAnnotationPayload | null>(null);
  const bridge = window.desktopBridge?.browserAnnotationEditor;
  if (advanced || !bridge) {
    return (
      <PreviewAnnotationEditor
        annotation={advanced ?? props.annotation}
        onCancel={props.onCancel}
        onAttach={props.onAttach}
      />
    );
  }
  return <GuestAnnotationDraft {...props} bridge={bridge} onAdvanced={setAdvanced} />;
}

function GuestAnnotationDraft({
  annotation,
  projectId,
  sessionId,
  bridge,
  onAttach,
  onAdvanced,
  onCancel,
}: {
  annotation: PreviewAnnotationPayload;
  projectId: string;
  sessionId?: string | undefined;
  bridge: AnnotationBridge;
  onAttach: (annotation: PreviewAnnotationPayload) => void;
  onAdvanced: (annotation: PreviewAnnotationPayload) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const keybindings = useKeybindings();
  const voiceEnabled = useClientSettings().voiceInputEnabled;
  const identity = useMemo<DesktopBrowserAnnotationIdentity>(
    () => ({ projectId, sessionId, annotationId: annotation.id }),
    [annotation.id, projectId, sessionId],
  );
  const ownerKey = JSON.stringify(["browser-annotation", projectId, sessionId, annotation.id]);
  const draft = useRef({ text: annotation.comment, start: 0, end: 0 });
  const attaching = useRef(false);
  const keys = useRef<DictationKeyHandlers | null>(null);
  const focused = useRef(false);
  const ownsFocus = useCallback(() => focused.current, []);
  const subscribeKeys = useCallback((handlers: DictationKeyHandlers) => {
    keys.current = handlers;
    return () => {
      if (keys.current === handlers) keys.current = null;
    };
  }, []);
  const update = useCallback(
    (state: DesktopBrowserAnnotationState, next?: DesktopBrowserAnnotationDraft) =>
      bridge.update({ ...state, ...(next ? { draft: next } : {}) }).catch(() => undefined),
    [bridge],
  );
  const voice = useComposerDictation({
    ownerKey,
    label: t("Comment"),
    disabled: !voiceEnabled,
    readDraft: () => ({
      text: draft.current.text,
      selection: { start: draft.current.start, end: draft.current.end },
    }),
    commitDraft(text, selection) {
      if (text.length > MAX_BROWSER_ANNOTATION_COMMENT_LENGTH) {
        toastManager.add({ type: "warning", title: t("Dictated text is too long") });
        return;
      }
      const next = { text, start: selection.start, end: selection.end };
      draft.current = next;
      void update(current.current.state, next);
    },
  });
  const shortcutLabel = useDictationShortcut({
    keybindings,
    speech: {
      ...voice,
      async start() {
        await voice.start();
        if (focused.current) await update(current.current.state);
      },
    },
    disabled: !voiceEnabled,
    terminalOpen: false,
    modelPickerOpen: false,
    previewFocus: true,
    ownsFocus,
    subscribeKeys,
  });
  const state: DesktopBrowserAnnotationState = {
    ...identity,
    available: voiceEnabled && voice.available,
    phase: voice.state.phase,
    status:
      (voice.setup.open
        ? t("Open the full editor to set up voice input.")
        : (voice.state.error ?? composerDictationStatus(voice.state.phase, t))
      )?.slice(0, 250) ?? null,
    shortcutLabel,
  };
  const current = useRef({
    annotation,
    onAttach,
    onAdvanced,
    onCancel,
    t,
    keybindings,
    voice,
    state,
  });
  useLayoutEffect(() => {
    current.current = {
      annotation,
      onAttach,
      onAdvanced,
      onCancel,
      t,
      keybindings,
      voice,
      state,
    };
  });
  useEffect(() => {
    void update(current.current.state);
  }, [state.available, state.phase, state.status, shortcutLabel, update]);

  // The guest editor is leased to this exact picked element and this renderer.
  useEffect(() => {
    let live = true;
    const unsubscribe = bridge.onEvent((event) => {
      if (!live || event.annotationId !== identity.annotationId) return;
      const value = current.current;
      const length = event.draft.text.length;
      draft.current = {
        text: event.draft.text,
        start: Math.min(length, event.draft.start),
        end: Math.min(length, event.draft.end),
      };
      switch (event.action) {
        case "focus":
          focused.current = true;
          void update(value.state);
          break;
        case "blur":
          focused.current = false;
          keys.current?.blur();
          break;
        case "start":
          focused.current = true;
          if (value.state.available) {
            void value.voice.start().finally(() => {
              if (live) void update(current.current.state);
            });
          } else {
            void update(value.state);
          }
          break;
        case "stop":
          void value.voice.stop();
          break;
        case "cancel-dictation":
          value.voice.cancel();
          void update({ ...value.state, phase: "idle", status: null });
          break;
        case "skip-cleanup":
          value.voice.skipCleanup();
          break;
        case "key":
          if (event.key) {
            focused.current = true;
            const key = new KeyboardEvent(event.key.type, { ...event.key, cancelable: true });
            keys.current?.[event.key.type](key);
            if (!key.defaultPrevented && event.key.type === "keydown") void update(value.state);
          }
          break;
        case "edit":
          value.voice.cancel();
          void bridge
            .complete({
              ...identity,
              result: { action: "edit", text: draft.current.text },
            })
            .catch(() => {
              if (live) value.onCancel();
            });
          break;
        case "cancel":
          value.voice.cancel();
          void bridge.complete({ ...identity, result: null }).catch(() => {
            if (live) value.onCancel();
          });
          break;
        case "attach":
          if (attaching.current || value.state.phase === "preparing") break;
          attaching.current = true;
          void (async () => {
            try {
              const pending = finishComposerDictationForSend(ownerKey);
              const text = pending ? await pending : draft.current.text;
              if (live && text !== null && text.length <= MAX_BROWSER_ANNOTATION_COMMENT_LENGTH) {
                await bridge.complete({
                  ...identity,
                  result: { action: "attach", text: text.trim() },
                });
              }
            } catch {
              if (live) value.onCancel();
            } finally {
              attaching.current = false;
            }
          })();
          break;
      }
    });
    const radius = (token: string) => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
      if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem)$/.test(raw)) return 0;
      const value = Number.parseFloat(raw);
      return Math.min(32, raw.endsWith("rem") ? value * 16 : value);
    };
    const value = current.current;
    void bridge
      .open({
        ...identity,
        labels: annotationLabels(value.t),
        keybindings: value.keybindings,
        controlRadius: radius("--radius-control"),
        surfaceRadius: radius("--radius-surface"),
      })
      .catch(() => ({ action: "edit" as const, text: draft.current.text }))
      .then((result) => {
        if (!live) return;
        const value = current.current;
        if (!result) value.onCancel();
        else if (result.action === "edit") {
          value.onAdvanced({ ...value.annotation, comment: result.text });
        } else {
          value.onAttach({ ...value.annotation, comment: result.text });
        }
      });
    const resetFocus = () => {
      focused.current = false;
    };
    window.addEventListener("focus", resetFocus);
    return () => {
      live = false;
      focused.current = false;
      unsubscribe();
      window.removeEventListener("focus", resetFocus);
      cancelComposerDictation(ownerKey);
      void bridge.complete({ ...identity, result: null }).catch(() => undefined);
    };
  }, [bridge, identity, ownerKey, update]);

  return null;
}

function annotationLabels(t: MessageResolver) {
  return {
    title: t("Annotate browser preview"),
    comment: t("Comment"),
    placeholder: t("Describe what should change…"),
    attach: t("Attach to chat"),
    edit: t("Open full editor"),
    cancel: t("Cancel"),
    dictate: t("Dictate"),
    stopDictation: t("Stop dictation"),
    cancelDictation: t("Cancel dictation"),
    skipCleanup: t("Use original transcript"),
  };
}
