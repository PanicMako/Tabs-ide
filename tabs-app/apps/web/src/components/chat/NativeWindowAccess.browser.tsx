import "../../index.css";
import {
  DESKTOP_PHYSICAL_INPUT_STOPPED,
  EnvironmentId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
  type NativeComputerCommand,
  type NativeComputerState,
} from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { NativeWindowAccess } from "./NativeWindowAccess";
import { toastManager } from "../ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { addSurfaceFileToDraft, nativeWindowAttachmentFile } from "~/lib/threadSurfaceAttachment";
import { usePhysicalInputStore } from "~/lib/agentPhysicalInputStore";
import { subscribeToConfirm } from "~/lib/customConfirm";
import { appAtomRegistry } from "~/state/atomRegistry";
import { readModelStateAtom } from "~/state/readModel";
import type { Thread } from "~/types";
import {
  NATIVE_WINDOW_UPDATED_EVENT,
  requestNativeWindowAttach,
  runNativeWindowHandoff,
  takeNativeWindowDrop,
  type NativeWindowUpdate,
} from "~/lib/nativeWindowHandoff";

const { dispatchCommand, environmentApi, getWsTransport } = vi.hoisted(() => {
  const dispatchCommand = vi.fn(async (_command: unknown) => ({}));
  return {
    dispatchCommand,
    getWsTransport: vi.fn(),
    environmentApi: vi.fn(async (_environmentId?: string | null) => ({
      orchestration: { dispatchCommand },
    })),
  };
});
vi.mock("~/wsNativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/wsNativeApi")>()),
  getWsTransport,
}));
vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentApi,
}));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

function publish(detail: NativeWindowUpdate) {
  window.dispatchEvent(new CustomEvent(NATIVE_WINDOW_UPDATED_EVENT, { detail }));
}

it("attaches one matching window by keyboard and takes, returns, and revokes control", async () => {
  const threadId = ThreadId.make("fixture-thread");
  const environmentId = EnvironmentId.make("native-owner");
  const frame = { x: 100, y: 100, width: 900, height: 640 };
  const first = { id: "first", app: "Example", title: "Duplicate title", pid: 107, frame };
  const second = { ...first, id: "second", frame: { ...frame, x: -900 } };
  let grant: NativeComputerState["grant"] = null;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    switch (input.op) {
      case "list":
        return {
          grant,
          windows: [first, second],
          capabilities: {
            session: "windows",
            windowSelection: true,
            accessibilityActions: true,
            windowCapture: true,
            foregroundInput: true,
            details: "Interactive fixture",
          },
        };
      case "attach":
        grant = {
          window: second,
          selector: "window:approved",
          mode: "agent",
          foreground: input.foreground,
        };
        break;
      case "take":
        if (grant) grant = { ...grant, mode: "user", takeoverId: "takeover-1" };
        break;
      case "resume":
        if (!grant) return { grant };
        grant = { ...grant, mode: "agent" };
        return { grant, continuationId: "native-demo-1" };
      case "revoke":
        grant = null;
        break;
      case "status":
        break;
    }
    return { grant };
  });
  const attachToDraft = vi.fn<(file: File) => void>();
  await render(
    <NativeWindowAccess
      enabled
      location={{ environmentId, projectId: "example", threadId }}
      request={request}
      attachToDraft={attachToDraft}
    />,
  );

  await page.getByRole("button", { name: "Attach desktop window" }).click();
  const window = page.getByRole("radio", { name: /-900, 100/ });
  await expect.element(window).toBeVisible();
  const radio = await window.element();
  (radio as HTMLInputElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(window).toBeChecked();
  await page.getByRole("button", { name: "Allow and attach" }).click();
  await expect
    .element(page.getByRole("button", { name: "Desktop window: Duplicate title" }))
    .toHaveAttribute("title", "Example · PID 107 · 900×640 at -900, 100");
  expect(request).toHaveBeenCalledWith({
    op: "attach",
    threadId,
    windowId: "second",
    reviewedWindow: second,
    replaces: null,
    foreground: false,
  });
  const file = attachToDraft.mock.calls[0]?.[0];
  if (!file) throw new Error("The window was not attached to the draft.");
  expect(file.type).toBe("application/vnd.tabs.surface+json");
  expect(JSON.parse(await file.text())).toMatchObject({
    projectId: "example",
    threadId,
    target: { kind: "native-window", selector: "window:approved" },
  });

  await page.getByRole("button", { name: "My turn" }).click();
  await expect.element(page.getByText("You have control")).toBeVisible();
  await page
    .getByRole("textbox", { name: "Meaning of the demonstrated window step" })
    .fill("Export the selected rows");
  await page.getByRole("button", { name: "Return to agent" }).click();
  await expect.element(page.getByText("Agent has control")).toBeVisible();
  expect(request).toHaveBeenCalledWith({
    op: "resume",
    threadId,
    selector: "window:approved",
    takeoverId: "takeover-1",
    meaning: "Export the selected rows",
  });
  await vi.waitFor(() =>
    expect(dispatchCommand).toHaveBeenCalledExactlyOnceWith({
      type: "message.dispatch",
      commandId: "native-demo-1",
      messageId: "native-demo-1",
      threadId,
      text: expect.stringMatching(
        /computer_list_apps.*handoff note.*computer_read_text.*selectionOnly=true.*Stop if unavailable.*Otherwise take a fresh computer_snapshot with this selector/,
      ),
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      nativeWindowContinuation: true,
    }),
  );
  expect(dispatchCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      text: expect.not.stringMatching(/Example|Duplicate title|Export the selected rows/),
    }),
  );
  expect(environmentApi).toHaveBeenCalledExactlyOnceWith(environmentId);
  expect(request).toHaveBeenLastCalledWith({ op: "status", threadId });
  await page.getByRole("button", { name: "Stop agent" }).click();
  await expect.element(page.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
});

const capabilitiesWindow = {
  id: "desktop-report",
  app: "Example",
  title: "Report",
  pid: 107,
  frame: { x: 8, y: 8, width: 800, height: 600 },
};
const x11Capabilities = {
  session: "x11",
  windowSelection: true,
  accessibilityActions: true,
  windowCapture: true,
  foregroundInput: true,
  details: "X11 AT-SPI accessibility is available. Scoped capture uses the X11 compositor.",
} as const;
const x11Review = { capabilities: x11Capabilities, foregroundReviewId: "x11-review" };
const waylandCapabilities = {
  ...x11Capabilities,
  session: "wayland",
  windowCapture: false,
  foregroundInput: false,
  details: "Wayland AT-SPI accessibility is available. Advertised portals: ScreenCast.",
} as const;
const capabilitiesLocation = {
  projectId: "example",
  environmentId: null,
  threadId: ThreadId.make("native-capabilities"),
};
const physicalInputLabel = /Allow physical mouse and keyboard input/;
const readOnlyGrant = {
  window: capabilitiesWindow,
  selector: "window:read-only",
  mode: "agent",
  readOnly: true,
  foreground: false,
} as const;

it.each(["replace", "slot taken", "new selection", "changed before grant"] as const)(
  "checks the current window slot in a full draft when approving read-only access (%s)",
  async (scenario) => {
    const location = { ...capabilitiesLocation, threadId: ThreadId.make("full-draft") };
    const store = useComposerDraftStore.getState();
    const draft = () => useComposerDraftStore.getState().draftsByThreadId[location.threadId]!;
    const previous = {
      window: { ...capabilitiesWindow, id: "previous", title: "Previous budget" },
      mode: "agent",
      selector: "window:previous",
      foreground: false,
    } as const;
    let grant: NativeComputerState["grant"] = previous;
    addSurfaceFileToDraft(location, nativeWindowAttachmentFile(location, previous));
    const original = draft().files[0]!;
    const unrelated = new File(["file"], "document.txt", { type: "text/plain" });
    const latest = nativeWindowAttachmentFile(location, { ...previous, selector: "window:other" });
    store.addFiles(
      location.threadId,
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) => ({
        type: "file",
        id: `keep-${index}`,
        file: unrelated,
        name: unrelated.name,
        mimeType: unrelated.type,
        sizeBytes: unrelated.size,
      })),
    );
    const keep = draft().files.slice(1);
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === "list")
        return { grant, windows: [capabilitiesWindow], capabilities: x11Capabilities };
      if (input.op === "attachReadOnly") {
        if (scenario === "slot taken") {
          store.removeFile(location.threadId, original.id);
          addSurfaceFileToDraft(location, unrelated);
        }
        if (scenario === "new selection") addSurfaceFileToDraft(location, latest);
        grant = readOnlyGrant;
      }
      if (input.op === "revoke") grant = null;
      return { grant };
    });
    try {
      await render(
        <NativeWindowAccess
          enabled
          location={location}
          request={request}
          prepareThread={async () => {
            store.setPrompt(location.threadId, "Preserve this edit");
            if (scenario === "changed before grant") addSurfaceFileToDraft(location, latest);
          }}
          attachToDraft={(file) => addSurfaceFileToDraft(location, file)}
        />,
      );
      await page.getByRole("button", { name: "Desktop window: Previous budget" }).click();
      await page.getByRole("radio", { name: /Report/ }).click();
      await page.getByRole("checkbox", { name: "Read only" }).click();
      await page.getByRole("button", { name: "Attach read-only" }).click();
      if (scenario === "replace") {
        await expect.element(page.getByText("Agent has read-only access")).toBeVisible();
        expect(draft().files.at(-1)!.name).toMatch(/^Read only · Report/);
        const text = await draft().files.at(-1)!.file.text();
        expect(text).not.toMatch(/Previous budget|window:previous/);
        expect(JSON.parse(text).target).toMatchObject({
          readOnly: true,
          selector: readOnlyGrant.selector,
        });
      } else {
        await expect
          .element(page.getByRole("alert"))
          .toHaveTextContent(
            scenario === "slot taken" ? "Remove an attachment" : "window attachment changed",
          );
        expect(draft().files.at(-1)!.file).toBe(scenario === "slot taken" ? unrelated : latest);
      }
      expect(draft().prompt).toBe("Preserve this edit");
      expect(draft().files).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
      expect(draft().files.slice(0, -1)).toEqual(keep);
      expect(
        request.mock.calls.filter(([command]) => command.op === "attachReadOnly"),
      ).toHaveLength(scenario === "changed before grant" ? 0 : 1);
      expect(request.mock.calls.filter(([command]) => command.op === "revoke")).toEqual(
        scenario === "slot taken" || scenario === "new selection"
          ? [[{ op: "revoke", threadId: location.threadId, selector: readOnlyGrant.selector }]]
          : [],
      );
    } finally {
      store.clearComposerContent(location.threadId);
    }
  },
);

