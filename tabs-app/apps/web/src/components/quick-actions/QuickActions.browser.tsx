import { expect, it, vi } from "vitest";
import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { flushSync } from "react-dom";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../../index.css";
import { applyTestColorScheme, resetTestColorScheme } from "~/test/colorScheme";
import { isMacPlatform } from "~/lib/utils";
import { LauncherSurface, QuickActionsHost } from "./QuickActions";
import { LAUNCHER_DESIGNS, QUICK_ACTIONS, orderedActions } from "./actions";

const RELAY_PROJECTS = [
  { id: ProjectId.makeUnsafe("first"), name: "Frontend", cwd: "/work/frontend" },
  {
    id: ProjectId.makeUnsafe("second"),
    environmentId: EnvironmentId.makeUnsafe("remote"),
    name: "Infrastructure",
    cwd: "/work/infrastructure",
  },
];

it("restores focus and releases the native surface while the launcher fades out", async () => {
  await render(
    <QuickActionsHost execute={async () => {}} disabled={() => undefined}>
      <button type="button">Workspace control</button>
    </QuickActionsHost>,
  );
  const opener = page.getByRole("button", { name: "Workspace control" }).element() as HTMLElement;
  const isMac = isMacPlatform(navigator.platform);
  const toggle = () => {
    flushSync(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          ctrlKey: !isMac,
          metaKey: isMac,
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  };

  opener.focus();
  toggle();
  const overlay = document.querySelector<HTMLElement>('[data-slot="quick-actions-overlay"]')!;
  expect(overlay.contains(document.activeElement)).toBe(true);
  const surface = overlay.querySelector(".qa-radial-surface")!;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  try {
    await page.viewport(440, 640);
    await expect.poll(() => surface.getBoundingClientRect().right).toBeLessThanOrEqual(432);
  } finally {
    await page.viewport(viewport.width, viewport.height);
  }

  toggle();
  expect(document.activeElement).toBe(opener);
  expect(overlay.isConnected).toBe(true);
  expect(overlay.inert).toBe(true);
  expect(overlay.hasAttribute("data-slot")).toBe(false);

  toggle();
  expect(overlay.inert).toBe(false);
  expect(overlay.dataset.slot).toBe("quick-actions-overlay");
  expect(overlay.contains(document.activeElement)).toBe(true);
});

it("lists Relay and workspace projects after @ and opens the selected project", async () => {
  const open = vi.fn(async () => {});
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      projectPicker={{
        projects: RELAY_PROJECTS,
        relayProjects: RELAY_PROJECTS.slice(1),
        activeProject: null,
        relayDestinationProblem: () => undefined,
        open,
        sendToRelay: async () => {},
      }}
    />,
  );

  await userEvent.keyboard("@");
  await expect.element(page.getByRole("option", { name: /Relay/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Frontend/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Infrastructure/ })).toBeVisible();

  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(open).toHaveBeenCalledExactlyOnceWith(RELAY_PROJECTS[1]);
  expect(execute).not.toHaveBeenCalled();
});

it("hides projects with Relay off and keeps the draft until an enabled project is chosen", async () => {
  const sendToRelay = vi.fn(async () => {});
  const execute = vi.fn(async () => {});
  const open = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      projectPicker={{
        projects: RELAY_PROJECTS,
        relayProjects: RELAY_PROJECTS.slice(1),
        activeProject: RELAY_PROJECTS[0]!,
        relayDestinationProblem: (project) =>
          project?.id === RELAY_PROJECTS[0]?.id ? "Relay is off for this project." : undefined,
        open,
        sendToRelay,
      }}
    />,
  );

  await userEvent.keyboard("@{Enter}");
  const message = page.getByRole("textbox", { name: "Message Relay" });
  await expect.element(message).toHaveValue("@relay ");
  await expect.element(page.getByRole("button", { name: "Send to Relay" })).toBeDisabled();
  await message.fill("@relay add deployment today");
  await expect.element(page.getByRole("button", { name: "Send to Relay" })).toBeDisabled();
  await expect.element(page.getByText("Relay is off for this project.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(execute).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /Change Relay destination/ }).click();
  await expect.element(page.getByRole("option", { name: /Frontend/ })).not.toBeInTheDocument();
  await userEvent.keyboard("infra{Enter}");
  await expect.element(message).toHaveValue("@relay add deployment today");
  await expect
    .element(page.getByRole("button", { name: /currently Infrastructure/ }))
    .toBeVisible();
  await page.getByRole("button", { name: "Send to Relay" }).click();
  expect(sendToRelay).toHaveBeenCalledExactlyOnceWith(
    "@relay add deployment today",
    RELAY_PROJECTS[1],
  );
  expect(open).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});

it("routes plain Relay messages through the current workspace and supports the /project shortcut", async () => {
  const execute = vi.fn(async () => {});
  const sendToRelay = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      projectPicker={{
        projects: RELAY_PROJECTS,
        relayProjects: RELAY_PROJECTS,
        activeProject: RELAY_PROJECTS[0]!,
        relayDestinationProblem: () => undefined,
        open: async () => {},
        sendToRelay,
      }}
    />,
  );

  await userEvent.keyboard("@relay /project");
  const picker = page.getByRole("combobox", { name: "Filter Relay destination projects" });
  await expect.element(picker).toBeVisible();
  await userEvent.keyboard("missing{Enter}");
  await expect
    .element(page.getByRole("status", { name: "" }).first())
    .toHaveTextContent("No matching projects");
  expect(execute).not.toHaveBeenCalled();
  expect(sendToRelay).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}add deployment today{Enter}");
  expect(execute).toHaveBeenCalledExactlyOnceWith("relay", "@relay add deployment today");
  expect(sendToRelay).not.toHaveBeenCalled();
});

