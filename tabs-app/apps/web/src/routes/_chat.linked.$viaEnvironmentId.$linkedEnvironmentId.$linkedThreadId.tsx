import { EnvironmentId, ThreadId } from "@tabs/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { LinkedConversationPage } from "../components/chat/LinkedThreadsHost";

export const Route = createFileRoute(
  "/_chat/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
)({
  component: LinkedConversationRoute,
});

function LinkedConversationRoute() {
  const { viaEnvironmentId, linkedEnvironmentId, linkedThreadId } = Route.useParams();
  return (
    <LinkedConversationPage
      key={JSON.stringify([viaEnvironmentId, linkedEnvironmentId])}
      target={{
        viaEnvironmentId: EnvironmentId.make(viaEnvironmentId),
        environmentId: EnvironmentId.make(linkedEnvironmentId),
        threadId: ThreadId.make(linkedThreadId),
      }}
    />
  );
}