it("reviews the exact selection once by keyboard and adds plain text without window access", async () => {
  const location = { ...capabilitiesLocation, threadId: ThreadId.make("excerpt-once") };
  const chosen = {
    ...capabilitiesWindow,
    id: "distinct",
    frame: { ...capabilitiesWindow.frame, x: -840 },
  };
  const text = "   日本語 · 💡\r\n<em>Exact excerpt</em>  ";
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return { grant: null, windows: [capabilitiesWindow, chosen], ...x11Review };
    if (input.op === "reviewSelection")
      return { grant: null, selectionPreview: { windowId: chosen.id, text } };
    return { grant: null };
  });
  const prepareThread = vi.fn();
  const add = vi.fn<(file: File) => void>();
  await render(
    <NativeWindowAccess
      enabled
      location={location}
      request={request}
      prepareThread={prepareThread}
      attachToDraft={add}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  const row = page.getByRole("radio", { name: /-840/ });
  await row.click();
  await page.getByRole("checkbox", { name: physicalInputLabel }).click();
  const scope = page.getByRole("radio", { name: "Window access" });
  (scope.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "Selected text" })).toBeChecked();
  await expect
    .element(page.getByRole("checkbox", { name: physicalInputLabel }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Allow and attach" }))
    .not.toBeInTheDocument();
  expect(row.element().closest("label")?.draggable).toBe(false);
  expect(request.mock.calls.some(([input]) => input.op === "reviewSelection")).toBe(false);
  const preview = page.getByRole("button", { name: "Review selection" });
  await expect.element(preview).toHaveAccessibleDescription(/Report.*-840.*Selected text/i);
  (preview.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  const review = page.getByRole("dialog", { name: "Review selected text" });
  await expect.element(review).toHaveTextContent(/without granting window access/i);
  await expect.element(review.getByLabelText("Selected window text")).toBeVisible();
  expect(review.getByLabelText("Selected window text").element().textContent).toBe(text);
  expect(review.element().querySelector("em")).toBeNull();
  expect(request).toHaveBeenCalledWith(
    {
      op: "reviewSelection",
      threadId: location.threadId,
      reviewedWindow: chosen,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(add).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(review).not.toBeInTheDocument();
  await expect.element(preview).toHaveFocus();
  await scope.click();
  await expect.element(page.getByRole("checkbox", { name: physicalInputLabel })).not.toBeChecked();
  await page.getByRole("radio", { name: "Selected text" }).click();
  await preview.click();
  await review.getByRole("button", { name: "Add to draft" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(add).toHaveBeenCalledTimes(1);
  const file = add.mock.calls[0]![0];
  expect(file.name).toBe("Selected text.txt");
  expect(file.type).toBe("text/plain");
  expect(await file.text()).toBe(text);
  expect(prepareThread).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([input]) => input.op).filter((op) => op !== "status")).toEqual([
    "list",
    "reviewSelection",
    "reviewSelection",
  ]);
});

it.each([
  "replaced",
  "closed",
  "revoked",
  "unavailable",
  "too long",
  "switched threads",
  "full draft",
] as const)("keeps one-time selection review private when the preview is %s", async (scenario) => {
  let resolveReview!: (state: NativeComputerState) => void;
  let rejectReview!: (error: Error) => void;
  const pending = new Promise<NativeComputerState>((resolve, reject) => {
    resolveReview = resolve;
    rejectReview = reject;
  });
  const location = { ...capabilitiesLocation, threadId: ThreadId.make("preview-" + scenario) };
  const add = vi.fn();
  let cancellation: AbortSignal | undefined;
  const request = vi.fn(
    async (
      input: NativeComputerCommand,
      options?: { signal?: AbortSignal },
    ): Promise<NativeComputerState> => {
      if (input.op === "list")
        return { grant: null, windows: [capabilitiesWindow], capabilities: x11Capabilities };
      if (input.op === "reviewSelection") {
        cancellation = options?.signal;
        return pending;
      }
      return { grant: null };
    },
  );
  const access = (threadId: ThreadId) => (
    <NativeWindowAccess
      enabled
      location={{ ...location, threadId }}
      request={request}
      attachToDraft={add}
    />
  );
  const view = await render(access(location.threadId));
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  await page.getByRole("radio", { name: "Selected text" }).click();
  await page.getByRole("button", { name: "Review selection" }).click();
  const dialog = page.getByRole("dialog", { name: "Review selected text" });
  const approve = dialog.getByRole("button", { name: "Add to draft" });
  await expect.element(approve).toBeDisabled();
  expect(cancellation?.aborted).toBe(false);
  if (scenario === "closed") await dialog.getByRole("button", { name: "Cancel" }).click();
  if (scenario === "revoked") publish({ location, state: { grant: null } });
  if (scenario === "switched threads") await view.rerender(access(ThreadId.make("other")));
  if (scenario === "unavailable") rejectReview(new Error("private diagnostic"));
  else if (scenario === "too long")
    rejectReview(Object.assign(new Error("private diagnostic"), { code: "selection_too_long" }));
  else
    resolveReview({
      grant: null,
      selectionPreview: {
        windowId: scenario === "replaced" ? "different-window" : capabilitiesWindow.id,
        text: "Private excerpt",
      },
    });
  if (scenario === "replaced" || scenario === "unavailable" || scenario === "too long") {
    await expect.element(dialog.getByRole("alert")).toBeVisible();
    if (scenario === "too long")
      await expect.element(dialog.getByRole("alert")).toHaveTextContent(/shorter.*10,000/);
    await expect.element(approve).toBeDisabled();
    await expect.element(dialog).not.toHaveTextContent(/private/i);
  } else if (scenario === "full draft") {
    for (let i = 0; i < PROVIDER_SEND_TURN_MAX_ATTACHMENTS; i++) {
      addSurfaceFileToDraft(location, new File(["x"], `file-${i}.txt`));
    }
    await approve.click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent(/Remove an attachment/);
  } else {
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.poll(() => cancellation?.aborted).toBe(true);
  }
  expect(add).not.toHaveBeenCalled();
  expect(
    request.mock.calls.some(([input]) => input.op === "attach" || input.op === "attachReadOnly"),
  ).toBe(false);
});

it("reveals hidden direction changes for review and attaches the exact bytes", async () => {
  const text = "👩🏽‍💻\tعرض\r\nReport\u202Etxt\u202C\u200B.csv";
  const add = vi.fn<(file: File) => void>();
  const request = async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return { grant: null, windows: [capabilitiesWindow], capabilities: x11Capabilities };
    if (input.op === "reviewSelection")
      return { grant: null, selectionPreview: { windowId: capabilitiesWindow.id, text } };
    return { grant: null };
  };
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={add}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: "Selected text" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  await page.getByRole("button", { name: "Review selection" }).click();
  const review = page.getByRole("dialog", { name: "Review selected text" });
  await expect.element(review).toHaveTextContent(/Hidden characters/);
  expect(review.getByLabelText("Selected window text").element().textContent).toBe(
    "👩🏽‍💻\tعرض\r\nReport⟦U+202E⟧txt⟦U+202C⟧⟦U+200B⟧.csv",
  );
  expect(add).not.toHaveBeenCalled();
  await review.getByRole("button", { name: "Add to draft" }).click();
  expect(new Uint8Array(await add.mock.calls[0]![0].arrayBuffer())).toEqual(
    new TextEncoder().encode(text),
  );
});

it("approves read-only access by keyboard, preserves it through handoff and stops before sending", async () => {
  let grant: NativeComputerState["grant"] = null;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list") return { grant, windows: [capabilitiesWindow], ...x11Review };
    if (input.op === "attachReadOnly") grant = readOnlyGrant;
    if (input.op === "take") grant = { ...readOnlyGrant, mode: "user", takeoverId: "reading" };
    if (input.op === "resume") {
      grant = { ...readOnlyGrant, takeoverId: "reading" };
      return { grant, continuationId: "read-only-return" };
    }
    if (input.op === "revoke") grant = null;
    return { grant };
  });
  const attachToDraft = vi.fn<(file: File) => void>();
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={attachToDraft}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await expect.element(page.getByRole("dialog")).toHaveTextContent(/Stop agent.*draft/);
  await page.getByRole("radio", { name: /Report/ }).click();
  const physical = page.getByRole("checkbox", { name: physicalInputLabel });
  const readOnly = page.getByRole("checkbox", { name: "Read only", exact: true });
  await expect.element(readOnly).not.toBeChecked();
  await expect.element(readOnly).toHaveAccessibleDescription(/click.*edit/);
  await physical.click();
  (readOnly.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(readOnly).toBeChecked();
  await expect.element(readOnly).toHaveAccessibleDescription(/whole window.*cannot click/i);
  await expect.element(physical).not.toBeChecked();
  await expect.element(physical).toBeDisabled();
  await userEvent.keyboard(" ");
  await expect.element(physical).toBeEnabled();
  await expect.element(physical).not.toBeChecked();
  await userEvent.keyboard(" ");
  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByRole("button", { name: "Attach read-only" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const active = page.getByText("Agent has read-only access");
  await expect.element(active).toBeVisible();
  expect(request).toHaveBeenLastCalledWith({
    op: "attachReadOnly",
    threadId: capabilitiesLocation.threadId,
    reviewedWindow: capabilitiesWindow,
    replaces: null,
  });
  const file = attachToDraft.mock.calls[0]?.[0];
  if (!file) throw new Error("The reviewed window was not attached.");
  expect(JSON.parse(await file.text())).toMatchObject({
    target: { kind: "native-window", readOnly: true, selector: readOnlyGrant.selector },
    instructions: expect.stringMatching(/read-only.*do not send input/i),
  });
  await page.getByRole("button", { name: "My turn" }).click();
  await expect.element(page.getByText("You have control")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Return to agent" }))
    .toHaveAttribute("title", "Resume read-only access to this window.");
  await page.getByRole("button", { name: "Return to agent" }).click();
  await expect.element(active).toBeVisible();
  await vi.waitFor(() =>
    expect(dispatchCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        nativeWindowContinuation: true,
        text: expect.stringMatching(/read-only.*selectionOnly=true/i),
      }),
    ),
  );
  await page.getByRole("button", { name: "Desktop window: Report" }).click();
  await expect.element(readOnly).toBeChecked();
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: "Stop agent" }).click();
  await expect.element(active).not.toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith({
    op: "revoke",
    threadId: capabilitiesLocation.threadId,
    selector: readOnlyGrant.selector,
  });
  expect(request.mock.calls.some(([input]) => input.op === "attach")).toBe(false);
});

it.each(["writable", "physical"] as const)(
  "revokes a %s grant in place of read-only access",
  async (unexpected) => {
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === "list")
        return { grant: null, windows: [capabilitiesWindow], capabilities: waylandCapabilities };
      if (input.op === "attachReadOnly")
        return {
          grant:
            unexpected === "physical"
              ? { ...readOnlyGrant, foreground: true }
              : {
                  window: capabilitiesWindow,
                  selector: readOnlyGrant.selector,
                  mode: "agent",
                  foreground: false,
                },
        };
      return { grant: null };
    });
    const attachToDraft = vi.fn();
    await render(
      <NativeWindowAccess
        enabled
        location={capabilitiesLocation}
        request={request}
        attachToDraft={attachToDraft}
      />,
    );
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    await page.getByRole("radio", { name: /Report/ }).click();
    await page.getByRole("checkbox", { name: "Read only" }).click();
    await page.getByRole("button", { name: "Attach read-only" }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(/access.*approved/i);
    expect(request).toHaveBeenLastCalledWith({
      op: "revoke",
      threadId: capabilitiesLocation.threadId,
      selector: readOnlyGrant.selector,
    });
    expect(attachToDraft).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([input]) => input.op === "attach")).toBe(false);
  },
);

it("never falls back to editable access if an older desktop rejects read-only approval", async () => {
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list") return { grant: null, windows: [capabilitiesWindow] };
    if (input.op === "attachReadOnly") throw new Error("Read-only access is unavailable.");
    return { grant: null };
  });
  const attachToDraft = vi.fn();
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={attachToDraft}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  const readOnly = page.getByRole("checkbox", { name: "Read only" });
  await readOnly.click();
  await page.getByRole("button", { name: "Attach read-only" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(/read-only access is unavailable/i);
  await expect.element(readOnly).toBeChecked();
  expect(request.mock.calls.map(([input]) => input.op).slice(-2)).toEqual([
    "attachReadOnly",
    "status",
  ]);
  expect(request.mock.calls.some(([input]) => input.op === "attach")).toBe(false);
  expect(attachToDraft).not.toHaveBeenCalled();
});

it.each(["read-only", "different window", "physical"] as const)(
  "confirms the exact permission for a dragged window with %s selected",
  async (permission) => {
    const other = { ...capabilitiesWindow, id: "other", title: "Budget" };
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === "list")
        return { grant: null, windows: [capabilitiesWindow, other], ...x11Review };
      if (input.op === "attachReadOnly") return { grant: readOnlyGrant };
      if (input.op === "attach")
        return {
          grant: {
            window: capabilitiesWindow,
            selector: "window:drag",
            mode: "agent",
            foreground: input.foreground,
          },
        };
      return { grant: null };
    });
    const attachToDraft = vi.fn();
    await render(
      <NativeWindowAccess
        enabled
        location={capabilitiesLocation}
        request={request}
        attachToDraft={attachToDraft}
      />,
    );
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    const target = page.getByRole("radio", { name: /Report/ });
    await (
      permission === "different window" ? page.getByRole("radio", { name: /Budget/ }) : target
    ).click();
    await page.getByRole("checkbox", { name: physicalInputLabel }).click();
    if (permission === "read-only") await page.getByRole("checkbox", { name: "Read only" }).click();
    const transfer = new DataTransfer();
    target
      .element()
      .dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
    const approve = takeNativeWindowDrop(transfer, capabilitiesLocation);
    if (!approve) throw new Error("The reviewed window could not be dropped.");
    let message = "";
    const stop = subscribeToConfirm((confirmation) => {
      if (!confirmation) return;
      message = confirmation.message;
      confirmation.resolve(true);
    });
    try {
      await approve(() => true);
    } finally {
      stop();
    }
    expect(message).toMatch(/Report.*Example.*107/);
    expect(message).toContain("Stop agent");
    if (permission === "read-only") {
      expect(message).toMatch(/read-only/i);
      expect(message).not.toContain("physical mouse");
      expect(request).toHaveBeenLastCalledWith({
        op: "attachReadOnly",
        threadId: capabilitiesLocation.threadId,
        reviewedWindow: capabilitiesWindow,
        replaces: null,
      });
    } else {
      const physical = permission === "physical";
      expect(message).toMatch(/click.*edit/i);
      expect(message.includes("physical mouse")).toBe(physical);
      expect(request).toHaveBeenLastCalledWith({
        op: "attach",
        threadId: capabilitiesLocation.threadId,
        windowId: capabilitiesWindow.id,
        reviewedWindow: capabilitiesWindow,
        replaces: null,
        foreground: physical,
        ...(physical ? { foregroundReviewId: x11Review.foregroundReviewId } : {}),
      });
    }
    expect(attachToDraft).toHaveBeenCalledOnce();
  },
);