it("explains that Relay must be updated before accepting saves", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      projectPicker={{
        projects: RELAY_PROJECTS,
        relayProjects: [],
        activeProject: RELAY_PROJECTS[0]!,
        relayDestinationProblem: () => "Update Relay to 0.2.1 or later to see saves in All notes.",
        open: async () => {},
        sendToRelay: async () => {},
      }}
    />,
  );

  await userEvent.keyboard("@relay do a release today{Enter}");
  await expect
    .element(page.getByText("Update Relay to 0.2.1 or later", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Send to Relay" })).toBeDisabled();
  expect(execute).not.toHaveBeenCalled();
});

for (const design of LAUNCHER_DESIGNS) {
  it(`${design.name} runs the shared action and exposes an accessible search`, async () => {
    const execute = vi.fn(async () => {});
    await render(
      <LauncherSurface
        design={design.id}
        actions={QUICK_ACTIONS}
        execute={execute}
        disabled={() => undefined}
        preview
      />,
    );
    await page.getByRole("button", { name: /New workspace tab/ }).click();
    expect(execute).toHaveBeenCalledWith("new-tab", "");
    await page.getByRole("button", { name: /Search the web/ }).click();
    await page.getByRole("textbox").fill("some documentation query");
    await page.getByRole("button", { name: /Search the web/ }).click();
    expect(execute).toHaveBeenLastCalledWith("search", "some documentation query");
  });
}
it("shows action errors and respects unavailable workspace actions", async () => {
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={async () => {
        throw new Error("Workspace disconnected");
      }}
      disabled={(id) => (id === "new-agent" ? "Open a project first" : undefined)}
      preview
    />,
  );
  await expect.element(page.getByRole("button", { name: /New conversation/ })).toBeDisabled();
  await page.getByRole("button", { name: /New workspace tab/ }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Workspace disconnected");
});
it("keeps secondary actions in one More group without page navigation or duplicates", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: "More actions" }).click();
  await expect.element(page.getByRole("button", { name: "Activity", exact: true })).toBeVisible();
  expect(document.querySelectorAll('[aria-label="Source control"]')).toHaveLength(1);
  expect(document.querySelectorAll(".qa-radial-surface button")).toHaveLength(
    QUICK_ACTIONS.length + 1,
  );
  expect(document.querySelector('[data-testid="qa-curved-scroll"]')).not.toBeNull();
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await page.getByRole("button", { name: /Usage & limits/ }).click();
  expect(execute).toHaveBeenCalledWith("usage", "");
});

