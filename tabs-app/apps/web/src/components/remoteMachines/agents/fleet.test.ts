import { describe, expect, it } from "vitest";
import type { Project, Thread } from "~/types";
import { groupProjects, type FleetMachine } from "./fleet";

describe("machine project groups", () => {
  it("keeps empty projects after active projects without merging same names or IDs across machines", () => {
    const machine = (environmentId: string, hasThreads: boolean) =>
      ({
        environmentId,
        projects: [{ environmentId, id: "p", name: "Same", cwd: "/work" } as Project],
        threads: hasThreads
          ? [{ id: "t", environmentId, projectId: "p", createdAt: "2026-12-12" } as Thread]
          : [],
      }) as unknown as FleetMachine;
    const groups = groupProjects([machine("home", false), machine("studio", true)]);
    expect(groups.map((group) => group.key)).toEqual(["path:studio:p", "path:home:p"]);
    expect(groups[1]?.threads).toEqual([]);
  });
});
