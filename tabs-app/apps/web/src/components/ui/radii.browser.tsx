import "../../index.css";
import "../../interface-study.css";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import floatingPanelsStyles from "../../../../../../tabs-code-oss/src/vs/workbench/browser/media/floatingPanels.css?raw";
import workbenchStyles from "../../../../../../tabs-code-oss/src/vs/workbench/contrib/tabs/browser/media/tabs.css?raw";
import embeddedWorkbenchStyles from "../../../../../../tabs-code-oss/src/vs/workbench/contrib/tabs/browser/media/embeddedWorkbench.css?raw";
import { previewTheme, restoreThemeSnapshot, snapshotThemeState } from "../../hooks/useTheme";
import { Button } from "./button";
import { Input } from "./input";

it("keeps controls, highlights and content surfaces consistent across theme skins", async () => {
  const originalStudy = document.documentElement.getAttribute("data-interface-study");
  const view = await render(
    <div>
      <Button data-testid="control">Action</Button>
      <button data-testid="control">Bare button</button>
      <input aria-label="Search" data-testid="control" />
      <div role="option" aria-selected="true" data-testid="control">
        Selected result
      </div>
      <mark data-testid="small">Search match</mark>
      <div data-slot="card" data-testid="surface">
        Card
      </div>
      <div data-slot="popover-popup" data-testid="surface">
        Popover
      </div>
      <div data-slot="alert-dialog-popup" data-testid="shell">
        Dialog
      </div>
      <textarea aria-label="Message" data-testid="multiline" />
      <button className="rounded-full size-8" data-testid="circle" aria-label="Round" />
      <div className="rounded-small" data-testid="surface">
        Small alias
      </div>
      <div className="rounded-control" data-testid="surface">
        Control alias
      </div>
      <div className="rounded-surface" data-testid="surface">
        Surface alias
      </div>
      <div className="rounded-shell" data-testid="surface">
        Shell alias
      </div>
    </div>,
  );
  try {
    for (const skin of [null, "light", "dark"]) {
      if (skin) document.documentElement.setAttribute("data-interface-study", skin);
      else document.documentElement.removeAttribute("data-interface-study");
      for (const control of document.querySelectorAll('[data-testid="control"]')) {
        expect(getComputedStyle(control).borderRadius).toBe("36px");
      }
      expect(getComputedStyle(view.container.querySelector("mark")!).borderRadius).toBe("36px");
      for (const surface of document.querySelectorAll('[data-testid="surface"]')) {
        expect(getComputedStyle(surface).borderRadius).toBe("36px");
      }
      for (const shell of document.querySelectorAll('[data-testid="shell"]')) {
        expect(getComputedStyle(shell).borderRadius).toBe("36px");
      }
      // Multi-line fields use the joined radius.
      for (const field of document.querySelectorAll('[data-testid="multiline"]')) {
        expect(getComputedStyle(field).borderRadius).toBe("16px");
      }
      // The released control radius clamps to a circle on a square button.
      const circle = getComputedStyle(view.container.querySelector('[data-testid="circle"]')!);
      expect(circle.borderRadius).toBe("36px");
    }
    const button = view.container.querySelector("button")!;
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(getComputedStyle(button).boxShadow).not.toBe("none");
  } finally {
    if (originalStudy === null) document.documentElement.removeAttribute("data-interface-study");
    else document.documentElement.setAttribute("data-interface-study", originalStudy);
    await view.unmount();
  }
});