it("explains the requested controller without listing windows, moving focus or granting access", async () => {
  const configure = vi.fn();
  const request = vi.fn(
    async (_command: NativeComputerCommand): Promise<NativeComputerState> => ({ grant: null }),
  );
  const access = (enabled: boolean, task?: "tabs" | "codex" | "plan") => (
    <NativeWindowAccess
      enabled={enabled}
      task={task}
      onOpenSettings={configure}
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(false));
  const settings = page.getByRole("button", { name: "Open Computer use settings" });
  await expect.element(settings).not.toBeInTheDocument();
  await view.rerender(access(false, "tabs"));
  await expect.element(page.getByRole("status")).toHaveTextContent("Computer use is off");
  await expect.element(settings).toBeVisible();
  (settings.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  expect(configure).toHaveBeenCalledOnce();
  await view.rerender(access(true, "tabs"));
  await expect.element(settings).not.toBeInTheDocument();
  const picker = page.getByRole("button", { name: "Attach desktop window" });
  await expect.element(picker).toBeVisible();
  await expect.element(page.getByRole("status")).toHaveTextContent("Choose a window for Tabs");
  (picker.element() as HTMLButtonElement).focus();
  await view.rerender(access(true, "codex"));
  await expect.element(picker).toHaveFocus();
  const help = page.getByRole("status");
  await expect.element(help).toHaveTextContent("Name the app for Codex native");
  await expect.element(picker).toHaveAttribute("aria-describedby", help.element().id);
  await view.rerender(access(true, "plan"));
  await expect.element(help).toHaveTextContent("Leave plan mode");
  await view.rerender(access(true));
  await expect.element(help).not.toBeInTheDocument();
  expect(request.mock.calls.every(([command]) => command.op === "status")).toBe(true);
});

it("matches Codex feedback to the accepted message and keeps the fallback picker ready", async () => {
  const first = MessageId.make("first");
  const second = MessageId.make("second");
  let codexCheck: NonNullable<NativeComputerState["codexCheck"]> = {
    messageId: first,
    status: "connected",
  };
  const request = vi.fn(
    async (_command: NativeComputerCommand): Promise<NativeComputerState> => ({
      grant: null,
      codexCheck,
    }),
  );
  const access = (id: MessageId | undefined, running = true) => (
    <NativeWindowAccess
      enabled
      activeAgentTurn={running}
      lastComputerRequestId={id}
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(first));
  const picker = page.getByRole("button", { name: "Attach desktop window" });
  const hint = page.getByRole("status");
  await expect.element(hint).toHaveTextContent(/Codex native connected.*Codex handles approvals/);
  await view.rerender(access(first, false));
  await expect.element(hint).not.toBeInTheDocument();
  (picker.element() as HTMLButtonElement).focus();
  await view.rerender(access(second));
  await expect.element(hint).not.toBeInTheDocument();
  codexCheck = { messageId: second, status: "unverified" };
  await expect.element(hint).toHaveTextContent(/confirm Codex native.*Attach a window/);
  await expect.element(picker).toHaveFocus();
  await expect.element(picker).toHaveAttribute("aria-describedby", hint.element().id);
  await view.rerender(access(second, false));
  await expect.element(hint).toHaveTextContent(/Attach a window/);
  await view.rerender(access(undefined));
  await expect.element(hint).not.toBeInTheDocument();
  expect(request.mock.calls.every(([input]) => input.op === "status")).toBe(true);
});

it("checks a settled Codex request once the previous local status read has finished", async () => {
  const messageId = MessageId.make("settled");
  let finish!: (result: NativeComputerState) => void;
  const stale = new Promise<NativeComputerState>((resolve) => {
    finish = resolve;
  });
  const request = vi
    .fn(
      async (): Promise<NativeComputerState> => ({
        grant: null,
        codexCheck: { messageId, status: "unverified" },
      }),
    )
    .mockReturnValueOnce(stale);
  await render(
    <NativeWindowAccess
      enabled
      lastComputerRequestId={messageId}
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  // The earlier response was issued before turn/start accepted this message.
  await new Promise((resolve) => window.setTimeout(resolve, 350));
  expect(request).toHaveBeenCalledTimes(1);
  finish({ grant: null });
  await expect.element(page.getByRole("status")).toHaveTextContent(/confirm Codex native/);
  expect(request).toHaveBeenCalledTimes(2);
});

it("discards an in-flight Codex status after a window is attached in another pane", async () => {
  const id = MessageId.make("request");
  let finish!: (result: NativeComputerState) => void;
  const pending = new Promise<NativeComputerState>((done) => {
    finish = done;
  });
  const request = vi
    .fn(async (): Promise<NativeComputerState> => ({ grant: readOnlyGrant }))
    .mockResolvedValueOnce({ grant: null })
    .mockReturnValueOnce(pending);
  await render(
    <NativeWindowAccess
      enabled
      activeAgentTurn
      lastComputerRequestId={id}
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  publish({ location: capabilitiesLocation, state: { grant: readOnlyGrant } });
  finish({ grant: null, codexCheck: { messageId: id, status: "connected" } });
  await expect.element(page.getByText("Agent has read-only access")).toBeVisible();
  await expect.element(page.getByText(/Codex native connected/)).not.toBeInTheDocument();
});

it("refreshes a history reattachment and searches similar windows without granting on Enter", async () => {
  const first = { ...capabilitiesWindow, id: "first", title: "Monthly report" };
  const second = { ...first, id: "second" };
  const other = { ...first, id: "other", pid: 968, app: "Mail" };
  let windows = [first, second, other];
  const request = vi.fn(
    async (input: NativeComputerCommand): Promise<NativeComputerState> =>
      input.op === "list" ? { grant: null, windows, ...x11Review } : { grant: null },
  );
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  expect(requestNativeWindowAttach({ ...capabilitiesLocation, projectId: "someone-else" })).toBe(
    false,
  );
  expect(request.mock.calls.every(([command]) => command.op === "status")).toBe(true);
  expect(requestNativeWindowAttach(capabilitiesLocation)).toBe(true);
  await expect.element(page.getByRole("radio", { name: / · first/ })).toBeVisible();
  expect(requestNativeWindowAttach(capabilitiesLocation)).toBe(true);
  const search = page.getByRole("searchbox", { name: "Search desktop windows" });
  await expect.element(search).toHaveFocus();
  await expect.element(page.getByRole("dialog")).toHaveTextContent(/access starts immediately/i);
  await search.fill("EXAMPLE 107 monthly");
  await expect.element(page.getByRole("radio", { name: /Mail/ })).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("radio", { name: / · first/ })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  const secondChoice = page.getByRole("radio", { name: / · second/ });
  await expect.element(secondChoice).toBeChecked();
  const physicalInput = page.getByRole("checkbox", { name: physicalInputLabel });
  await physicalInput.click();
  const approve = page.getByRole("button", { name: "Allow and attach" });
  await expect.element(approve).toBeEnabled();
  await expect.element(approve).toHaveAccessibleDescription(/second.*mouse and keyboard/i);
  await page.getByRole("radio", { name: / · first/ }).click();
  await expect.element(approve).toHaveAccessibleDescription(/first.*can click and edit/i);
  await secondChoice.click();
  await expect.element(physicalInput).not.toBeChecked();
  await physicalInput.click();

  await search.fill("no such window");
  await expect.element(page.getByText(/No windows match/)).toBeVisible();
  await expect.element(approve).toBeDisabled();
  await search.fill("Mail 968");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("radio", { name: /Mail/ })).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect.element(physicalInput).not.toBeChecked();
  await expect.element(approve).toBeEnabled();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  expect(request.mock.calls.some(([command]) => command.op === "attach")).toBe(false);

  windows = [{ ...first, id: "live", title: "New report" }];
  requestNativeWindowAttach(capabilitiesLocation);
  await expect.element(page.getByRole("radio", { name: /New report/ })).toBeVisible();
  await expect.element(search).toHaveValue("");
  await expect.element(approve).toBeDisabled();
  expect(request.mock.calls.filter(([command]) => command.op === "list")).toHaveLength(2);
});

it("disambiguates visually identical window names and reviews the original native identity", async () => {
  const first = {
    ...capabilitiesWindow,
    id: "first",
    app: "Exa\u202emple",
    title: "Cafe\u0301 \nReport",
  };
  const second = { ...capabilitiesWindow, id: "second", title: "Café\tReport" };
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return { grant: null, windows: [first, second], capabilities: x11Capabilities };
    if (input.op === "attach")
      return {
        grant: {
          window: first,
          selector: "window:selected",
          mode: "agent",
          foreground: input.foreground,
        },
      };
    return { grant: null };
  });
  const attachToDraft = vi.fn<(file: File) => void>();
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={attachToDraft}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("searchbox").fill("cafe\u0301 example");
  const options = page.getByRole("group", { name: "Available windows" });
  await expect.element(options).toBeVisible();
  expect(options.element().textContent).not.toMatch(/[\u202e\n\t]/u);
  await expect.element(page.getByRole("radio", { name: /Café Report.* · second/ })).toBeVisible();
  await page.getByRole("radio", { name: /Café Report.* · first/ }).click();
  await expect
    .element(page.getByRole("button", { name: "Allow and attach" }))
    .toHaveAccessibleDescription(/Café Report.*Example.*first.*can click and edit/i);
  await page.getByRole("button", { name: "Allow and attach" }).click();
  await expect
    .element(page.getByRole("button", { name: "Desktop window: Café Report" }))
    .toBeVisible();
  expect(request).toHaveBeenCalledWith({
    op: "attach",
    threadId: capabilitiesLocation.threadId,
    windowId: "first",
    reviewedWindow: first,
    replaces: null,
    foreground: false,
  });
  const file = attachToDraft.mock.calls[0]![0];
  expect(file.name).toContain("Café Report · Example");
  expect(JSON.parse(await file.text()).target).toEqual({
    kind: "native-window",
    selector: "window:selected",
    app: "Example",
    title: "Café Report",
  });
});

it("discards a selection when a window refresh finds another composer's read-only grant", async () => {
  let grant: NativeComputerState["grant"] = null;
  const add = vi.fn();
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return { grant, windows: [capabilitiesWindow], capabilities: x11Capabilities };
    if (input.op === "attachReadOnly") grant = { ...readOnlyGrant, selector: "window:next" };
    return { grant };
  });
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={add}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  const row = page.getByRole("radio", { name: /Report/ });
  await row.click();
  await page.getByRole("radio", { name: "Selected text" }).click();
  grant = { ...readOnlyGrant, takeoverId: "paused-and-returned" };
  await page.getByRole("button", { name: "Refresh windows" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(page.getByText("Agent has read-only access")).toBeVisible();
  expect(add).not.toHaveBeenCalled();
  expect(request.mock.calls.every(([input]) => input.op === "status" || input.op === "list")).toBe(
    true,
  );
  await page.getByRole("button", { name: "Desktop window: Report" }).click();
  await expect.element(row).not.toBeChecked();
  const attach = page.getByRole("button", { name: "Attach read-only" });
  await expect.element(attach).toBeDisabled();
  await row.click();
  await attach.click();
  expect(request).toHaveBeenCalledWith({
    op: "attachReadOnly",
    threadId: capabilitiesLocation.threadId,
    reviewedWindow: capabilitiesWindow,
    replaces: { selector: readOnlyGrant.selector, takeoverId: "paused-and-returned" },
  });
  expect(add).toHaveBeenCalledOnce();
});

it("opens the permission checklist when the system denies window discovery", async () => {
  const configure = vi.fn();
  const request = vi.fn(async (input: NativeComputerCommand) => {
    if (input.op === "list")
      throw Object.assign(new Error("private system detail"), { code: "permission_denied" });
    return { grant: null };
  });
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      onOpenSettings={configure}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(/accessibility access/i);
  await expect
    .element(page.getByRole("dialog"))
    .not.toHaveTextContent(/private system|connection/i);
  await page.getByRole("button", { name: "Open Computer use settings" }).click();
  expect(configure).toHaveBeenCalledOnce();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("explains missing selection access and recovers without reusing an earlier selection", async () => {
  let failure: "permissions" | "list" | "status" | undefined;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === failure) throw new Error("private runtime detail");
    const capabilities =
      failure === "permissions"
        ? { ...x11Capabilities, windowSelection: false, details: "Enable Accessibility for Tabs." }
        : x11Capabilities;
    return input.op === "list"
      ? { grant: null, windows: [capabilitiesWindow], capabilities }
      : { grant: null };
  });
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  const row = page.getByRole("radio", { name: /Report/ });
  await row.click();
  await page.getByRole("radio", { name: "Selected text" }).click();
  const preview = page.getByRole("button", { name: "Review selection" });
  const refresh = page.getByRole("button", { name: "Refresh windows" });
  const dialog = page.getByRole("dialog", { name: "Share selected text" });
  failure = "status";
  window.dispatchEvent(new Event("focus"));
  await expect.element(dialog).toHaveTextContent(/refresh windows/i);
  await expect.element(preview).toBeDisabled();
  failure = "list";
  await refresh.click();
  await expect.element(dialog).toHaveTextContent(/couldn’t list/i);
  await expect.element(dialog).not.toHaveTextContent(/private runtime detail/i);
  await expect.element(row).not.toBeInTheDocument();
  failure = "permissions";
  await refresh.click();
  await expect.element(dialog).toHaveTextContent(/Enable Accessibility for Tabs/);
  await expect.element(row).not.toBeInTheDocument();
  failure = undefined;
  await refresh.click();
  await expect.element(row).not.toBeChecked();
  await expect.element(preview).toBeDisabled();
  await row.click();
  await expect.element(preview).toBeEnabled();
  expect(request.mock.calls.every(([input]) => input.op === "status" || input.op === "list")).toBe(
    true,
  );
});

