import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EnvironmentId } from "@tabs/contracts";
import { injectHtmlRenderBootstrap } from "@tabs/shared/htmlRender";
import { compileResolvedKeybindingRule } from "@tabs/shared/keybindings";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { resolveShortcutCommand } from "../../keybindings";
import { HtmlRenderPreview } from "./HtmlRenderPreview";

const mocks = vi.hoisted(() => ({ createUrl: vi.fn(), openLink: vi.fn() }));

vi.mock("../../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../../connection/environmentApiRegistry")>()),
  environmentApi: async () => ({ assets: { createUrl: mocks.createUrl } }),
}));
vi.mock("../../browserLinkTarget", async (original) => ({
  ...(await original<typeof import("../../browserLinkTarget")>()),
  openLinkFromEvent: mocks.openLink,
}));
vi.mock("../../hooks/useTheme", async (original) => ({
  ...(await original<typeof import("../../hooks/useTheme")>()),
  useTheme: () => ({ resolvedTheme: "dark" }),
}));

const configuredKeybindings = [
  compileResolvedKeybindingRule({ key: "ctrl+shift+y", command: "commandPalette.toggle" })!,
  compileResolvedKeybindingRule({ key: "ctrl+shift+f", command: "chat.find" })!,
  compileResolvedKeybindingRule({ key: "ctrl+shift+f", command: "composer.sendAlternate" })!,
];

vi.mock("../../state/settings", async (original) => ({
  ...(await original<typeof import("../../state/settings")>()),
  useKeybindings: () => configuredKeybindings,
}));

const fixture = injectHtmlRenderBootstrap(`<!doctype html><body>
  <button id="surface">Artifact</button>
  <input id="input">
  <div contenteditable="true" id="editor"></div>
  <a id="link" href="https://example.com/">External link</a>
  <script>
    window.addEventListener("message", (event) => {
      const { action, value } = event.data;
      if (action === "focus") {
        document.getElementById(value).focus();
        parent.postMessage({ fixture: "focus", value }, "*");
      }
      if (action === "send") {
        parent.postMessage(value, "*");
        parent.postMessage({ fixture: "sent" }, "*");
      }
      if (event.data.method === "tabs/html-render/enable-viewer-keys") {
        parent.postMessage({ fixture: "enabled" }, "*");
      }
      if (event.data.method === "tabs/html-render/shortcuts") {
        parent.postMessage({ fixture: "shortcuts" }, "*");
      }
      if (event.data.method === "ui/notifications/host-context-changed") {
        parent.postMessage({
          fixture: "theme", value: getComputedStyle(document.documentElement).colorScheme,
        }, "*");
      }
    });
    document.addEventListener("input", (event) => {
      parent.postMessage({
        fixture: "input", value: event.target.value ?? event.target.textContent,
      }, "*");
    });
    window.addEventListener("keydown", (event) => {
      if (event.ctrlKey && (event.key === "-" ||
          (event.shiftKey && event.key.toLowerCase() === "y" &&
            document.activeElement.id === "link"))) event.preventDefault();
    });
  </script>
</body>`);

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.clearAllMocks();
});

async function openPreview() {
  const fixture = await renderPreview(true);
  const dialog = page.getByRole("dialog", { name: "Diagram" });
  return { ...fixture, dialog };
}

async function renderPreview(expand: boolean) {
  const url = URL.createObjectURL(new Blob([fixture], { type: "text/html" }));
  cleanups.push(() => URL.revokeObjectURL(url));
  mocks.createUrl.mockResolvedValue({ relativeUrl: url, expiresAt: Date.now() + 600_000 });
  const client = new QueryClient();
  cleanups.push(() => client.clear());
  const messages: MessageEvent[] = [];
  const receive = (event: MessageEvent) => messages.push(event);
  window.addEventListener("message", receive);
  cleanups.push(() => window.removeEventListener("message", receive));
  const view = await render(
    <QueryClientProvider client={client}>
      <HtmlRenderPreview
        environmentId={EnvironmentId.makeUnsafe("fixture")}
        reference={{ title: "Diagram", height: 200, attachmentId: "html" }}
      />
    </QueryClientProvider>,
  );
  cleanups.push(() => view.unmount());
  const trigger = page.getByRole("button", { name: "Expand Diagram" });
  if (expand) await trigger.click();
  const iframe = expand
    ? page.getByRole("dialog", { name: "Diagram" }).getByTitle("Diagram")
    : page.getByTitle("Diagram");
  await expect.element(iframe).toHaveAttribute("sandbox", "allow-scripts");
  const frame = iframe.element() as HTMLIFrameElement;
  const source = frame.contentWindow;
  async function waitFor(fixture: string, value?: string, start = 0) {
    await expect
      .poll(() =>
        messages
          .slice(start)
          .some(
            (event) =>
              event.source === source &&
              event.origin === "null" &&
              event.data.fixture === fixture &&
              event.data.value === value,
          ),
      )
      .toBe(true);
  }
  async function focus(id: string) {
    const start = messages.length;
    source?.postMessage({ action: "focus", value: id }, "*");
    await waitFor("focus", id, start);
    expect(document.activeElement).toBe(frame);
  }
  async function send(value: unknown) {
    const start = messages.length;
    source?.postMessage({ action: "send", value }, "*");
    await waitFor("sent", undefined, start);
  }
  await waitFor(expand ? "enabled" : "shortcuts");
  return { focus, send, trigger, waitFor };
}