it("uses proportionate Code OSS rows, text highlights and continuous notification frames", async () => {
  // Tabs styles Code only when Code runs inside it (the embedded workbench).
  const originalEmbedded = document.documentElement.classList.contains("tabs-embedded-workbench");
  document.documentElement.classList.add("tabs-embedded-workbench");
  const style = document.createElement("style");
  style.textContent = workbenchStyles;
  document.head.append(style);
  const view = await render(
    <div className="monaco-workbench">
      <div className="monaco-list">
        <div className="monaco-list-row selected" data-testid="tree-row">
          SECURITY.md
        </div>
      </div>
      <div className="monaco-editor">
        <div className="view-overlays">
          <div className="current-line" data-testid="line" />
        </div>
        <div className="findMatch" data-testid="match" />
        <div className="selected-text top-left-radius bottom-left-radius" data-testid="selection" />
      </div>
      <div className="notifications-center">
        <div className="notifications-list-container monaco-list">
          <div className="monaco-list-row focused" data-testid="notification-focus">
            Focused notification
          </div>
          <div className="monaco-list-row" data-testid="notification">
            A multiline notification
          </div>
        </div>
      </div>
      <div className="notifications-toasts">
        <div className="notification-toast">
          <div className="monaco-list">
            <div className="monaco-list-row" data-testid="toast">
              Standalone toast
            </div>
          </div>
        </div>
      </div>
      <div className="monaco-button-dropdown">
        <div className="monaco-button monaco-text-button" data-testid="split-start">
          Run
        </div>
        <div className="monaco-button monaco-dropdown-button" data-testid="split-end">
          More
        </div>
      </div>
    </div>,
  );
  const element = (id: string) => view.container.querySelector(`[data-testid="${id}"]`)!;
  try {
    // Workspace rows share the shell's pill; overlays (notifications, toasts)
    // use the medium tier, and rows inside them the small tier, so short rows
    // never turn into capsules. The last notification closes the frame.
    expect(getComputedStyle(element("tree-row")).borderRadius).toBe("36px");
    for (const id of ["line", "match"]) {
      expect(getComputedStyle(element(id)).borderRadius).toBe("5px");
    }
    expect(getComputedStyle(element("notification")).borderRadius).toBe("0px 0px 12px 12px");
    expect(
      getComputedStyle(view.container.querySelector(".notifications-center")!).borderRadius,
    ).toBe("12px");
    expect(getComputedStyle(element("notification-focus")).borderRadius).toBe("8px");
    expect(getComputedStyle(element("toast")).borderRadius).toBe("12px");
    const selection = getComputedStyle(element("selection"));
    expect(selection.borderTopLeftRadius).toBe("5px");
    expect(selection.borderTopRightRadius).toBe("0px");
    expect(getComputedStyle(element("split-start")).borderTopRightRadius).toBe("0px");
    expect(getComputedStyle(element("split-end")).borderTopLeftRadius).toBe("0px");
  } finally {
    style.remove();
    document.documentElement.classList.toggle("tabs-embedded-workbench", originalEmbedded);
    await view.unmount();
  }
});

