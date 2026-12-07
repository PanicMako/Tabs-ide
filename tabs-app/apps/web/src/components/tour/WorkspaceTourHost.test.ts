import { describe, expect, it } from "vitest";
import { orderTourTasks } from "./WorkspaceTourHost";

const task = (id: string, done: boolean) => ({ id, done });

describe("orderTourTasks", () => {
  const catalog = ["project", "agents", "code", "server"];

  it("keeps the default order before anything is done", () => {
    const tasks = catalog.map((id) => task(id, false));
    expect(orderTourTasks(tasks, []).map((t) => t.id)).toEqual(catalog);
  });

  it("lists Code first when the new project opened in Code", () => {
    const completed = ["project", "code"];
    const tasks = catalog.map((id) => task(id, completed.includes(id)));
    expect(orderTourTasks(tasks, completed).map((t) => t.id)).toEqual([
      "project",
      "code",
      "agents",
      "server",
    ]);
  });

  it("lists Agents first when the project opened in Agents", () => {
    const completed = ["project", "agents"];
    const tasks = catalog.map((id) => task(id, completed.includes(id)));
    expect(orderTourTasks(tasks, completed).map((t) => t.id)).toEqual(catalog);
  });
});
