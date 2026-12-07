import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vitest";

import { routeTree } from "./routeTree.gen";

vi.mock("./routes/__root", async () => {
  const { createRootRoute } = await import("@tanstack/react-router");
  return { Route: createRootRoute() };
});
vi.mock("./routes/_chat", async () => {
  const { createFileRoute } = await import("@tanstack/react-router");
  return { Route: createFileRoute("/_chat")() };
});
vi.mock("./routes/_chat.index", async () => {
  const { createFileRoute } = await import("@tanstack/react-router");
  return { Route: createFileRoute("/_chat/")() };
});
vi.mock("./routes/_chat.settings", async () => {
  const { createFileRoute } = await import("@tanstack/react-router");
  return { Route: createFileRoute("/_chat/settings")() };
});
vi.mock("./routes/_chat.$threadId", async () => {
  const { createFileRoute } = await import("@tanstack/react-router");
  return { Route: createFileRoute("/_chat/$threadId")() };
});
vi.mock("./routes/_chat.$environmentId.$threadId", async () => {
  const { createFileRoute } = await import("@tanstack/react-router");
  return { Route: createFileRoute("/_chat/$environmentId/$threadId")() };
});
vi.mock("./components/chat/LinkedThreadsHost", () => ({ LinkedConversationPage: () => null }));

it("resolves a reopened linked conversation without matching a direct conversation route", async () => {
  const history = createMemoryHistory({ initialEntries: ["/linked/source%20id/peer/thread"] });
  const router = createRouter({ history, routeTree, context: { queryClient: new QueryClient() } });
  await router.load();
  expect(router.state.matches.at(-1)).toMatchObject({
    routeId: "/_chat/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
    params: {
      viaEnvironmentId: "source id",
      linkedEnvironmentId: "peer",
      linkedThreadId: "thread",
    },
  });
  expect(
    router.state.matches.some(({ routeId }) => routeId === "/_chat/$environmentId/$threadId"),
  ).toBe(false);
});