it("keeps the released editor content and webview corners inside the embedded workbench", async () => {
  const root = document.documentElement;
  const originalEmbedded = root.classList.contains("tabs-embedded-workbench");
  const style = document.createElement("style");
  style.textContent = [floatingPanelsStyles, workbenchStyles].join("\n");
  document.head.append(style);
  const view = await render(
    <div className="monaco-workbench floating-panels modern-ui-tabs modern-ui-connected-editor-tabs">
      <div className="part editor">
        <div className="content" />
      </div>
      <div className="webview-overlay-content" />
    </div>,
  );
  const workbench = view.container.querySelector<HTMLElement>(".monaco-workbench")!;
  workbench.style.setProperty("--vscode-editorArea-cornerRadius", "8px");
  // Code clips content inside the snapped frame stroke. Webviews cover the full frame.
  workbench.style.setProperty("--vscode-strokeThickness", "1px");
  const frame = workbench.querySelector(".part.editor")!;
  const content = workbench.querySelector(".editor > .content")!;
  const webview = workbench.querySelector(".webview-overlay-content")!;

  try {
    root.classList.remove("tabs-embedded-workbench");
    expect(getComputedStyle(content).borderBottomLeftRadius).toBe("7px");
    expect(getComputedStyle(webview).borderRadius).toBe("8px");

    root.classList.add("tabs-embedded-workbench");
    expect(getComputedStyle(content).borderTopLeftRadius).toBe("9px");
    expect(getComputedStyle(frame).borderBottomLeftRadius).toBe("36px");
    expect(getComputedStyle(content).borderBottomLeftRadius).toBe("35px");
    expect(getComputedStyle(webview).borderRadius).toBe("36px");

    workbench.style.setProperty("--window-device-pixel-ratio", "1.25");
    expect(getComputedStyle(content).borderBottomLeftRadius).toBe("35.2px");
    expect(getComputedStyle(webview).borderRadius).toBe("36px");

    workbench.classList.add("modern-ui-compact");
    expect(getComputedStyle(content).borderBottomLeftRadius).toBe("0px");
    expect(getComputedStyle(webview).borderRadius).toBe("0px");
  } finally {
    style.remove();
    root.classList.toggle("tabs-embedded-workbench", originalEmbedded);
    await view.unmount();
  }
});

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  "keeps Code pickers and inputs on their tiers (embedded: %s, reversed styles: %s)",
  async (embedded, reversedStyles) => {
    const originalEmbedded = document.documentElement.classList.contains("tabs-embedded-workbench");
    document.documentElement.classList.toggle("tabs-embedded-workbench", embedded);
    const style = document.createElement("style");
    // Embedded layout must not introduce a second owner for corner geometry.
    expect(embeddedWorkbenchStyles).not.toMatch(/[\w-]*radius[\w-]*\s*:/i);
    style.textContent = (
      reversedStyles
        ? [embeddedWorkbenchStyles, workbenchStyles]
        : [workbenchStyles, embeddedWorkbenchStyles]
    ).join("\n");
    document.head.append(style);
    const view = await render(
      <div
        className="monaco-workbench"
        style={{ padding: 24, background: "var(--background)", color: "var(--foreground)" }}
      >
        <div
          className="quick-input-widget"
          style={{
            position: "relative",
            width: "min(580px, 100%)",
            border: "1px solid var(--border)",
            background: "var(--card)",
            padding: 12,
          }}
        >
          <div className="quick-input-header">
            <div
              className="monaco-inputbox"
              style={{ border: "1px solid var(--border)", height: 32 }}
            >
              <div className="ibwrapper">
                <input
                  className="input"
                  aria-label="Search files"
                  defaultValue="README"
                  style={{ width: "100%", height: "100%", backgroundColor: "inherit" }}
                />
              </div>
            </div>
          </div>
          <div className="monaco-list" style={{ marginTop: 8 }}>
            <div
              className="monaco-list-row focused"
              style={{ padding: "6px 14px", background: "var(--accent)" }}
            >
              README.md
            </div>
          </div>
        </div>
        <div className="search-view">
          <div className="monaco-inputbox" data-testid="search-field">
            <div className="ibwrapper">
              <textarea className="input" aria-label="Search workspace" />
            </div>
          </div>
        </div>
        <div className="settings-editor">
          <div className="monaco-inputbox" data-testid="settings-field" />
        </div>
        <div className="monaco-button" data-testid="code-button" />
      </div>,
    );
    try {
      // Inside Tabs: Quick Open is a medium-tier overlay whose input and rows
      // use the small tier; Search and Settings fields are small-tier by design;
      // buttons keep the shell's pill. Outside Tabs, Tabs adds no geometry.
      const expected: ReadonlyArray<[string, string]> = [
        [".quick-input-widget", "12px"],
        [".quick-input-widget .monaco-inputbox", "8px"],
        [".monaco-list-row", "8px"],
        ['[data-testid="search-field"]', "8px"],
        ['[data-testid="settings-field"]', "8px"],
        ['[data-testid="code-button"]', "36px"],
      ];
      for (const [selector, radius] of expected) {
        expect(
          getComputedStyle(view.container.querySelector(selector)!).borderTopLeftRadius,
          selector,
        ).toBe(embedded ? radius : "0px");
      }
      const input = view.container.querySelector<HTMLInputElement>("input")!;
      if (embedded) {
        const textarea = view.container.querySelector("textarea")!;
        expect(getComputedStyle(input).borderRadius).toBe("0px");
        expect(getComputedStyle(textarea).borderRadius).toBe("0px");
        expect(getComputedStyle(input).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      }
      input.focus();
      input.setSelectionRange(0, 6);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(6);
      // Tabs' roomier picker padding applies only inside Tabs, like its corners.
      const padding = embedded ? "12px" : "0px";
      expect(getComputedStyle(input).paddingLeft).toBe(padding);
      expect(
        getComputedStyle(view.container.querySelector(".quick-input-header")!).paddingLeft,
      ).toBe(padding);
      await page.screenshot({
        element: view.container,
        path: "__screenshots__/radii/code-picker.png",
      });
    } finally {
      style.remove();
      document.documentElement.classList.toggle("tabs-embedded-workbench", originalEmbedded);
      await view.unmount();
    }
  },
);