it("requires a fresh selection when a window changes identity during refresh", async () => {
  let choice = capabilitiesWindow;
  const request = vi.fn(
    async (input: NativeComputerCommand): Promise<NativeComputerState> =>
      input.op === "list" ? { grant: null, windows: [choice], ...x11Review } : { grant: null },
  );
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  await page.getByRole("checkbox", { name: physicalInputLabel }).click();
  choice = { ...choice, title: "A different document", pid: 108 };
  await page.getByRole("button", { name: "Refresh windows" }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(/choose.*again/i);
  await expect.element(page.getByRole("radio", { name: /different document/ })).not.toBeChecked();
  await expect.element(page.getByRole("checkbox", { name: physicalInputLabel })).not.toBeChecked();
  await expect.element(page.getByRole("button", { name: "Allow and attach" })).toBeDisabled();
  await page.getByRole("radio", { name: /different document/ }).click();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

it("keeps the exact target and approval controls readable in narrow and wide panes", async () => {
  const windows = [
    { ...capabilitiesWindow, app: "Preview", title: "Checkout results.pdf" },
    {
      ...capabilitiesWindow,
      id: "design",
      app: "Figma",
      title: "Guest checkout — Prototype",
      pid: 342,
    },
    { ...capabilitiesWindow, id: "notes", app: "Notes", title: "December release notes", pid: 112 },
    { ...capabilitiesWindow, id: "long", title: "Design".repeat(60) },
  ];
  const request = async (input: NativeComputerCommand): Promise<NativeComputerState> =>
    input.op === "list" ? { grant: null, windows, capabilities: x11Capabilities } : { grant: null };
  const original = { width: window.innerWidth, height: window.innerHeight };
  try {
    await render(
      <NativeWindowAccess
        enabled
        location={capabilitiesLocation}
        request={request}
        attachToDraft={vi.fn()}
      />,
    );
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    await page.getByRole("radio", { name: /Guest checkout/ }).click();
    for (const [width, height] of [
      [1040, 800],
      [350, 800],
      [420, 440],
    ] as const) {
      await page.viewport(width, height);
      const dialog = page.getByRole("dialog");
      const approveEdit = dialog.getByRole("button", { name: "Allow and attach" });
      await expect.element(approveEdit).toBeVisible();
      await expect
        .element(approveEdit)
        .toHaveAccessibleDescription(/Guest checkout.*Figma.*can click and edit/i);
      const level = dialog.getByText("Can click and edit").element().getBoundingClientRect();
      expect(level.bottom).toBeLessThanOrEqual(height - 8);
      expect(level.right).toBeLessThan(approveEdit.element().getBoundingClientRect().left);
      const list = dialog.getByRole("group", { name: "Available windows" }).element();
      expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
      expect(dialog.element().getBoundingClientRect().right).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `__screenshots__/native-window/picker-${width}.png` });
      const readOnly = dialog.getByRole("checkbox", { name: "Read only" });
      await readOnly.click();
      const approve = dialog.getByRole("button", { name: "Attach read-only" });
      await expect.element(approve).toBeEnabled();
      await expect
        .element(approve)
        .toHaveAccessibleDescription(/Guest checkout.*Figma.*read.only/i);
      const bounds = approve.element().getBoundingClientRect();
      expect(bounds.right).toBeLessThanOrEqual(width);
      expect(bounds.bottom).toBeLessThanOrEqual(height - 8);
      expect(bounds.top).toBeGreaterThan(0);
      const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.bottom - 2);
      expect(approve.element().contains(hit)).toBe(true);
      expect(dialog.element().scrollWidth).toBeLessThanOrEqual(dialog.element().clientWidth);
      await readOnly.click();
    }
  } finally {
    await page.viewport(original.width, original.height);
  }
});

it("keeps the full selected passage and the review actions reachable in small panes", async () => {
  const source = {
    ...capabilitiesWindow,
    app: "Notes",
    title: "Marketing strategy — quarterly report",
  };
  const text =
    "New customers · 東京\n\nA 24% increase this quarter.\n" +
    "The year-on-year result includes the following groups.\n".repeat(48) +
    "x".repeat(500) +
    " End";
  const request = async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return { grant: null, windows: [source], capabilities: x11Capabilities };
    if (input.op === "reviewSelection")
      return { grant: null, selectionPreview: { windowId: source.id, text } };
    return { grant: null };
  };
  const original = { width: window.innerWidth, height: window.innerHeight };
  try {
    await render(
      <NativeWindowAccess
        enabled
        location={capabilitiesLocation}
        request={request}
        attachToDraft={vi.fn()}
      />,
    );
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    await page.getByRole("radio", { name: "Selected text" }).click();
    await page.getByRole("radio", { name: /quarterly report/ }).click();
    for (const [width, height] of [
      [1040, 800],
      [350, 800],
      [420, 440],
    ] as const) {
      await page.viewport(width, height);
      const preview = page.getByRole("button", { name: "Review selection" });
      await expect.element(preview).toBeEnabled();
      await page.screenshot({ path: `__screenshots__/native-window/share-${width}.png` });
      await preview.click();
      const dialog = page.getByRole("dialog", { name: "Review selected text" });
      const passage = dialog.getByLabelText("Selected window text");
      await expect.element(passage).toBeVisible();
      await page.screenshot({ path: `__screenshots__/native-window/selection-${width}.png` });
      const article = passage.element() as HTMLElement;
      expect(article.textContent).toBe(text);
      expect(article.scrollWidth).toBeLessThanOrEqual(article.clientWidth);
      expect(article.scrollHeight).toBeGreaterThan(article.clientHeight);
      article.focus();
      await userEvent.keyboard("{End}");
      await expect
        .poll(() => article.scrollTop + article.clientHeight)
        .toBeGreaterThanOrEqual(article.scrollHeight - 1);
      const add = dialog.getByRole("button", { name: "Add to draft" });
      const cancel = dialog.getByRole("button", { name: "Cancel" });
      const footer = add.element().closest('[data-slot="dialog-footer"]')!;
      expect(article.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        footer.getBoundingClientRect().top,
      );
      for (const action of [add, cancel]) {
        const box = action.element().getBoundingClientRect();
        expect(box.bottom).toBeLessThanOrEqual(height - 8);
        expect(box.right).toBeLessThanOrEqual(width);
        expect(
          action
            .element()
            .contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 2)),
        ).toBe(true);
      }
      await cancel.click();
      await expect.element(preview).toHaveFocus();
    }
  } finally {
    await page.viewport(original.width, original.height);
  }
});

it("discards a late window list if computer use was turned off", async () => {
  let resolveList!: (result: NativeComputerState) => void;
  const list = new Promise<NativeComputerState>((resolve) => {
    resolveList = resolve;
  });
  const request = vi.fn(
    async (input: NativeComputerCommand): Promise<NativeComputerState> =>
      input.op === "list" ? list : { grant: null },
  );
  const access = (enabled: boolean) => (
    <NativeWindowAccess
      enabled={enabled}
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(true));
  const picker = page.getByRole("button", { name: "Attach desktop window" });
  await picker.click();
  await expect.element(page.getByText("Finding desktop windows…")).toBeVisible();
  expect(requestNativeWindowAttach(capabilitiesLocation)).toBe(false);
  await view.rerender(access(false));
  expect(requestNativeWindowAttach(capabilitiesLocation)).toBe(false);
  resolveList({ grant: null, windows: [capabilitiesWindow], capabilities: x11Capabilities });
  await view.rerender(access(true));
  await expect.element(picker).toBeEnabled();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("releases a grant that arrives after its composer has unmounted", async () => {
  let resolveAttach!: (state: NativeComputerState) => void;
  const pending = new Promise<NativeComputerState>((resolve) => {
    resolveAttach = resolve;
  });
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list") return { grant: null, windows: [capabilitiesWindow] };
    if (input.op === "attach") return pending;
    return { grant: null };
  });
  const attachToDraft = vi.fn();
  const view = await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={attachToDraft}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  await page.getByRole("button", { name: "Allow and attach" }).click();
  await expect.element(page.getByText("Attaching…")).toBeVisible();
  await view.unmount();
  resolveAttach({
    grant: {
      window: capabilitiesWindow,
      mode: "agent",
      foreground: false,
      selector: "window:orphan",
    },
  });
  await vi.waitFor(() =>
    expect(request).toHaveBeenLastCalledWith({
      op: "revoke",
      threadId: capabilitiesLocation.threadId,
      selector: "window:orphan",
    }),
  );
  expect(attachToDraft).not.toHaveBeenCalled();
});

it("defers focus checks until an in-flight window approval has reached the draft", async () => {
  let finish!: (result: NativeComputerState) => void;
  const attaching = new Promise<NativeComputerState>((done) => {
    finish = done;
  });
  let grant: NativeComputerState["grant"] = null;
  const attachToDraft = vi.fn();
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list") return { grant, windows: [taken.window] };
    if (input.op === "attach") return attaching;
    return { grant };
  });
  const access = () => (
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={attachToDraft}
    />
  );
  const view = await render(access());
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  await page.getByRole("button", { name: "Allow and attach" }).click();
  await expect.element(page.getByText("Attaching…")).toBeVisible();
  request.mockClear();
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("focus"));
  await view.rerender(access());
  expect(request).not.toHaveBeenCalled();
  grant = returned;
  finish({ grant });
  await expect.element(page.getByText("Agent has control")).toBeVisible();
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledExactlyOnceWith({
      op: "status",
      threadId: handoffLocation.threadId,
    }),
  );
  expect(attachToDraft).toHaveBeenCalledOnce();
  expect(attachToDraft.mock.invocationCallOrder[0]).toBeLessThan(
    request.mock.invocationCallOrder[0]!,
  );
});

it("warns about a lost attach reply after unmount without revoking an unconfirmed selector", async () => {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("unconfirmed-access");
  let rejectAttach!: (error: Error) => void;
  const attach = new Promise<NativeComputerState>((_, reject) => {
    rejectAttach = reject;
  });
  let requested = false;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list") return { grant: null, windows: [capabilitiesWindow] };
    if (input.op === "attach") {
      requested = true;
      return attach;
    }
    return { grant: requested ? { ...returned, selector: "window:replacement" } : null };
  });
  const attachToDraft = vi.fn();
  const view = await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={attachToDraft}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  await page.getByRole("button", { name: "Allow and attach" }).click();
  await expect.element(page.getByText("Attaching…")).toBeVisible();
  await view.unmount();
  rejectAttach(new Error("Reply lost"));
  await vi.waitFor(() =>
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        description: expect.stringContaining("original thread"),
      }),
    ),
  );
  expect(attachToDraft).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([command]) => command.op)).toEqual([
    "status",
    "list",
    "attach",
    "status",
  ]);
});

it.each(["draft full", "grant changed", "release failed", "release reply lost"] as const)(
  "cleans up a failed attachment when %s",
  async (scenario) => {
    let releaseRequested = false;
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === "list") return { grant: null, windows: [capabilitiesWindow] };
      if (input.op === "attach")
        return {
          grant: {
            window: capabilitiesWindow,
            mode: "agent",
            foreground: scenario === "grant changed",
            selector: "window:failed-draft",
          },
        };
      if (input.op === "revoke") {
        releaseRequested = true;
        if (scenario === "release reply lost") throw new Error("Reply lost");
      }
      if (releaseRequested && scenario === "release failed") throw new Error("Offline");
      return { grant: null };
    });
    const attachToDraft = vi.fn(() => {
      throw new Error("Draft is full.");
    });
    await render(
      <NativeWindowAccess
        enabled
        location={capabilitiesLocation}
        request={request}
        attachToDraft={attachToDraft}
      />,
    );
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    await page.getByRole("radio", { name: /Report/ }).click();
    await page.getByRole("button", { name: "Allow and attach" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        scenario === "draft full"
          ? "Draft is full."
          : scenario === "grant changed"
            ? "access did not match what you approved"
            : scenario === "release reply lost"
              ? "access has ended"
              : "Access may still be active",
      );
    expect(request.mock.calls.filter(([command]) => command.op === "revoke")).toEqual([
      [{ op: "revoke", threadId: capabilitiesLocation.threadId, selector: "window:failed-draft" }],
    ]);
    expect(attachToDraft).toHaveBeenCalledTimes(scenario === "grant changed" ? 0 : 1);
    const stop = page.getByRole("button", { name: "Stop agent" });
    if (scenario === "release failed") {
      await expect.element(stop).toBeEnabled();
      await expect.element(page.getByText("Window access unknown")).toBeVisible();
    } else await expect.element(stop).not.toBeInTheDocument();
  },
);

