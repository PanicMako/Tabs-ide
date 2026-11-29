import { expect, it } from "vitest";
import { checkpointFileRelativePath, groupCheckpointFiles } from "./checkpointRepositoryGroups";

it("assigns checkpoint files to the most specific checkout and preserves their selection paths", () => {
  const project = { name: "Project", pathPrefix: "", checkoutPath: "/task/project" };
  const nested = { name: "API", pathPrefix: "src/api", checkoutPath: "/task/project/src/api" };
  const outside = { name: "Tools", pathPrefix: "../tools", checkoutPath: "/task/tools" };
  const paths = ["src/api/handler.ts", "src/api-client.ts", "../tools/readme.md"];
  const groups = groupCheckpointFiles(paths, [project, nested, outside], (path) => path);

  expect(groups).toEqual([
    { repository: project, files: ["src/api-client.ts"] },
    { repository: nested, files: ["src/api/handler.ts"] },
    { repository: outside, files: ["../tools/readme.md"] },
  ]);
  expect(checkpointFileRelativePath(paths[0]!, nested)).toBe("handler.ts");
  expect(checkpointFileRelativePath(paths[2]!, outside)).toBe("readme.md");
});