it("preserves authentic project tabs with rounded top corners and flush bottom connection for fillets", async () => {
  const study = document.documentElement.getAttribute("data-interface-study");
  const view = await render(
    <div data-slot="workspace-tabbar" className="border-b bg-background p-3 pb-0">
      <div className="flex items-end gap-3">
        <div
          data-slot="workspace-project-tab"
          data-active="true"
          className="relative -mb-px rounded-t-surface border border-b-0 bg-card px-8 py-3"
        >
          tabs
          <svg className="tab-bottom-fillet absolute bottom-0 -right-3 h-3 w-3" viewBox="0 0 12 10">
            <path d="M 0 0 L 2 0 A 10 10 0 0 0 12 10 L 0 10 Z" fill="currentColor" />
          </svg>
        </div>
        <div
          data-slot="workspace-project-tab"
          className="rounded-t-surface border border-transparent px-8 py-3"
        >
          Passes
        </div>
        <div
          data-slot="workspace-project-tab"
          className="rounded-t-surface border border-transparent px-8 py-3"
        >
          New Tab
        </div>
      </div>
    </div>,
  );
  try {
    for (const skin of [null, "light", "dark"]) {
      if (skin) document.documentElement.setAttribute("data-interface-study", skin);
      else document.documentElement.removeAttribute("data-interface-study");
      // Folder-tab geometry: a rounded top and a flat bottom the fillets join,
      // with every tab in the strip sharing one top radius.
      const tops = new Set<string>();
      for (const tab of view.container.querySelectorAll('[data-slot="workspace-project-tab"]')) {
        const shape = getComputedStyle(tab);
        expect(Number.parseFloat(shape.borderTopLeftRadius)).toBeGreaterThan(0);
        expect(shape.borderTopRightRadius).toBe(shape.borderTopLeftRadius);
        expect(shape.borderBottomLeftRadius).toBe("0px");
        expect(shape.borderBottomRightRadius).toBe("0px");
        tops.add(shape.borderTopLeftRadius);
      }
      expect(tops.size).toBe(1);
      expect(getComputedStyle(view.container.querySelector("svg")!).display).not.toBe("none");
    }
    document.documentElement.removeAttribute("data-interface-study");
    const active = view.container.querySelector('[data-active="true"]')!;
    expect(getComputedStyle(active).borderBottomWidth).toBe("0px");
    expect(getComputedStyle(active).marginBottom).toBe("-1px");
    await page.screenshot({
      element: view.container,
      path: "__screenshots__/project-tab-shape.png",
    });
  } finally {
    if (study === null) document.documentElement.removeAttribute("data-interface-study");
    else document.documentElement.setAttribute("data-interface-study", study);
    await view.unmount();
  }
});