it("requires a fresh physical choice after a missed Stop or a missing review ID", async () => {
  let review: string | undefined = "before-stop";
  const request = vi.fn(
    async (input: NativeComputerCommand): Promise<NativeComputerState> =>
      input.op === "list"
        ? {
            grant: null,
            windows: [capabilitiesWindow],
            capabilities: x11Capabilities,
            ...(review ? { foregroundReviewId: review } : {}),
          }
        : { grant: null },
  );
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  const physical = page.getByRole("checkbox", { name: physicalInputLabel });
  const refresh = page.getByRole("button", { name: "Refresh windows" });
  const approve = page.getByRole("button", { name: "Allow and attach" });
  await physical.click();
  await expect.element(physical).toBeChecked();
  review = "after-stop";
  await refresh.click();
  await expect.element(physical).not.toBeChecked();
  await expect.element(approve).toHaveAccessibleDescription(/Can click and edit/);
  await physical.click();
  review = undefined;
  await refresh.click();
  await expect.element(physical).not.toBeInTheDocument();
  await expect.element(page.getByText("Physical input unavailable")).toBeVisible();
  review = "reconnected";
  await refresh.click();
  await expect.element(physical).not.toBeChecked();
  expect(request.mock.calls.every(([input]) => ["list", "status"].includes(input.op))).toBe(true);
});

it("uses refreshed Wayland capabilities even after physical input was checked on X11", async () => {
  let capabilities: typeof x11Capabilities | typeof waylandCapabilities = x11Capabilities;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return {
        grant: null,
        windows: [capabilitiesWindow],
        capabilities,
        ...(capabilities.foregroundInput
          ? { foregroundReviewId: x11Review.foregroundReviewId }
          : {}),
      };
    if (input.op === "attach")
      return {
        grant: {
          window: capabilitiesWindow,
          selector: "window:wayland",
          mode: "agent",
          foreground: input.foreground,
        },
      };
    return { grant: null };
  });
  await render(
    <NativeWindowAccess
      enabled
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  await expect.element(page.getByText("Window capture available")).toBeVisible();
  const physicalInput = page.getByRole("checkbox", { name: physicalInputLabel });
  await physicalInput.click();
  await expect.element(physicalInput).toBeChecked();
  await page.getByRole("radio", { name: /Report/ }).click();

  capabilities = waylandCapabilities;
  await page.getByRole("button", { name: "Refresh windows" }).click();
  await expect.element(page.getByText(/Advertised portals: ScreenCast/)).toBeVisible();
  await expect.element(page.getByText("Accessibility actions available")).toBeVisible();
  await expect.element(page.getByText("Window capture unavailable")).toBeVisible();
  await expect.element(page.getByText("Physical input unavailable")).toBeVisible();
  await expect.element(physicalInput).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Allow and attach" }).click();
  await expect.element(page.getByText("Agent has control", { exact: true })).toBeVisible();
  expect(request).toHaveBeenLastCalledWith({
    op: "attach",
    threadId: capabilitiesLocation.threadId,
    windowId: capabilitiesWindow.id,
    reviewedWindow: capabilitiesWindow,
    replaces: null,
    foreground: false,
  });
});

it("shows the live emergency shortcut only for physical access and discards a late lookup", async () => {
  let resolveOld!: (key: string) => void;
  const old = new Promise<string>((resolve) => {
    resolveOld = resolve;
  });
  const shortcut = vi
    .fn(async (): Promise<string | null> => "Ctrl+Alt+Shift+X")
    .mockReturnValueOnce(old)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("Private IPC diagnostic"));
  vi.stubGlobal("desktopBridge", { getPhysicalInputStopShortcut: shortcut });
  const original = { width: window.innerWidth, height: window.innerHeight };
  const request = vi.fn(
    async (input: NativeComputerCommand): Promise<NativeComputerState> =>
      input.op === "list"
        ? {
            grant: null,
            windows: [capabilitiesWindow],
            capabilities: x11Capabilities,
            foregroundReviewId: "current-review",
          }
        : { grant: null },
  );
  try {
    await render(
      <NativeWindowAccess
        enabled
        location={capabilitiesLocation}
        request={request}
        attachToDraft={vi.fn()}
      />,
    );
    expect(shortcut).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    const physical = page.getByRole("checkbox", { name: physicalInputLabel });
    const refresh = page.getByRole("button", { name: "Refresh windows" });
    await physical.click();
    expect(shortcut).toHaveBeenCalledOnce();
    await refresh.click();
    const fallback = page.getByText(/Global shortcut unavailable.*Stop agent/);
    await expect.element(fallback).toBeVisible();
    resolveOld("Cmd+Option+Shift+X");
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    await expect.element(fallback).toBeVisible();
    await expect.element(page.getByText(/Cmd\+Option/)).not.toBeInTheDocument();
    await refresh.click();
    await expect.element(page.getByText(/Couldn’t check the shortcut.*Stop agent/)).toBeVisible();
    await expect.element(page.getByText(/Private IPC/)).not.toBeInTheDocument();
    await refresh.click();
    const hint = page.getByText(/Ctrl\+Alt\+Shift\+X.*stop physical input/);
    await expect.element(hint).toBeVisible();
    await expect.element(physical).toHaveAccessibleDescription(/Ctrl\+Alt\+Shift\+X/);
    await page.getByRole("radio", { name: /Report/ }).click();
    const attach = page.getByRole("button", { name: "Allow and attach" });
    await expect
      .element(attach)
      .toHaveAccessibleDescription(/Report.*Mouse and keyboard.*Ctrl\+Alt\+Shift\+X/);
    for (const [width, height] of [
      [1040, 800],
      [350, 660],
      [420, 440],
    ] as const) {
      await page.viewport(width, height);
      await physical.click();
      await expect.element(hint).not.toBeInTheDocument();
      await expect.element(physical).toHaveFocus();
      await userEvent.keyboard(" ");
      await expect.element(physical).toBeChecked();
      await expect.element(physical).toHaveFocus();
      const title = page.getByRole("heading", { name: "Attach a desktop window" });
      const close = page.getByRole("button", { name: "Close", exact: true });
      const scroll = hint.element().closest('[data-slot="scroll-area-viewport"]')!;
      const top = scroll.getBoundingClientRect().top;
      expect(close.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(top);
      expect(title.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(top);
      const bounds = hint.element().getBoundingClientRect();
      expect(bounds.bottom).toBeLessThanOrEqual(scroll.getBoundingClientRect().bottom + 1);
      expect(bounds.bottom).toBeLessThanOrEqual(attach.element().getBoundingClientRect().top);
      expect(bounds.top).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(width);
      expect(hint.element().scrollWidth).toBeLessThanOrEqual(hint.element().clientWidth);
      await page.screenshot({ path: `__screenshots__/native-window/physical-${width}.png` });
    }
    await page.getByRole("checkbox", { name: "Read only" }).click();
    await expect.element(hint).not.toBeInTheDocument();
    expect(request.mock.calls.every(([input]) => ["list", "status"].includes(input.op))).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    await page.viewport(original.width, original.height);
  }
});

it("shows runtime foreground activity for a Windows grant and clears it on takeover", async () => {
  let grant: NativeComputerState["grant"] = null;
  let activity: NonNullable<NativeComputerState["activity"]> = "background";
  let perMonitorDpiAvailable = false;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return {
        grant,
        windows: [capabilitiesWindow],
        ...(perMonitorDpiAvailable ? { foregroundReviewId: "windows-review" } : {}),
        capabilities: {
          ...x11Capabilities,
          session: "windows",
          maturity: "preview",
          maturityNote: "Live desktop behavior is still being verified on Windows.",
          windowCapture: perMonitorDpiAvailable,
          foregroundInput: perMonitorDpiAvailable,
          details: perMonitorDpiAvailable
            ? "Windows UI Automation is available on the interactive desktop."
            : "Windows UI Automation is available. Per-monitor DPI mapping is unavailable.",
        },
      };
    if (input.op === "attach")
      grant = {
        window: capabilitiesWindow,
        selector: "window:physical",
        mode: "agent",
        foreground: input.foreground,
      };
    if (input.op === "take" && grant) grant = { ...grant, mode: "user" };
    if (input.op === "resume" && grant) {
      grant = { ...grant, mode: "agent" };
      return { grant };
    }
    if (input.op === "status") return { grant, activity };
    return { grant };
  });
  const access = (activeAgentTurn: boolean) => (
    <NativeWindowAccess
      enabled
      activeAgentTurn={activeAgentTurn}
      location={capabilitiesLocation}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(false));
  await page.getByRole("button", { name: "Attach desktop window" }).click();
  const physicalInput = page.getByRole("checkbox", { name: physicalInputLabel });
  await expect.element(page.getByText("Window capture unavailable")).toBeVisible();
  await expect.element(physicalInput).not.toBeInTheDocument();
  perMonitorDpiAvailable = true;
  await page.getByRole("button", { name: "Refresh windows" }).click();
  await expect.element(page.getByText("Window capture available")).toBeVisible();
  await expect.element(physicalInput).not.toBeChecked();
  await physicalInput.click();
  await page.getByRole("radio", { name: /Report/ }).click();
  await page.getByRole("button", { name: "Allow and attach" }).click();
  expect(request).toHaveBeenLastCalledWith({
    op: "attach",
    threadId: capabilitiesLocation.threadId,
    windowId: capabilitiesWindow.id,
    reviewedWindow: capabilitiesWindow,
    replaces: null,
    foreground: true,
    foregroundReviewId: "windows-review",
  });
  const foregroundStep = page.getByText(
    "Agent has control. Bring this window to the front for physical input.",
  );
  const idle = page.getByText("Agent has control", { exact: true });
  await expect.element(idle).toBeVisible();
  await expect
    .element(page.getByText("Preview", { exact: true }))
    .toHaveAttribute("title", "Live desktop behavior is still being verified on Windows.");
  await expect.element(foregroundStep).not.toBeInTheDocument();
  expect(request.mock.calls.filter(([input]) => input.op === "status")).toHaveLength(1);

  activity = "checking_foreground";
  await view.rerender(access(true));
  await expect
    .element(page.getByText("Agent is checking if this window is in front"))
    .toBeVisible();
  activity = "foreground";
  await expect.element(page.getByText("Agent used physical input")).toBeVisible();

  activity = "needs_foreground";
  await view.rerender(access(false));
  await expect.element(foregroundStep).toBeVisible();
  await page.getByRole("button", { name: "My turn" }).click();
  await expect.element(page.getByText("You have control")).toBeVisible();
  await expect.element(foregroundStep).not.toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith({
    op: "take",
    threadId: capabilitiesLocation.threadId,
    selector: "window:physical",
  });
  await page.getByRole("button", { name: "Return to agent" }).click();
  await expect.element(idle).toBeVisible();
  await expect.element(foregroundStep).not.toBeInTheDocument();
});

it("ignores status for a different attachment and a pending refresh after keyboard revocation", async () => {
  const location = capabilitiesLocation;
  const grant = {
    window: capabilitiesWindow,
    selector: "window:current",
    mode: "agent",
    foreground: true,
  } as const;
  let resolveStatus!: (state: NativeComputerState) => void;
  const pending = new Promise<NativeComputerState>((resolve) => {
    resolveStatus = resolve;
  });
  const request = vi.fn((_input: NativeComputerCommand) => pending);
  request.mockResolvedValueOnce({ grant });
  request.mockResolvedValueOnce({
    grant: { ...grant, window: { ...grant.window, pid: grant.window.pid + 1 } },
    activity: "needs_foreground",
  });
  const access = (isActivePane: boolean) => (
    <NativeWindowAccess
      enabled
      activeAgentTurn
      isActivePane={isActivePane}
      location={location}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(false));
  const idle = page.getByText("Agent has control", { exact: true });
  await expect.element(idle).toBeVisible();
  expect(request).toHaveBeenCalledExactlyOnceWith({ op: "status", threadId: location.threadId });

  await view.rerender(access(true));
  await expect.poll(() => request.mock.calls.length).toBe(3);
  await expect.element(idle).toBeVisible();
  publish({ location: { ...location, threadId: ThreadId.make("other") }, state: { grant: null } });
  publish({
    location: { ...location, environmentId: EnvironmentId.make("other") },
    state: { grant: null },
  });
  await expect.element(idle).toBeVisible();

  publish({ location, state: { grant: null } });
  const attach = page.getByRole("button", { name: "Attach desktop window" });
  await expect.element(attach).toBeVisible();
  resolveStatus({ grant, activity: "needs_foreground" });
  await view.rerender(access(true));
  await expect.element(attach).toBeVisible();
});