it("opens Quick Actions groups from More and when pinned to the wheel", async () => {
  const execute = vi.fn(async () => {});
  const find = QUICK_ACTIONS.find((action) => action.id === "find-open")!;
  await render(
    <LauncherSurface
      design="compass"
      actions={[find, ...QUICK_ACTIONS.filter((action) => action !== find)]}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: "Find & open", exact: true }).click();
  const commandPalette = page.getByRole("button", { name: "Command Palette", exact: true });
  await expect.element(commandPalette).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(execute).toHaveBeenLastCalledWith("command-palette", "");
  await page.getByRole("button", { name: "More actions" }).click();
  const issues = page.getByRole("button", { name: "Issues", exact: true });
  await issues.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(issues).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const intake = page.getByRole("button", { name: "Start from an issue", exact: true });
  await expect.element(intake).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(execute).toHaveBeenLastCalledWith("issue-intake", "");
});
it("rotates keyboard focus and opens More sub-options", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: /New workspace tab/ }).click();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("button", { name: /New conversation/ })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(execute).toHaveBeenCalledWith("new-agent", "");
  await page.getByRole("button", { name: "More actions" }).click();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("button", { name: "Relay", exact: true })).toHaveFocus();
});
it("groups attach and agent-control entries into two More parents with sub-options", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: "More actions" }).click();
  // The per-target entries are gone from More; two parents replace them.
  for (const name of [
    "My turn — selected device",
    "Stop agent — selected device",
    "My turn — attached desktop window",
    "Review selected browser text",
  ]) {
    expect(document.querySelector(`[aria-label="${name}"]`)).toBeNull();
  }
  await expect.element(page.getByRole("button", { name: "Add to conversation" })).toBeVisible();
  const agent = page.getByRole("button", { name: "Agent control", exact: true });
  await expect.element(agent).toBeVisible();
  // No More label is cut off at the flyout's width.
  for (const label of document.querySelectorAll<HTMLElement>(".qa-curved-row .qa-sub-label"))
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);

  await page.getByRole("button", { name: "Add to conversation" }).click();
  await page.getByRole("button", { name: "Selected browser text", exact: true }).click();
  expect(execute).toHaveBeenCalledWith("review-browser-selection", "");

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Agent control", exact: true }).click();
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  expect(execute).toHaveBeenLastCalledWith("agent-stop-all", "");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Source control", exact: true }).click();
  await page.getByRole("button", { name: "Worktrees & storage", exact: true }).click();
  expect(execute).toHaveBeenLastCalledWith("worktrees", "");
  // The Stop agent option has its own stop icon, not the hand.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Agent control", exact: true }).click();
  expect(
    document.querySelector('[aria-label="Stop agent"] svg')?.classList.contains("lucide-square"),
  ).toBe(true);
});
it("scrolls a long More list inside a bounded height", async () => {
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS.slice(0, 7).concat(
        ...Array.from({ length: 14 }, (_, i) => ({ ...QUICK_ACTIONS[0]!, id: `x${i}` }) as never),
      )}
      execute={async () => {}}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: "More actions" }).click();
  const scroller = document.querySelector<HTMLElement>('[data-testid="qa-curved-scroll"]')!;
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  expect(scroller.clientHeight).toBeLessThanOrEqual(9 * 34);
});
for (const scheme of ["dark", "light"] as const) {
  it(`shows a quiet neutral More menu in ${scheme}`, async () => {
    applyTestColorScheme(scheme);
    await page.viewport(1000, 720);
    const view = await render(
      <div
        style={{
          width: 1000,
          height: 720,
          display: "grid",
          placeItems: "center",
          background:
            scheme === "dark"
              ? "linear-gradient(120deg, #1f2937, #0b0f19)"
              : "linear-gradient(120deg, #e5e7eb, #f9fafb)",
        }}
      >
        <div style={{ padding: "0 78px" }}>
          <LauncherSurface
            design="compass"
            actions={QUICK_ACTIONS}
            execute={async () => {}}
            disabled={() => undefined}
            preview
          />
        </div>
      </div>,
    );
    await page.getByRole("button", { name: "More actions" }).click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const node = document.querySelector<HTMLElement>('.qa-radial-node[data-current="true"]')!;
    const style = getComputedStyle(node);
    expect(style.boxShadow).toBe("none");
    await page.screenshot({
      element: view.container,
      path: `__screenshots__/quick-actions/more-menu-${scheme}.png`,
    });
    if (scheme === "dark") {
      await page.getByRole("button", { name: "Agent control", exact: true }).click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await page.screenshot({
        element: view.container,
        path: "__screenshots__/quick-actions/more-agent-control.png",
      });
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("button", { name: "Activity", exact: true }).click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await page.screenshot({
        element: view.container,
        path: "__screenshots__/quick-actions/more-activity.png",
      });
    }
    await view.unmount();
    resetTestColorScheme();
  });
}
it("uses one theme accent on a themed plate instead of per-action colours", async () => {
  await render(
    <LauncherSurface
      design="sectors"
      actions={QUICK_ACTIONS}
      execute={async () => {}}
      disabled={() => undefined}
      preview
    />,
  );
  const surface = document.querySelector<HTMLElement>(".qa-radial-surface")!;
  const angle = surface.style.getPropertyValue("--qa-angle");
  await page.getByRole("button", { name: /Temporary browser/ }).hover();
  // The selection indicator moved; the accent is the theme's, not the action's.
  expect(surface.style.getPropertyValue("--qa-angle")).not.toBe(angle);
  expect(surface.style.getPropertyValue("--qa-action-color")).toBe("");
  expect(getComputedStyle(surface).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  const plate = getComputedStyle(document.querySelector(".qa-radial-disc")!);
  expect(plate.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
});

it("reveals browser sub-actions and runs their configured URL without a center caret", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  expect(document.querySelector(".qa-radial-hub input")).toBeNull();
  expect(document.querySelector(".qa-radial-close")).toBeNull();
  await page.getByRole("button", { name: "Temporary browser", exact: true }).hover();
  await page.getByRole("button", { name: "Google", exact: true }).click();
  expect(execute).toHaveBeenCalledWith("scratch-browser", "https://www.google.com");
});
it("uses custom sub-actions in saved order", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      subActions={[
        {
          id: "docs",
          parentId: "scratch-browser",
          actionId: "scratch-browser",
          label: "Team docs",
          query: "https://example.com/docs",
        },
      ]}
      preview
    />,
  );
  await page.getByRole("button", { name: "Temporary browser", exact: true }).hover();
  await page.getByRole("button", { name: "Team docs", exact: true }).click();
  expect(execute).toHaveBeenCalledWith("scratch-browser", "https://example.com/docs");
});