function zoomLevel(percent: number) {
  return page.getByRole("button", { name: `Reset zoom, currently ${percent}%` });
}

it("zooms and closes from the focused artifact, then returns focus to Expand", async () => {
  const { dialog, focus, trigger, waitFor } = await openPreview();
  const hostKeyDown = vi.fn();
  window.addEventListener("keydown", hostKeyDown);
  cleanups.push(() => window.removeEventListener("keydown", hostKeyDown));
  await waitFor("theme", "dark");

  await focus("surface");
  await userEvent.keyboard("{Control>}={/Control}");
  await expect.element(zoomLevel(125)).toBeVisible();
  await userEvent.keyboard("{Meta>}-{/Meta}");
  await expect.element(zoomLevel(100)).toBeVisible();
  await userEvent.keyboard("{Control>}{Shift>}+{/Shift}{/Control}");
  await expect.element(zoomLevel(125)).toBeVisible();
  await userEvent.keyboard("{Control>}0{/Control}");
  await expect.element(zoomLevel(100)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
  expect(hostKeyDown).not.toHaveBeenCalled();

  await userEvent.keyboard("{Control>}={/Control}");
  expect(hostKeyDown.mock.calls.some(([event]) => event.key === "=" && event.ctrlKey)).toBe(true);
});

it("keeps editable controls and page-owned shortcuts working", async () => {
  const { dialog, focus, waitFor } = await openPreview();
  await focus("input");
  await userEvent.keyboard("a{Control>}={/Control}{Escape}");
  await waitFor("input", "a");
  await expect.element(zoomLevel(100)).toBeVisible();
  await expect.element(dialog).toBeVisible();

  await focus("editor");
  await userEvent.keyboard("b{Escape}");
  await waitFor("input", "b");
  await focus("surface");
  await userEvent.keyboard("{Control>}-{/Control}");
  // A later allowed action also drains the frame's earlier message tasks.
  await userEvent.keyboard("{Control>}={/Control}");
  await expect.element(zoomLevel(125)).toBeVisible();
});

it("rejects messages from an unfocused frame and accepts only viewer actions", async () => {
  const { dialog, focus, send } = await openPreview();
  const action = (value: string) => ({
    jsonrpc: "2.0",
    method: "tabs/html-render/viewer-action",
    params: { action: value },
  });
  await zoomLevel(100).click();
  await send(action("close"));
  await send(action("zoom-in"));
  await expect.element(zoomLevel(100)).toBeVisible();

  await focus("surface");
  const hostKeyDown = vi.fn();
  window.addEventListener("keydown", hostKeyDown);
  cleanups.push(() => window.removeEventListener("keydown", hostKeyDown));
  window.postMessage(action("close"), "*");
  await send(action("send-prompt"));
  await send(action("navigate"));
  await send({
    jsonrpc: "2.0",
    method: "t3/notifications/keydown",
    params: { key: "Enter", ctrlKey: true, metaKey: true },
  });
  await expect.element(dialog).toBeVisible();
  await expect.element(zoomLevel(100)).toBeVisible();
  expect(hostKeyDown).not.toHaveBeenCalled();
  expect(mocks.openLink).not.toHaveBeenCalled();

  await focus("link");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => mocks.openLink.mock.calls[0]?.[0]).toBe("https://example.com/");
});

it("forwards configured navigation shortcuts and blocks overlapping composer chords", async () => {
  const { focus, send, waitFor } = await openPreview();
  await waitFor("shortcuts");
  const commands: (string | null)[] = [];
  const onKey = (event: KeyboardEvent) => {
    commands.push(resolveShortcutCommand(event, configuredKeybindings));
  };
  window.addEventListener("keydown", onKey);
  cleanups.push(() => window.removeEventListener("keydown", onKey));

  await focus("input");
  await userEvent.keyboard("{Control>}{Shift>}y{/Shift}{/Control}");
  await focus("link");
  await userEvent.keyboard("{Control>}{Shift>}y{/Shift}{/Control}");
  await focus("surface");
  await userEvent.keyboard("{Control>}{Shift>}f{/Shift}{/Control}");
  await send({
    jsonrpc: "2.0",
    method: "tabs/html-render/shortcut-keydown",
    params: { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true },
  });
  await send({
    jsonrpc: "2.0",
    method: "tabs/html-render/shortcut-keydown",
    params: { key: "Enter", code: "KeyY", ctrlKey: true, shiftKey: true },
  });
  expect(commands).toEqual([]);

  await userEvent.keyboard("{Control>}{Shift>}y{/Shift}{/Control}");
  await expect.poll(() => commands).toEqual(["commandPalette.toggle"]);
});

it("routes an inline artifact chord after the reader interacts with the frame", async () => {
  const { focus } = await renderPreview(false);
  const onKey = vi.fn();
  window.addEventListener("keydown", onKey);
  cleanups.push(() => window.removeEventListener("keydown", onKey));

  await focus("surface");
  await userEvent.keyboard("{Space}");
  await userEvent.keyboard("{Control>}{Shift>}y{/Shift}{/Control}");
  await expect.poll(() => onKey.mock.calls[0]?.[0].key).toBe("y");
});