it("updates the window controls after a scoped keyboard takeover or revocation", async () => {
  const threadId = ThreadId.make("window-keyboard");
  const location = { projectId: "test", environmentId: null, threadId };
  let grant: NativeComputerState["grant"] = {
    window: {
      id: "chosen",
      app: "Example",
      title: "Document",
      pid: 107,
      frame: { x: 8, y: 8, width: 800, height: 600 },
    },
    selector: "window:exact",
    mode: "agent",
    foreground: false,
  };
  const request = vi.fn(async (command: NativeComputerCommand): Promise<NativeComputerState> => {
    if (command.op === "take" && grant) grant = { ...grant, mode: "user" };
    if (command.op === "revoke") grant = null;
    return { grant };
  });
  await render(
    <NativeWindowAccess enabled location={location} request={request} attachToDraft={vi.fn()} />,
  );
  await expect.element(page.getByText("Agent has control")).toBeVisible();
  publish({ location: { ...location, projectId: "other" }, state: { grant: null } });
  await expect.element(page.getByText("Agent has control")).toBeVisible();
  await expect(
    runNativeWindowHandoff(request, threadId, "take", "window:stale", () => true),
  ).rejects.toThrow("focused desktop window");
  expect(request.mock.calls.every(([command]) => command.op === "status")).toBe(true);
  publish({
    location,
    state: await runNativeWindowHandoff(request, threadId, "take", "window:exact", () => true),
  });
  await expect.element(page.getByText("You have control")).toBeVisible();
  expect(request).toHaveBeenLastCalledWith({ op: "take", threadId, selector: "window:exact" });
  publish({
    location,
    state: await runNativeWindowHandoff(request, threadId, "revoke", undefined, () => true),
  });
  await expect.element(page.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
  expect(request).toHaveBeenLastCalledWith({ op: "revoke", threadId, selector: "window:exact" });
});

const handoffLocation = {
  projectId: "example",
  environmentId: EnvironmentId.make("native-owner"),
  threadId: ThreadId.make("native-return"),
};
const taken = {
  window: {
    id: "chosen",
    app: "Example",
    title: "Report",
    pid: 107,
    frame: { x: 8, y: 8, width: 800, height: 600 },
  },
  selector: "window:original",
  mode: "user",
  foreground: false,
  takeoverId: "original-takeover",
} as const;
const returned = { ...taken, mode: "agent" } as const;
const verifiedReturn = { grant: returned, continuationId: "verified-native-demo" };

function openPeerChannel() {
  return new BroadcastChannel(
    JSON.stringify([
      NATIVE_WINDOW_UPDATED_EVENT,
      handoffLocation.environmentId,
      handoffLocation.projectId,
      handoffLocation.threadId,
    ]),
  );
}

it.each(["confirming a drag", "preparing a thread"] as const)(
  "cancels stale permission when another composer changes access while %s",
  async (stage) => {
    let grant: NativeComputerState["grant"] = returned;
    const request = vi.fn(
      async (input: NativeComputerCommand): Promise<NativeComputerState> =>
        input.op === "list" ? { grant, windows: [capabilitiesWindow] } : { grant },
    );
    let finishPreparation!: () => void;
    const prepareThread = vi.fn(
      () =>
        new Promise<void>((done) => {
          finishPreparation = done;
        }),
    );
    const attachToDraft = vi.fn();
    await render(
      <NativeWindowAccess
        enabled
        location={handoffLocation}
        request={request}
        prepareThread={prepareThread}
        attachToDraft={attachToDraft}
      />,
    );
    await page.getByRole("button", { name: "Desktop window: Report" }).click();
    const row = page.getByRole("radio", { name: /Report/ });
    await row.click();
    const peer = openPeerChannel();
    let confirm: ((approved: boolean) => void) | undefined;
    const stop = subscribeToConfirm((request) => {
      confirm = request?.resolve;
    });
    try {
      let pending: Promise<void> | undefined;
      if (stage === "confirming a drag") {
        const transfer = new DataTransfer();
        row
          .element()
          .dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
        const approve = takeNativeWindowDrop(transfer, handoffLocation);
        expect(approve).toBeDefined();
        pending = approve!(() => true);
        expect(confirm).toBeDefined();
      } else {
        await page.getByRole("button", { name: "Allow and attach" }).click();
        await vi.waitFor(() => expect(prepareThread).toHaveBeenCalledOnce());
      }
      grant = readOnlyGrant;
      peer.postMessage("changed");
      await expect.element(page.getByText("Window access unknown")).toBeVisible();
      if (stage === "confirming a drag") {
        confirm!(true);
        await pending;
        expect(prepareThread).not.toHaveBeenCalled();
      } else finishPreparation();
      await expect.element(page.getByText("Agent has read-only access")).toBeVisible();
      expect(
        request.mock.calls.every(([input]) => input.op === "status" || input.op === "list"),
      ).toBe(true);
      expect(attachToDraft).not.toHaveBeenCalled();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    } finally {
      confirm?.(false);
      stop();
      peer.close();
    }
  },
);

it.each(["stopped", "replaced", "taken", "resumed", "unchanged", "offline"] as const)(
  "rechecks a late grant before publishing or rolling back a peer update (%s)",
  async (scenario) => {
    const issued = {
      window: capabilitiesWindow,
      selector: "window:issued",
      mode: "agent",
      foreground: false,
    } as const;
    let finish!: (result: NativeComputerState) => void;
    const pending = new Promise<NativeComputerState>((resolve) => {
      finish = resolve;
    });
    let approving = false;
    const check = vi.fn(async (): Promise<NativeComputerState> => {
      if (scenario === "offline") throw new Error("Offline");
      if (scenario === "stopped") return { grant: null };
      if (scenario === "replaced") return { grant: readOnlyGrant };
      if (scenario === "taken") return { grant: { ...issued, mode: "user", takeoverId: "new" } };
      if (scenario === "resumed") return { grant: { ...issued, takeoverId: "new" } };
      return { grant: { ...issued } };
    });
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === "list") return { grant: null, windows: [capabilitiesWindow] };
      if (input.op === "attach") {
        approving = true;
        return pending;
      }
      return approving ? check() : { grant: null };
    });
    const attachToDraft = vi.fn();
    await render(
      <NativeWindowAccess
        enabled
        location={handoffLocation}
        request={request}
        attachToDraft={attachToDraft}
      />,
    );
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    await page.getByRole("radio", { name: /Report/ }).click();
    await page.getByRole("button", { name: "Allow and attach" }).click();
    await expect.element(page.getByText("Attaching…")).toBeVisible();
    const peer = openPeerChannel();
    try {
      peer.postMessage("changed");
      await expect.element(page.getByText("Window access unknown")).toBeVisible();
      expect(check).not.toHaveBeenCalled();
      finish({ grant: issued });
      if (scenario === "unchanged") {
        await expect.element(page.getByText("Agent has control")).toBeVisible();
        expect(attachToDraft).toHaveBeenCalledOnce();
        expect(check.mock.invocationCallOrder[0]).toBeLessThan(
          attachToDraft.mock.invocationCallOrder[0]!,
        );
      } else {
        await expect
          .element(page.getByRole("alert"))
          .toHaveTextContent(scenario === "offline" ? "Check access" : "Window access changed");
        expect(attachToDraft).not.toHaveBeenCalled();
        if (scenario === "taken")
          await expect.element(page.getByText("You have control")).toBeVisible();
        if (scenario === "replaced")
          await expect.element(page.getByText("Agent has read-only access")).toBeVisible();
        if (scenario === "stopped")
          await expect
            .element(page.getByRole("button", { name: "Stop agent" }))
            .not.toBeInTheDocument();
      }
      expect(check).toHaveBeenCalledOnce();
      expect(request.mock.calls.filter(([input]) => input.op === "revoke")).toHaveLength(0);
    } finally {
      peer.close();
    }
  },
);

it("syncs idle composers for one conversation without broadcasting window or handoff data", async () => {
  const signals = vi.spyOn(BroadcastChannel.prototype, "postMessage");
  let grant: NativeComputerState["grant"] = null;
  const primary = vi.fn(
    async (_: NativeComputerCommand): Promise<NativeComputerState> => ({ grant }),
  );
  const unrelated = vi.fn(async (): Promise<NativeComputerState> => ({ grant: null }));
  const popout = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list") return { grant, windows: [taken.window] };
    if (input.op === "attach" || input.op === "resume") grant = returned;
    if (input.op === "take") grant = taken;
    if (input.op === "revoke") grant = null;
    return { grant };
  });
  const attachToDraft = vi.fn();
  await render(
    <>
      <section aria-label="Main">
        <NativeWindowAccess
          enabled
          location={handoffLocation}
          request={primary}
          attachToDraft={attachToDraft}
        />
      </section>
      <section aria-label="Pop-out">
        <NativeWindowAccess
          enabled
          location={handoffLocation}
          request={popout}
          attachToDraft={vi.fn()}
        />
      </section>
      <NativeWindowAccess
        enabled
        location={{ ...handoffLocation, environmentId: EnvironmentId.make("another-desktop") }}
        request={unrelated}
        attachToDraft={vi.fn()}
      />
    </>,
  );
  const main = page.getByRole("region", { name: "Main" });
  const pop = page.getByRole("region", { name: "Pop-out" });
  await pop.getByRole("button", { name: "Attach desktop window" }).click();
  await page.getByRole("radio", { name: /Report/ }).click();
  // Opening the picker can give the test document window focus.
  primary.mockClear();
  unrelated.mockClear();
  await page.getByRole("button", { name: "Allow and attach" }).click();
  await expect.element(main.getByRole("button", { name: "Stop agent" })).toBeEnabled();
  await pop.getByRole("button", { name: "My turn" }).click();
  await expect.element(main.getByText("You have control")).toBeVisible();
  await main.getByRole("textbox").fill("Private demonstration note");
  await pop.getByRole("button", { name: "Return to agent" }).click();
  await expect.element(main.getByText("Agent has control")).toBeVisible();
  await expect.element(main.getByRole("textbox")).not.toBeInTheDocument();
  await pop.getByRole("button", { name: "Stop agent" }).click();
  await expect.element(main.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
  expect(primary.mock.calls.map(([input]) => input)).toEqual(
    Array(4).fill({ op: "status", threadId: handoffLocation.threadId }),
  );
  expect(unrelated).not.toHaveBeenCalled();
  expect(signals.mock.calls).toEqual(Array(4).fill(["changed"]));
  expect(attachToDraft).not.toHaveBeenCalled();
  expect(dispatchCommand).not.toHaveBeenCalled();
});