it("bends More's menu around the ring, on its parent's side", async () => {
  await page.viewport(1000, 720);
  await render(
    <div style={{ width: 1000, height: 720, display: "grid", placeItems: "center" }}>
      <LauncherSurface
        design="compass"
        actions={QUICK_ACTIONS}
        execute={async () => {}}
        disabled={() => undefined}
        preview
      />
    </div>,
  );
  await page.getByRole("button", { name: "More actions" }).click();
  const parent = document.querySelector<HTMLElement>('[aria-label="More actions"]')!;
  const px = Number.parseFloat(parent.style.left) - 280;
  const menu = document.querySelector<HTMLElement>(".qa-curved-menu")!;
  const left = Number.parseFloat(menu.style.left) - 280;
  const right = left + Number.parseFloat(menu.style.width);
  // On the same side as its parent, reaching in toward the ring without crossing past its middle.
  if (px < -8) {
    expect(left + right).toBeLessThan(0);
    expect(right).toBeLessThanOrEqual(190);
  } else {
    expect(left + right).toBeGreaterThan(0);
    expect(left).toBeGreaterThanOrEqual(-190);
  }
});
it("searches using a chosen engine while keeping browser shortcuts separate", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: "Search the web", exact: true }).hover();
  await page.getByRole("button", { name: "DuckDuckGo", exact: true }).click();
  await page.getByRole("textbox").fill("tabs editor");
  await userEvent.keyboard("{Enter}");
  expect(execute).toHaveBeenCalledWith("search", "https://duckduckgo.com/?q=tabs%20editor");
});

it("provides adequate spacing between subactions preventing overlap", async () => {
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={async () => {}}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: /New workspace tab/ }).hover();
  const browserBtn = document.querySelector<HTMLButtonElement>(
    '.qa-more-action[data-sub-index="0"]',
  )!;
  const terminalBtn = document.querySelector<HTMLButtonElement>(
    '.qa-more-action[data-sub-index="1"]',
  )!;
  expect(browserBtn).not.toBeNull();
  expect(terminalBtn).not.toBeNull();
  const b1 = browserBtn.getBoundingClientRect();
  const b2 = terminalBtn.getBoundingClientRect();
  // Stacked one under the other, with clear space between them.
  expect(b1.bottom).toBeLessThan(b2.top);
});

it("renders AssistantBubbleIcon for agent and BrowserPlanetIcon for browser", async () => {
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={async () => {}}
      disabled={() => undefined}
      preview
    />,
  );
  const agentBtn = document.querySelector<HTMLButtonElement>('[aria-label*="New conversation"]')!;
  const browserBtn = document.querySelector<HTMLButtonElement>(
    '[aria-label*="Temporary browser"]',
  )!;
  expect(agentBtn.querySelector(".tool-assistant-gaze")).not.toBeNull();
  expect(browserBtn.querySelector(".tool-planet-ring")).not.toBeNull();
});

it("opens the search panel allowing direct URL entry and Go submission", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: "Search the web", exact: true }).click();
  const searchPanel = document.querySelector(".qa-search-panel");
  expect(searchPanel).not.toBeNull();
  expect(document.querySelector(".qa-radial-disc")).toBeNull();
  await page.getByRole("textbox").fill("github.com");
  await page.getByRole("button", { name: "Submit search" }).click();
  expect(execute).toHaveBeenCalledWith("search", "github.com");
});

