import { expect, it } from "vitest";
import { groupMachineThreads, labelSharedProjects } from "./projectThreads";

it("preserves latest activity order and never merges projects based on a display name", () => {
  const rows = [
    { projectId: "one", projectTitle: "App", title: "Newest" },
    { projectId: "two", projectTitle: "App", title: "New" },
    { projectId: "one", projectTitle: "App", title: "Older" },
    { projectTitle: "App", title: "Legacy" },
  ];
  const grouped = groupMachineThreads(rows);
  expect([...grouped.keys()]).toEqual(["one", "two", undefined]);
  expect(grouped.get("one")).toEqual([rows[0], rows[2]]);
  expect(grouped.get(undefined)).toEqual([rows[3]]);
  const labeled = labelSharedProjects(rows);
  expect(labeled.map((row) => row.projectTitle)).toEqual(["App (1)", "App (2)", "App (1)", "App"]);
  expect(labelSharedProjects(rows.toReversed())).toEqual(labeled.toReversed());
  expect(labelSharedProjects(rows.slice(0, 1))).toEqual([rows[0]]);
});