it("rechecks ownership on activation and focus, ignoring late checks after a local Stop", async () => {
  let grant: NativeComputerState["grant"] = taken;
  const request = vi.fn(async (command: NativeComputerCommand): Promise<NativeComputerState> => {
    if (command.op === "revoke") grant = null;
    return { grant };
  });
  const access = (active: boolean) => (
    <NativeWindowAccess
      enabled
      isActivePane={active}
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(true));
  const correction = page.getByRole("textbox");
  await correction.fill("A note for this takeover only");
  request.mockClear();
  window.dispatchEvent(new Event("focus"));
  await expect.poll(() => request.mock.calls.length).toBe(1);
  await expect.element(correction).toHaveValue("A note for this takeover only");
  await view.rerender(access(false));
  grant = { ...taken, takeoverId: "another-takeover" };
  await view.rerender(access(true));
  await expect.element(correction).toHaveValue("");
  grant = { ...returned, selector: "window:replacement", window: capabilitiesWindow };
  window.dispatchEvent(new Event("focus"));
  await expect.element(page.getByText("Agent has control")).toBeVisible();
  let resolve!: (value: NativeComputerState) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  window.dispatchEvent(new Event("focus"));
  await expect.poll(() => request.mock.calls.length).toBe(4);
  await page.getByRole("button", { name: "Stop agent" }).click();
  expect(request).toHaveBeenLastCalledWith({
    op: "revoke",
    threadId: handoffLocation.threadId,
    selector: "window:replacement",
  });
  resolve({ grant: taken });
  await view.rerender(access(true));
  await expect.element(page.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
  expect(dispatchCommand).not.toHaveBeenCalled();
});

it("cancels a pending physical choice and checks an idle grant on desktop Stop", async () => {
  const listeners = new Set<(action: string) => void>();
  vi.stubGlobal("desktopBridge", {
    onMenuAction(listener: (action: string) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const dispatch = (action: string) => listeners.forEach((listener) => listener(action));
  let grant: NativeComputerState["grant"] = null;
  let foregroundReviewId = "first-review";
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "list")
      return {
        grant,
        windows: [capabilitiesWindow],
        capabilities: x11Capabilities,
        foregroundReviewId,
      };
    if (input.op === "attach")
      grant = { ...returned, foreground: true, window: capabilitiesWindow };
    return { grant };
  });
  const add = vi.fn();
  try {
    const view = await render(
      <NativeWindowAccess
        enabled
        location={capabilitiesLocation}
        request={request}
        attachToDraft={add}
      />,
    );
    const open = page.getByRole("button", { name: "Attach desktop window" });
    const choose = async () => {
      await open.click();
      await page.getByRole("radio", { name: /Report/ }).click();
      const physical = page.getByRole("checkbox", { name: physicalInputLabel });
      await expect.element(physical).not.toBeChecked();
      await physical.click();
    };
    await choose();
    dispatch("agent-stop-all");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(add).not.toHaveBeenCalled();
    foregroundReviewId = "new-review";
    await choose();
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => request.mock.calls.at(-1)?.[0].op).toBe("status");
    await page.getByRole("button", { name: "Allow and attach" }).click();
    await expect.element(page.getByRole("button", { name: "Stop agent" })).toBeEnabled();
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "attach",
        foreground: true,
        foregroundReviewId: "new-review",
      }),
    );
    expect(await (add.mock.calls[0]![0] as File).text()).not.toContain("new-review");
    request.mockClear();
    // Delivery to the composer can precede delivery to the backend.
    dispatch("agent-stop-all");
    await expect.poll(() => request.mock.calls.length).toBe(1);
    grant = null;
    dispatch(DESKTOP_PHYSICAL_INPUT_STOPPED);
    await expect.element(open).toBeEnabled();
    expect(request.mock.calls.map(([input]) => input.op)).toEqual(["status", "status"]);
    await view.unmount();
    expect(listeners.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("hides stale ownership while disconnected and checks access on reconnect", async () => {
  let close!: () => void;
  let open!: () => void;
  const stopOpen = vi.fn();
  const stopClose = vi.fn();
  getWsTransport.mockReturnValueOnce({
    onOpen(listener: () => void) {
      open = listener;
      listener();
      return stopOpen;
    },
    onClose(listener: () => void) {
      close = listener;
      return stopClose;
    },
  });
  const request = vi.fn(async (): Promise<NativeComputerState> => ({ grant: null }));
  request.mockResolvedValueOnce({ grant: taken });
  const view = await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await expect.element(page.getByText("You have control")).toBeVisible();
  expect(request).toHaveBeenCalledOnce();
  close();
  await expect.element(page.getByText("Window access unknown")).toBeVisible();
  await expect.element(page.getByText("You have control")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Stop agent" })).toBeEnabled();
  open();
  await expect.element(page.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
  expect(request).toHaveBeenCalledTimes(2);
  await view.unmount();
  expect(stopOpen).toHaveBeenCalledOnce();
  expect(stopClose).toHaveBeenCalledOnce();
});

it("tracks the first physical action after leaving the conversation and stops when it settles", async () => {
  const previous = appAtomRegistry.get(readModelStateAtom);
  const setRunning = (running: boolean) => {
    const thread = {
      id: handoffLocation.threadId,
      environmentId: handoffLocation.environmentId,
      projectId: handoffLocation.projectId,
      session: { status: running ? "running" : "closed" },
      sidebarWork: { running },
    } as Thread;
    appAtomRegistry.set(readModelStateAtom, { ...previous, threads: [thread] });
  };
  const grant = { ...returned, foreground: true };
  let activity: NonNullable<NativeComputerState["activity"]> = "background";
  const request = vi.fn(
    async (_input: NativeComputerCommand): Promise<NativeComputerState> => ({
      grant,
      activity,
    }),
  );
  const entries = () => Object.values(usePhysicalInputStore.getState().entries);
  try {
    setRunning(true);
    const view = await render(
      <NativeWindowAccess
        enabled
        activeAgentTurn
        location={handoffLocation}
        request={request}
        attachToDraft={vi.fn()}
      />,
    );
    await expect.poll(() => request.mock.calls.length).toBe(2);
    expect(entries()).toEqual([]);
    await view.unmount();
    activity = "foreground";
    await expect
      .poll(entries, { timeout: 4000 })
      .toEqual([{ location: handoffLocation, activity }]);
    setRunning(false);
    await expect.poll(entries, { timeout: 1000 }).toEqual([]);
    expect(request.mock.calls.map(([input]) => input.op)).toEqual(["status", "status", "status"]);
  } finally {
    appAtomRegistry.set(readModelStateAtom, previous);
  }
});

it("recovers from an unavailable status check without listing other windows", async () => {
  const request = vi.fn(
    async (_: NativeComputerCommand): Promise<NativeComputerState> => ({
      grant: returned,
    }),
  );
  request.mockRejectedValueOnce(new Error("Disconnected"));
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await expect.element(page.getByRole("status")).toHaveTextContent("Window access unknown");
  await page.getByRole("button", { name: "Check access" }).click();
  await expect.element(page.getByRole("status")).toHaveTextContent("Agent has control");
  expect(request.mock.calls.map(([command]) => command.op)).toEqual(["status", "status"]);
});

it.each(["connected", "offline"] as const)(
  "shows a grant after a lost attach reply when the status check is %s",
  async (connection) => {
    const attachToDraft = vi.fn();
    let grant: NativeComputerState["grant"] = null;
    let offline = connection === "offline";
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === "list") return { grant, windows: [taken.window] };
      if (input.op === "attach") {
        grant = returned;
        throw new Error("Reply lost");
      }
      if (input.op === "status" && grant && offline) throw new Error("Offline");
      if (input.op === "revoke") grant = null;
      return { grant };
    });
    await render(
      <NativeWindowAccess
        enabled
        location={handoffLocation}
        request={request}
        attachToDraft={attachToDraft}
      />,
    );
    await page.getByRole("button", { name: "Attach desktop window" }).click();
    await page.getByRole("radio", { name: /Report/ }).click();
    await page.getByRole("button", { name: "Allow and attach" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    if (offline) {
      await expect.element(page.getByText("Window access unknown")).toBeVisible();
      offline = false;
      await page.getByRole("button", { name: "Check access" }).click();
    } else {
      await expect.element(page.getByRole("alert")).toHaveTextContent(/draft/);
    }
    await expect.element(page.getByText("Agent has control")).toBeVisible();
    expect(attachToDraft).not.toHaveBeenCalled();
    expect(request.mock.calls.filter(([command]) => command.op === "attach")).toHaveLength(1);
    await page.getByRole("button", { name: "Stop agent" }).click();
    expect(request).toHaveBeenLastCalledWith({
      op: "revoke",
      threadId: handoffLocation.threadId,
      selector: returned.selector,
    });
  },
);

it.each([
  ["My turn", "take", returned, taken, "You have control"],
  ["Return to agent", "resume", taken, returned, "Agent has control"],
  ["Stop agent", "revoke", returned, null, null],
] as const)(
  "reconciles a lost %s reply without repeating the operation",
  async (button, op, before, after, label) => {
    let grant: NativeComputerState["grant"] = before;
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === op) {
        grant = after;
        throw new Error("Reply lost");
      }
      return { grant };
    });
    await render(
      <NativeWindowAccess
        enabled
        location={handoffLocation}
        request={request}
        attachToDraft={vi.fn()}
      />,
    );
    await page.getByRole("button", { name: button }).click();
    if (label) await expect.element(page.getByText(label)).toBeVisible();
    else
      await expect
        .element(page.getByRole("button", { name: "Attach desktop window" }))
        .toBeVisible();
    expect(request.mock.calls.map(([input]) => input.op)).toEqual(["status", op, "status"]);
    expect(dispatchCommand).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "recovers a lost return receipt once, including after offline=%s",
  async (offline) => {
    let resumed = false;
    let connected = !offline;
    const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
      if (input.op === "resume") {
        resumed = true;
        throw new Error("Reply lost");
      }
      if (!resumed) return { grant: taken };
      if (!connected) throw new Error("Offline");
      if (input.op === "status" && input.returnFor) {
        expect(input.returnFor).toEqual({ selector: taken.selector, takeoverId: taken.takeoverId });
        return verifiedReturn;
      }
      return { grant: returned };
    });
    await render(
      <NativeWindowAccess
        enabled
        location={handoffLocation}
        request={request}
        attachToDraft={vi.fn()}
      />,
    );
    await page
      .getByRole("textbox", { name: "Meaning of the demonstrated window step" })
      .fill("Private correction");
    await page.getByRole("button", { name: "Return to agent" }).click();
    if (offline) {
      await expect.element(page.getByText("Window access unknown")).toBeVisible();
      expect(dispatchCommand).not.toHaveBeenCalled();
      connected = true;
      await page.getByRole("button", { name: "Check access" }).click();
    }
    await expect.element(page.getByText("Agent has control")).toBeVisible();
    await vi.waitFor(() =>
      expect(dispatchCommand).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          commandId: verifiedReturn.continuationId,
          messageId: verifiedReturn.continuationId,
          nativeWindowContinuation: true,
          threadId: handoffLocation.threadId,
          text: expect.not.stringContaining("Private correction"),
        }),
      ),
    );
    expect(request.mock.calls.filter(([input]) => input.op === "resume")).toHaveLength(1);
    expect(request).toHaveBeenLastCalledWith({ op: "status", threadId: handoffLocation.threadId });
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  },
);

it("keeps a correction after failed verification and resumes only on an explicit retry", async () => {
  let attempts = 0;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "resume") {
      attempts++;
      if (attempts === 1)
        throw new Error(
          "Could not verify the attached window. Make sure it’s visible, then choose Return to agent again.",
        );
      return verifiedReturn;
    }
    return { grant: attempts > 1 ? returned : taken };
  });
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  const correction = page.getByRole("textbox", { name: "Meaning of the demonstrated window step" });
  await correction.fill("Corrected the report.");
  const resume = page.getByRole("button", { name: "Return to agent" });
  await resume.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(/Return to agent again/);
  await expect.element(page.getByText("You have control")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Stop agent" })).toBeEnabled();
  await expect.element(correction).toHaveValue("Corrected the report.");
  expect(attempts).toBe(1);
  expect(dispatchCommand).not.toHaveBeenCalled();
  await resume.click();
  await expect.element(page.getByText("Agent has control")).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledTimes(1));
  const requests = request.mock.calls
    .map(([input]) => input)
    .filter((input) => input.op === "resume");
  expect(requests).toEqual(
    Array(2).fill({
      op: "resume",
      threadId: handoffLocation.threadId,
      selector: taken.selector,
      takeoverId: taken.takeoverId,
      meaning: "Corrected the report.",
    }),
  );
});

it("keeps Stop available when access is unknown after returning control", async () => {
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "revoke") return { grant: null };
    throw new Error("Offline");
  });
  request.mockResolvedValueOnce({ grant: taken });
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  const resume = page.getByRole("button", { name: "Return to agent" });
  await resume.click();
  await expect.element(page.getByText("Window access unknown")).toBeVisible();
  await expect.element(page.getByText("You have control")).not.toBeInTheDocument();
  await expect.element(resume).toBeDisabled();
  await page.getByRole("button", { name: "Stop agent" }).click();
  await expect.element(page.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
  expect(request.mock.calls.map(([input]) => input.op)).toEqual([
    "status",
    "resume",
    "status",
    "revoke",
  ]);
});

