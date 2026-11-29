import type { WebContents, WebFrameMain } from "electron";
import {
  DesktopBrowserAnnotationEventSchema,
  type DesktopBrowserAnnotationOpen,
  type DesktopBrowserAnnotationResult,
  type DesktopBrowserAnnotationState,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import {
  BROWSER_ANNOTATION_EVENT,
  BROWSER_ANNOTATION_GUEST_CLOSE,
  BROWSER_ANNOTATION_GUEST_OPEN,
  BROWSER_ANNOTATION_GUEST_UPDATE,
} from "./browserAnnotationChannels";

type Selection = { annotationId: string; owner: WebContents };

type Editor = Selection & {
  frame: WebFrameMain;
  finish: (result: DesktopBrowserAnnotationResult | null) => void;
  ready: boolean;
};

const decodeEvent = Schema.decodeUnknownOption(DesktopBrowserAnnotationEventSchema);

/** The host issues a lease only for an explicit selection on the same guest and renderer. */
export class BrowserAnnotationEditor {
  private readonly selections = new WeakMap<WebContents, Selection>();
  private readonly editors = new WeakMap<WebContents, Editor>();

  selected(contents: WebContents, owner: WebContents, annotationId: string): void {
    this.cancel(contents);
    this.selections.set(contents, { annotationId, owner });
  }

  isOpen(contents: WebContents): boolean {
    return this.editors.has(contents);
  }

  open(
    contents: WebContents,
    owner: WebContents,
    input: DesktopBrowserAnnotationOpen,
  ): Promise<DesktopBrowserAnnotationResult | null> {
    const selection = this.selections.get(contents);
    if (selection?.annotationId !== input.annotationId || selection.owner !== owner) {
      return Promise.resolve(null);
    }
    this.editors.get(contents)?.finish(null);
    return new Promise((resolve) => {
      const onOwnerDestroyed = () => finish(null);
      const onOwnerNavigation = ({
        isMainFrame,
        isSameDocument,
      }: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
        if (isMainFrame && !isSameDocument) finish(null);
      };
      const timeout = setTimeout(() => {
        if (!editor.ready) finish({ action: "edit", text: "" });
      }, 2_000);
      const finish = (result: DesktopBrowserAnnotationResult | null) => {
        if (this.editors.get(contents) !== editor) return;
        this.editors.delete(contents);
        clearTimeout(timeout);
        owner.removeListener("destroyed", onOwnerDestroyed);
        owner.removeListener("did-start-navigation", onOwnerNavigation);
        try {
          if (!contents.isDestroyed()) {
            editor.frame.send(BROWSER_ANNOTATION_GUEST_CLOSE, input.annotationId);
          }
        } catch {
          // The document may have already gone away.
        }
        if (result && !owner.isDestroyed()) owner.focus();
        resolve(result);
      };
      const frame = contents.mainFrame;
      const editor: Editor = { ...selection, frame, finish, ready: false };
      this.editors.set(contents, editor);
      owner.once("destroyed", onOwnerDestroyed);
      owner.on("did-start-navigation", onOwnerNavigation);
      try {
        frame.send(BROWSER_ANNOTATION_GUEST_OPEN, input);
        contents.focus();
      } catch {
        finish({ action: "edit", text: "" });
      }
    });
  }

  update(contents: WebContents, owner: WebContents, input: DesktopBrowserAnnotationState): void {
    const editor = this.editors.get(contents);
    if (
      editor?.owner === owner &&
      editor.annotationId === input.annotationId &&
      editor.ready &&
      editor.frame === contents.mainFrame
    ) {
      editor.frame.send(BROWSER_ANNOTATION_GUEST_UPDATE, input);
    }
  }

  complete(
    contents: WebContents,
    owner: WebContents,
    annotationId: string,
    result: DesktopBrowserAnnotationResult | null,
  ): void {
    const editor = this.editors.get(contents);
    if (editor?.owner === owner && editor.annotationId === annotationId) editor.finish(result);
  }

  cancel(contents: WebContents): void {
    this.selections.delete(contents);
    this.editors.get(contents)?.finish(null);
  }

  receive(contents: WebContents, frame: WebFrameMain | null, input: unknown): void {
    const editor = this.editors.get(contents);
    if (!editor || frame !== editor.frame || frame !== contents.mainFrame) return;
    const decoded = decodeEvent(input);
    if (decoded._tag === "None") return;
    const event = decoded.value;
    if (event.annotationId !== editor.annotationId) return;
    if (!contents.isFocused() && event.action !== "blur" && event.action !== "cancel") return;
    if (event.action === "focus") editor.ready = true;
    if (!editor.ready || editor.owner.isDestroyed()) return;
    editor.owner.send(BROWSER_ANNOTATION_EVENT, event);
  }
}