it.each(["true-black", "solarized-light"] as const)(
  "joins the New Tab strip to the Welcome canvas in %s",
  async (theme) => {
    const snapshot = snapshotThemeState();
    previewTheme(theme);
    const view = await render(
      <>
        <div
          data-slot="workspace-tabbar"
          data-surface="welcome"
          className="w-96 border-b px-3 pt-2"
        >
          <div className="flex items-end gap-2.5 overflow-x-auto">
            <div className="border border-transparent px-4 py-2">Passes</div>
            <div
              data-slot="workspace-project-tab"
              data-active="true"
              className="relative -mb-px rounded-t-surface border bg-card px-4 py-2"
            >
              New Tab
              {["-left-2.5 -scale-x-100", "-right-2.5"].map((side) => (
                <svg
                  key={side}
                  className={`tab-bottom-fillet absolute -bottom-px ${side}`}
                  width="12"
                  height="10"
                  viewBox="0 0 12 10"
                >
                  <path className="tab-bottom-fillet-fill" d="M0 0 H2 A10 10 0 0 0 12 10 H0 Z" />
                  <path
                    className="tab-bottom-fillet-stroke"
                    fill="none"
                    d="M2 0 A10 10 0 0 0 12 10"
                  />
                </svg>
              ))}
            </div>
          </div>
        </div>
        <div data-slot="workspace-welcome" className="bg-background">
          Welcome
        </div>
      </>,
    );
    try {
      const bar = view.container.querySelector('[data-slot="workspace-tabbar"]')!;
      const tab = bar.querySelector('[data-active="true"]')!;
      const welcome = view.container.querySelector('[data-slot="workspace-welcome"]')!;
      const canvas = getComputedStyle(welcome).backgroundColor;
      expect(getComputedStyle(bar).backgroundColor).toBe(canvas);
      expect(getComputedStyle(tab).backgroundColor).toBe(canvas);
      expect(getComputedStyle(bar.querySelector(".tab-bottom-fillet-fill")!).fill).toBe(canvas);
      expect(getComputedStyle(bar.querySelector(".tab-bottom-fillet-stroke")!).stroke).toBe(
        getComputedStyle(tab).borderTopColor,
      );
      expect(getComputedStyle(bar).borderBottomWidth).toBe("0px");
      expect(getComputedStyle(tab).borderBottomWidth).toBe("0px");

      const { base64 } = await page.screenshot({
        element: bar,
        base64: true,
        path: `__screenshots__/welcome-tab-strip-${theme}.png`,
      });
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const screenshot = document.createElement("canvas");
      screenshot.width = image.width;
      screenshot.height = image.height;
      const context = screenshot.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data);
      const bounds = bar.getBoundingClientRect();
      const selected = tab.getBoundingClientRect();
      const tabCenter = Math.round(
        ((selected.left + selected.width / 2 - bounds.left) / bounds.width) * image.width,
      );
      const background = pixel(4, 4);
      const bottom = image.height - 1;
      const difference = (a: number[], b: number[]) =>
        Math.max(...a.map((channel, index) => Math.abs(channel - b[index]!)));
      // Chromium can round the screenshot clip out by one pixel when the strip is fractional.
      const dividerY = difference(pixel(4, bottom), background) > 4 ? bottom : bottom - 1;
      const divider = pixel(4, dividerY);
      expect(difference(divider, background)).toBeGreaterThan(4);
      expect(difference(pixel(image.width - 5, dividerY), divider)).toBeLessThanOrEqual(2);
      expect(difference(pixel(tabCenter, dividerY), background)).toBeLessThanOrEqual(2);
    } finally {
      await view.unmount();
      restoreThemeSnapshot(snapshot);
    }
  },
);

it("centers a square editor inside the rounded input control across sizes and flex containers", async () => {
  const view = await render(
    <div className="flex flex-col gap-4 p-4">
      <Input data-testid="default-input" defaultValue="npm install" />
      <Input size="sm" data-testid="sm-input" defaultValue="npm test" />
      <Input size="lg" data-testid="lg-input" defaultValue="npm build" />
      <div className="flex items-center gap-2">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-full">1</div>
        <Input data-testid="row-input" defaultValue="npm run dev" />
      </div>
    </div>,
  );
  try {
    for (const testId of ["default-input", "sm-input", "lg-input", "row-input"]) {
      const input = view.container.querySelector(`[data-testid="${testId}"]`) as HTMLInputElement;
      expect(input).not.toBeNull();
      const control = input.closest('[data-slot="input-control"]') as HTMLElement;
      expect(control).not.toBeNull();

      const controlStyle = getComputedStyle(control);
      const inputStyle = getComputedStyle(input);

      // Control wrapper uses items-center for vertical alignment
      expect(controlStyle.alignItems).toBe("center");

      // Inner input is centered vertically within the control
      const controlRect = control.getBoundingClientRect();
      const inputRect = input.getBoundingClientRect();
      const controlCenter = controlRect.top + controlRect.height / 2;
      const inputCenter = inputRect.top + inputRect.height / 2;
      expect(Math.abs(inputCenter - controlCenter)).toBeLessThan(0.1);

      expect(inputStyle.paddingTop).toBe("0px");
      expect(inputStyle.paddingBottom).toBe("0px");

      expect(controlStyle.borderTopLeftRadius).toBe("36px");
      expect(controlStyle.borderBottomRightRadius).toBe("36px");
      expect(inputStyle.borderTopLeftRadius).toBe("0px");
      expect(inputStyle.borderBottomRightRadius).toBe("0px");
    }
  } finally {
    await view.unmount();
  }
});