it("discards a late reconciliation after a keyboard revocation", async () => {
  let resolveCheck!: (state: NativeComputerState) => void;
  const check = new Promise<NativeComputerState>((resolve) => {
    resolveCheck = resolve;
  });
  const request = vi.fn((_input: NativeComputerCommand) => check);
  request.mockResolvedValueOnce({ grant: taken }).mockRejectedValueOnce(new Error("Reply lost"));
  const view = () => (
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const rendered = await render(view());
  await page.getByRole("button", { name: "Return to agent" }).click();
  await expect.poll(() => request.mock.calls.length).toBe(3);
  publish({ location: handoffLocation, state: { grant: null } });
  resolveCheck({ grant: returned });
  await rendered.rerender(view());
  await expect.element(page.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(dispatchCommand).not.toHaveBeenCalled();
});

it("shows the last action as it settles and clears it when the user takes control", async () => {
  let state: NativeComputerState = {
    grant: returned,
    lastAction: { operation: "setValue", state: "running" },
  };
  const request = vi.fn(
    async (input: NativeComputerCommand): Promise<NativeComputerState> =>
      input.op === "take" ? { grant: taken } : state,
  );
  const access = (activeAgentTurn: boolean) => (
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      activeAgentTurn={activeAgentTurn}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(true));
  await expect.element(page.getByRole("status")).toHaveTextContent("Updating a field…");
  state = { grant: returned, lastAction: { operation: "setValue", state: "verified" } };
  await view.rerender(access(false));
  await expect.element(page.getByRole("status")).toHaveTextContent("Field update verified");
  state = { grant: returned, lastAction: { operation: "click", state: "unchanged" } };
  await view.rerender(access(true));
  await expect.element(page.getByRole("status")).toHaveTextContent("No change after click");
  await page.getByRole("button", { name: "My turn" }).click();
  await expect.element(page.getByRole("status")).toHaveTextContent(/^You have control$/);
});

it.each([
  ["click", "Checking the result of the click…", "verified", "Click verified"],
  ["readText", "Reading field text…", "observed", "Field text read"],
  ["snapshot", "Waiting for the requested state…", "verified", "Requested state found"],
  ["snapshot", "Waiting for the requested state…", "unverified", "Requested state not confirmed"],
  ["screenshot", "Waiting for a visual change…", "unchanged", "No visual change observed"],
  ["screenshot", "Waiting for a visual change…", "unverified", "Visual change not confirmed"],
  ["screenshot", "Waiting for a visual change…", "observed", "Window captured"],
] as const)(
  "follows a pending %s check from %s to %s",
  async (operation, pending, state, result) => {
    let finish!: (state: NativeComputerState) => void;
    const confirmed = new Promise<NativeComputerState>((resolve) => {
      finish = resolve;
    });
    const request = vi
      .fn(() => confirmed)
      .mockResolvedValueOnce({
        grant: returned,
        lastAction: { operation, state: operation === "readText" ? "running" : "verifying" },
      });
    await render(
      <NativeWindowAccess
        enabled
        location={handoffLocation}
        request={request}
        attachToDraft={vi.fn()}
      />,
    );
    await expect.element(page.getByRole("status")).toHaveTextContent(pending);
    finish({ grant: returned, lastAction: { operation, state } });
    await expect.element(page.getByRole("status")).toHaveTextContent(result);
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it("distinguishes incomplete reads during a task, takeover and an idle return", async () => {
  let state: NativeComputerState = {
    grant: returned,
    lastAction: { operation: "snapshot", state: "observed" },
    incompleteView: true,
  };
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "take") state = { grant: taken, incompleteView: true };
    if (input.op === "resume") state = { grant: returned, incompleteView: true };
    return state;
  });
  const access = (activeAgentTurn: boolean) => (
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      activeAgentTurn={activeAgentTurn}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(true));
  const status = page.getByRole("status");
  await expect.element(status).toHaveTextContent("Some window controls couldn’t be read");
  state = { grant: returned, lastAction: { operation: "snapshot", state: "observed" } };
  await view.rerender(access(false));
  await expect.element(status).toHaveTextContent("Window controls read");
  await page.getByRole("button", { name: "My turn" }).click();
  await expect.element(status).toHaveTextContent("Add a note to help the agent continue.");
  await page.getByRole("button", { name: "Return to agent" }).click();
  await expect.element(status).toHaveTextContent("Send a message to continue.");
  await expect.element(page.getByRole("button", { name: "Stop agent" })).toBeEnabled();
  expect(dispatchCommand).not.toHaveBeenCalled();
});

it("updates refusal guidance even when the same action fails twice and clears it on takeover", async () => {
  let state: NativeComputerState = {
    grant: returned,
    lastAction: { operation: "click", state: "failed", reason: "target_occluded" },
  };
  const request = vi.fn(
    async (command: NativeComputerCommand): Promise<NativeComputerState> =>
      command.op === "take" ? { grant: taken } : state,
  );
  const access = (activeAgentTurn: boolean) => (
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      activeAgentTurn={activeAgentTurn}
      request={request}
      attachToDraft={vi.fn()}
    />
  );
  const view = await render(access(true));
  const status = page.getByRole("status");
  await expect.element(status).toHaveTextContent("Make sure the target is visible");
  state = {
    grant: returned,
    lastAction: { operation: "click", state: "failed", reason: "input_busy" },
  };
  await view.rerender(access(false));
  await expect.element(status).toHaveTextContent("The keyboard or pointer was in use");
  state = {
    grant: returned,
    lastAction: { operation: "key", state: "failed", reason: "focus_unconfirmed" },
  };
  await view.rerender(access(true));
  await expect.element(status).toHaveTextContent("Tabs couldn’t confirm which control has focus");
  state = {
    grant: returned,
    lastAction: { operation: "screenshot", state: "failed", reason: "sensitive_field" },
  };
  await view.rerender(access(false));
  await expect.element(status).toHaveTextContent("Protected field. Choose My turn to handle it");
  await page.getByRole("button", { name: "My turn" }).click();
  await expect.element(status).toHaveTextContent(/^You have control$/);
});

it("follows a pending window operation through completion after the turn settles", async () => {
  const request = vi.fn(
    async (): Promise<NativeComputerState> => ({
      grant: returned,
      lastAction: { operation: "screenshot", state: "observed" },
    }),
  );
  request.mockResolvedValueOnce({
    grant: returned,
    lastAction: { operation: "screenshot", state: "running" },
  });
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await expect.element(page.getByRole("status")).toHaveTextContent("Window captured");
  expect(request).toHaveBeenCalledTimes(2);
});

it("reveals only the attached window on request and keeps Stop available during a slow reveal", async () => {
  let resolveReveal!: (result: NativeComputerState) => void;
  const reveal = new Promise<NativeComputerState>((resolve) => {
    resolveReveal = resolve;
  });
  const state: NativeComputerState = {
    grant: { ...returned, foreground: true },
    activity: "needs_foreground",
    lastAction: { operation: "click", state: "failed" },
  };
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "reveal") return reveal;
    if (input.op === "revoke") return { grant: null };
    return state;
  });
  const view = await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent(/Bring this window to the front/);
  expect(request.mock.calls.every(([command]) => command.op === "status")).toBe(true);
  await page.getByRole("button", { name: "Show attached window" }).click();
  expect(request).toHaveBeenLastCalledWith({
    op: "reveal",
    threadId: handoffLocation.threadId,
    selector: taken.selector,
  });
  await page.getByRole("button", { name: "Stop agent" }).click();
  const picker = page.getByRole("button", { name: "Attach desktop window" });
  await expect.element(picker).toBeVisible();
  resolveReveal(state);
  await view.rerender(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await expect.element(picker).toBeVisible();
});

it("keeps a correction out of the composer and clears it on a fresh keyboard takeover", async () => {
  const request = vi.fn(
    async (_: NativeComputerCommand): Promise<NativeComputerState> => ({ grant: taken }),
  );
  const submit = vi.fn();
  await render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <NativeWindowAccess
        enabled
        location={handoffLocation}
        request={request}
        attachToDraft={vi.fn()}
      />
      <button type="submit">Send message</button>
    </form>,
  );
  const correction = page.getByRole("textbox", { name: "Meaning of the demonstrated window step" });
  await correction.fill("This writes the current month.");
  await userEvent.keyboard("{Enter}");
  expect(submit).not.toHaveBeenCalled();
  expect(requestNativeWindowAttach(handoffLocation)).toBe(false);
  expect(request.mock.calls.every(([command]) => command.op === "status")).toBe(true);
  publish({ location: handoffLocation, state: { grant: { ...taken, takeoverId: "next" } } });
  await expect.element(correction).toHaveValue("");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("leaves the thread idle when returning control provides no verified step", async () => {
  const request = vi.fn(
    async (input: NativeComputerCommand): Promise<NativeComputerState> =>
      input.op === "resume" ? { grant: returned } : { grant: taken },
  );
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Return to agent" }).click();
  await expect.element(page.getByText("Agent has control")).toBeVisible();
  expect(environmentApi).not.toHaveBeenCalled();
  expect(dispatchCommand).not.toHaveBeenCalled();
});

it("does not queue a delayed return if the same agent already started work", async () => {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("already-working");
  const request = vi.fn(
    async (_input: NativeComputerCommand): Promise<NativeComputerState> => ({
      grant: returned,
      lastAction: { operation: "snapshot", state: "observed" },
    }),
  );
  request.mockResolvedValueOnce({ grant: taken }).mockResolvedValueOnce(verifiedReturn);
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Return to agent" }).click();
  await vi.waitFor(() =>
    expect(add).toHaveBeenCalledWith({
      type: "warning",
      title: "The approved handoff has changed",
    }),
  );
  expect(dispatchCommand).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([command]) => command.op)).toEqual(["status", "resume", "status"]);
});

it("blocks a continuation when a keyboard revocation supersedes a pending status response", async () => {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("stale-native");
  let resolveStatus!: (state: NativeComputerState) => void;
  const status = new Promise<NativeComputerState>((resolve) => {
    resolveStatus = resolve;
  });
  const verifyStatus = vi.fn(() => status);
  let resumed = false;
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "resume") {
      resumed = true;
      return verifiedReturn;
    }
    if (resumed && input.op === "status") return verifyStatus();
    return { grant: taken };
  });
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Return to agent" }).click();
  await vi.waitFor(() => expect(verifyStatus).toHaveBeenCalledOnce());
  publish({ location: handoffLocation, state: { grant: null } });
  resolveStatus({ grant: returned });
  await vi.waitFor(() =>
    expect(add).toHaveBeenCalledWith({
      type: "warning",
      title: "The approved handoff has changed",
    }),
  );
  expect(dispatchCommand).not.toHaveBeenCalled();
});

it("blocks a late continuation while another composer's Stop is being confirmed", async () => {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("stale-return");
  let grant: NativeComputerState["grant"] = taken;
  let finishVerification!: (value: NativeComputerState) => void;
  let finishRefresh!: (value: NativeComputerState) => void;
  const verification = new Promise<NativeComputerState>((done) => {
    finishVerification = done;
  });
  const refresh = new Promise<NativeComputerState>((done) => {
    finishRefresh = done;
  });
  const readRefresh = vi.fn(() => refresh);
  const primary = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "resume") {
      grant = returned;
      return verifiedReturn;
    }
    if (grant === returned) return verification;
    if (!grant) return readRefresh();
    return { grant };
  });
  const popout = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "revoke") grant = null;
    return { grant };
  });
  await render(
    <>
      <section aria-label="Main">
        <NativeWindowAccess
          enabled
          location={handoffLocation}
          request={primary}
          attachToDraft={vi.fn()}
        />
      </section>
      <section aria-label="Pop-out">
        <NativeWindowAccess
          enabled
          location={handoffLocation}
          request={popout}
          attachToDraft={vi.fn()}
        />
      </section>
    </>,
  );
  const main = page.getByRole("region", { name: "Main" });
  const pop = page.getByRole("region", { name: "Pop-out" });
  await main.getByRole("button", { name: "Return to agent" }).click();
  await expect.element(pop.getByText("Agent has control")).toBeVisible();
  await pop.getByRole("button", { name: "Stop agent" }).click();
  await expect.element(main.getByText("Window access unknown")).toBeVisible();
  await vi.waitFor(() => expect(readRefresh).toHaveBeenCalled());
  finishVerification({ grant: returned });
  await vi.waitFor(() =>
    expect(add).toHaveBeenCalledWith({
      type: "warning",
      title: "The approved handoff has changed",
    }),
  );
  finishRefresh({ grant: null });
  await expect.element(main.getByRole("button", { name: "Attach desktop window" })).toBeVisible();
  expect(dispatchCommand).not.toHaveBeenCalled();
});

it("retries the same receipt and blocks it once a newer generation has returned", async () => {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("native-retry");
  dispatchCommand.mockRejectedValueOnce(new Error("Connection dropped"));
  dispatchCommand.mockRejectedValueOnce(new Error("Connection dropped again"));
  let live: NativeComputerState = { grant: taken };
  const request = vi.fn(async (input: NativeComputerCommand): Promise<NativeComputerState> => {
    if (input.op === "resume") {
      live = { grant: returned };
      return verifiedReturn;
    }
    return live;
  });
  await render(
    <NativeWindowAccess
      enabled
      location={handoffLocation}
      request={request}
      attachToDraft={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Return to agent" }).click();
  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  const retry = add.mock.calls[0]?.[0].actionProps?.onClick as (() => void) | undefined;
  expect(retry).toBeTypeOf("function");
  retry?.();
  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(2));
  expect(dispatchCommand).toHaveBeenCalledTimes(2);
  expect(dispatchCommand.mock.calls[0]).toEqual(dispatchCommand.mock.calls[1]);

  live = { grant: { ...returned, takeoverId: "newer-takeover" } };
  retry?.();
  await vi.waitFor(() =>
    expect(add).toHaveBeenLastCalledWith({
      type: "warning",
      title: "The approved handoff has changed",
    }),
  );
  expect(dispatchCommand).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.filter(([input]) => input.op === "resume")).toHaveLength(1);
});