it("keeps every sub-action label on one line, growing outward from the ring", async () => {
  for (const design of ["sectors", "compass"] as const) {
    const view = await render(
      <LauncherSurface
        design={design}
        actions={QUICK_ACTIONS}
        execute={vi.fn(async () => {})}
        disabled={() => undefined}
        preview
      />,
    );
    await page.getByRole("button", { name: "More actions" }).click();
    const pills = [...document.querySelectorAll<HTMLElement>(".qa-more-action")];
    expect(pills.length).toBeGreaterThan(0);
    const center = document.querySelector(".qa-radial-canvas")!.getBoundingClientRect();
    const cx = center.left + center.width / 2;
    const cy = center.top + center.height / 2;
    for (const pill of pills) {
      expect(getComputedStyle(pill).whiteSpace).toBe("nowrap");
      const rect = pill.getBoundingClientRect();
      // One line tall, and no part of the pill is inside the action ring.
      expect(rect.height).toBeLessThan(40);
      const nearest = Math.hypot(
        Math.max(rect.left - cx, 0, cx - rect.right),
        Math.max(rect.top - cy, 0, cy - rect.bottom),
      );
      expect(nearest).toBeGreaterThan(140 * (center.width / 560));
    }
    await page.screenshot({
      element: document.querySelector<HTMLElement>(".qa-radial-surface")!,
      path: `__screenshots__/quick-actions/${design}-more.png`,
    });
    await view.unmount();
  }
});

it("puts only the mascot at the centre and looks towards the selection", async () => {
  await render(
    <LauncherSurface
      design="compass"
      actions={QUICK_ACTIONS}
      execute={async () => {}}
      disabled={() => undefined}
      preview
    />,
  );
  const hub = document.querySelector<HTMLElement>(".qa-radial-hub")!;
  expect(hub.querySelector(".tabs-mascot")).not.toBeNull();
  expect(hub.querySelector(".qa-hub-label")).toBeNull();
  const eyes = hub.querySelector<SVGGElement>(".tabs-mascot-eyes")!;
  const before = eyes.style.transform;
  await page.getByRole("button", { name: "Temporary terminal", exact: true }).hover();
  expect(eyes.style.transform).not.toBe(before);
});

it("keeps the search engines underneath the query and looks like glass", async () => {
  await page.viewport(1000, 720);
  const view = await render(
    <div
      style={{
        width: 1000,
        height: 720,
        display: "grid",
        placeItems: "center",
        background: "linear-gradient(120deg, #1d4ed8, #db2777 55%, #f59e0b)",
      }}
    >
      <div style={{ padding: "0 78px" }}>
        <LauncherSurface
          design="compass"
          actions={QUICK_ACTIONS}
          execute={async () => {}}
          disabled={() => undefined}
          preview
        />
      </div>
    </div>,
  );
  await page.getByRole("button", { name: "Temporary browser", exact: true }).hover();
  await new Promise((resolve) => setTimeout(resolve, 400));
  await page.screenshot({
    element: view.container,
    path: "__screenshots__/quick-actions/glass-orbit.png",
  });
  await page.getByRole("button", { name: "Search the web", exact: true }).click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const input = document.querySelector(".qa-search-input-row")!.getBoundingClientRect();
  const engines = document.querySelector(".qa-search-engines")!.getBoundingClientRect();
  expect(engines.top).toBeGreaterThanOrEqual(input.bottom);
  expect(getComputedStyle(document.querySelector(".qa-search-panel")!).backdropFilter).toContain(
    "blur",
  );
  await page.screenshot({
    element: view.container,
    path: "__screenshots__/quick-actions/glass-search.png",
  });
  await view.unmount();
});

it("runs a custom action with its own saved input", async () => {
  const execute = vi.fn(async () => {});
  await render(
    <LauncherSurface
      design="compass"
      actions={orderedActions(
        ["custom:tests", "custom:gh"],
        [],
        [
          {
            id: "custom:tests",
            label: "Run tests",
            icon: "flask",
            actionId: "scratch-terminal",
            query: "bun run test",
          },
          {
            id: "custom:gh",
            label: "Search GitHub",
            icon: "search",
            actionId: "search",
            query: "https://github.com/search?q={query}",
          },
        ],
      )}
      execute={execute}
      disabled={() => undefined}
      preview
    />,
  );
  await page.getByRole("button", { name: "Run tests", exact: true }).click();
  expect(execute).toHaveBeenLastCalledWith("scratch-terminal", "bun run test");
  await page.getByRole("button", { name: "Search GitHub", exact: true }).click();
  await page.getByRole("textbox").fill("tabs");
  await userEvent.keyboard("{Enter}");
  expect(execute).toHaveBeenLastCalledWith("search", "https://github.com/search?q=tabs");
});
