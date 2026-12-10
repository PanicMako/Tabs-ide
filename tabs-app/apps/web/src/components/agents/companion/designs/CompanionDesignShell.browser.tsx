import "../../../../index.css";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { RightPanelTab } from "~/stores/rightPanelStore";
import type { SurfaceInstance } from "../SurfaceTabs";
import { CompanionDesignShell } from "./CompanionDesignShell";

function Harness({
  onClosePanel,
  width = 520,
  initialInstances = [],
}: {
  onClosePanel: () => void;
  width?: number;
  initialInstances?: SurfaceInstance[];
}) {
  const [instances, setInstances] = useState(initialInstances);
  const [activeId, setActiveId] = useState(initialInstances.at(-1)?.id ?? null);
  const [choosing, setChoosing] = useState(initialInstances.length === 0);
  const open = (kind: RightPanelTab) => {
    const existing = kind === "browser" ? null : instances.find((item) => item.kind === kind);
    const id = existing?.id ?? `${kind}-${instances.length + 1}`;
    if (!existing) setInstances((items) => [...items, { id, kind }]);
    setActiveId(id);
    setChoosing(false);
  };
  return (
    <div
      data-companion-design="grouped"
      className="companion-frame flex flex-col"
      style={{ width, height: 640 }}
    >
      <CompanionDesignShell
        instances={instances}
        activeId={activeId}
        choosing={choosing}
        counts={{ stash: 2 }}
        dragRegion={false}
        maximized={false}
        projectName="tabs"
        onToggleMaximized={() => {}}
        onClosePanel={onClosePanel}
        onOpen={open}
        onFocusKind={open}
        onSelectInstance={(id) => {
          setActiveId(id);
          setChoosing(false);
        }}
        onCloseInstance={(id) => {
          const rest = instances.filter((item) => item.id !== id);
          setInstances(rest);
          setActiveId(rest[0]?.id ?? null);
          if (!rest.length) setChoosing(true);
        }}
        onChooserChange={setChoosing}
        body={<p>Body of {instances.find((item) => item.id === activeId)?.kind}</p>}
      />
    </div>
  );
}

it("opens a surface from its home, shows it, and closes the panel", async () => {
  const onClosePanel = vi.fn();
  const view = await render(<Harness onClosePanel={onClosePanel} />);
  try {
    const launcher = page.getByRole("button", { name: "All surfaces" });
    const strip = page.getByRole("tablist", { name: "Open surfaces" });
    await expect.element(launcher).toHaveAttribute("aria-pressed", "true");
    await expect.element(strip).not.toBeInTheDocument();
    await userEvent.keyboard("d");
    await expect.element(page.getByText("Body of diff")).toBeVisible();
    await expect.element(strip.getByRole("tab", { name: "Diff" })).toBeVisible();
    await expect.element(strip.getByRole("tab", { name: "Files" })).not.toBeInTheDocument();
    await launcher.click();
    await page.getByRole("button", { name: "Files Navigate the project" }).click();
    await expect.element(page.getByText("Body of files")).toBeVisible();
    await expect
      .element(strip.getByRole("tab", { name: "Files" }))
      .toHaveAttribute("aria-selected", "true");
    await strip.getByRole("tab", { name: "Diff" }).click();
    await expect.element(page.getByText("Body of diff")).toBeVisible();
    await page.getByRole("button", { name: "Close side panel" }).click();
    expect(onClosePanel).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});

it("keeps a restored tab and panel actions reachable at the sidebar's minimum width", async () => {
  const onClosePanel = vi.fn();
  const initialInstances: SurfaceInstance[] = [
    { id: "device", kind: "device" },
    { id: "diff", kind: "diff" },
    { id: "files", kind: "files" },
    { id: "pr", kind: "pr" },
    { id: "queue", kind: "queue" },
    { id: "sidechat", kind: "sidechat" },
    { id: "stash", kind: "stash" },
    { id: "terminal", kind: "terminal" },
    { id: "browser-1", kind: "browser", title: "First browser page with a long page title" },
    { id: "browser-2", kind: "browser", title: "Second browser page with a long page title" },
    { id: "browser-3", kind: "browser", title: "Restored browser page with a long page title" },
  ];
  const view = await render(
    <Harness onClosePanel={onClosePanel} initialInstances={initialInstances} width={416} />,
  );
  try {
    const closeTab = page.getByRole("button", {
      name: "Close Restored browser page with a long page title",
    });
    const closePanel = page.getByRole("button", { name: "Close side panel" });
    const newTab = page.getByRole("button", { name: "New browser tab" });
    const launcher = page.getByRole("button", { name: "All surfaces" });
    const strip = page.getByRole("tablist", { name: "Open surfaces" }).element();
    expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
    for (const control of [closeTab, closePanel, newTab, launcher]) {
      const button = control.element();
      const { x, y, width, height } = button.getBoundingClientRect();
      expect(button.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true);
    }
    await closePanel.click();
    expect(onClosePanel).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});

it("keeps several browser pages as tabs under the switcher", async () => {
  const view = await render(<Harness onClosePanel={() => {}} />);
  try {
    await userEvent.keyboard("b");
    await page.getByRole("button", { name: "New browser tab" }).click();
    await expect
      .element(page.getByRole("tab", { name: "Browser 2" }))
      .toHaveAttribute("aria-selected", "true");
    const pages = page.getByRole("tablist", { name: "Browser tabs" });
    await pages.getByRole("tab", { name: "Browser", exact: true }).click();
    await expect
      .element(pages.getByRole("tab", { name: "Browser", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Close Browser 2" }).click();
    await expect.element(page.getByRole("tab", { name: "Browser 2" })).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});
