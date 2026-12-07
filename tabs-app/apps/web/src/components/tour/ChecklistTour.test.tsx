import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import ChecklistTour from "./ChecklistTour";
import type { TourApi, TourTask } from "./tourApi";
import { TOUR_TASKS } from "./tourCatalog";

function makeApi(options: {
  hasProject: boolean;
  done?: ReadonlyArray<string>;
  minimized?: boolean;
  run?: TourApi["run"];
  finish?: TourApi["finish"];
}): TourApi {
  const tasks: TourTask[] = TOUR_TASKS.map((definition) => ({
    ...definition,
    selector: null,
    done: (options.done ?? []).includes(definition.id),
    available: !definition.needsProject || options.hasProject,
  }));
  return {
    tasks,
    hasProject: options.hasProject,
    activeKind: null,
    isSettings: false,
    run: options.run ?? vi.fn(),
    markDone: vi.fn(),
    finish: options.finish ?? vi.fn(),
    minimized: options.minimized ?? false,
    setMinimized: vi.fn(),
  };
}

describe("ChecklistTour", () => {
  it("shows the whole list with only the project step actionable before a project", () => {
    const html = renderToStaticMarkup(<ChecklistTour api={makeApi({ hasProject: false })} />);
    expect(html).toContain("Get started with Tabs");
    expect(html).toContain("0 of 8 done");
    for (const task of TOUR_TASKS) expect(html).toContain(task.title);
    expect(html).toContain("Open a project first");
    expect(html).toContain("Show me");
    expect(html).toContain("End tour");
  });

  it("expands the first undone task and renders done tasks as done", () => {
    const html = renderToStaticMarkup(
      <ChecklistTour api={makeApi({ hasProject: true, done: ["project"] })} />,
    );
    expect(html).toContain("1 of 8 done");
    expect(html).toContain('data-done="true"');
    const agents = TOUR_TASKS.find((task) => task.id === "agents")!;
    expect(html).toContain(agents.blurb);
    expect(html).not.toContain("Open a project first");
  });

  it("renders the minimized pill with progress", () => {
    const html = renderToStaticMarkup(
      <ChecklistTour
        api={makeApi({ hasProject: true, done: ["project", "agents"], minimized: true })}
      />,
    );
    expect(html).toContain("Get started · 2/8");
    expect(html).not.toContain("End tour");
  });

  it("shows the finished state with a Finish button", () => {
    const html = renderToStaticMarkup(
      <ChecklistTour
        api={makeApi({ hasProject: true, done: TOUR_TASKS.map((task) => task.id) })}
      />,
    );
    expect(html).toContain("You&#x27;re set up");
    expect(html).toContain("Finish");
    expect(html).not.toContain("End tour");
  });
});
