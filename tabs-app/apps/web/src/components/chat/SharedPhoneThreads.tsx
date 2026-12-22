import type { ThreadId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  actOnSharedPhoneThread,
  listSharedPhoneThreads,
  PeerThreadAccessError,
} from "~/connection/peerLinks";
import { Button } from "../ui/button";
import { labelSharedProjects } from "../remoteMachines/agents/projectThreads";
import { Input } from "../ui/input";
import { LinkedThreadView, SharedThreadRows, useThreadOperation } from "./LinkedThreadsHost";

const manifestKey = ["shared-phone-threads"] as const;

/** Only this browser's cookie reaches the owner. No workspace or linked-machine directory. */
export function SharedPhoneThreads() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { gcTime: 0, retry: false, networkMode: "always" } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <main className="mx-auto flex h-dvh w-full max-w-2xl flex-col bg-background pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] text-foreground">
        <PhoneBrowser />
      </main>
    </QueryClientProvider>
  );
}

function PhoneBrowser() {
  const [selected, setSelected] = useState<ThreadId | null>(null);
  const [filter, setFilter] = useState("");
  const manifest = useQuery({
    queryKey: manifestKey,
    queryFn: ({ signal }) => listSharedPhoneThreads(signal),
    refetchInterval: 12_000,
  });
  // Keep the address safe to bookmark. A browser Back gesture returns to this machine's list.
  useEffect(() => {
    const back = () => setSelected(null);
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const denied = manifest.error instanceof PeerThreadAccessError;
  const rows = denied
    ? []
    : labelSharedProjects(manifest.data?.threads.filter((thread) => !thread.isTagHidden) ?? []);
  const current = rows.find((thread) => thread.threadId === selected);
  return (
    <>
      <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        {selected && (
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="Back to shared threads"
            onClick={() => window.history.back()}
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
        )}
        <div className="min-w-0 flex-1 px-1">
          <p className="truncate text-xs text-muted-foreground">{window.location.host}</p>
          <h1 className="truncate font-semibold">{current?.projectTitle ?? "Shared threads"}</h1>
        </div>
        <Button
          size="icon"
          className="size-11"
          variant="ghost"
          aria-label="Refresh shared threads"
          disabled={manifest.isFetching}
          onClick={() => void manifest.refetch()}
        >
          <RefreshCwIcon
            aria-hidden="true"
            className={manifest.isFetching ? "animate-spin motion-reduce:animate-none" : ""}
          />
        </Button>
      </header>
      {denied ? (
        <div className="space-y-3 p-5 text-sm">
          <p role="alert">
            This phone needs a new pairing code. Choose Pair a phone in Remote Machines on the
            computer.
          </p>
          <a className="underline underline-offset-4" href="/pair">
            Enter a new code
          </a>
        </div>
      ) : selected ? (
        current ? (
          <PhoneConversation key={current.threadId} threadId={current.threadId} />
        ) : (
          <p role="status" className="p-5 text-sm">
            This thread is no longer shared with this phone.
          </p>
        )
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 py-3">
          {manifest.isPending && (
            <p role="status" className="p-2 text-sm">
              Checking shared threads…
            </p>
          )}
          {manifest.isError && (
            <p role="alert" className="p-2 text-sm text-muted-foreground">
              Couldn’t refresh the list. Check your connection and make sure Tabs is running.
            </p>
          )}
          {manifest.isSuccess && rows.length === 0 && (
            <div className="space-y-2 p-2 text-sm leading-relaxed" role="status">
              <h2 className="font-medium">No shared threads yet</h2>
              <p className="text-muted-foreground">
                On this computer, open a thread’s menu in Tabs and choose Share with device. Select
                this phone. Shared threads will appear here automatically.
              </p>
            </div>
          )}
          {(rows.length > 5 || filter) && (
            <Input
              nativeInput
              aria-label="Filter shared threads"
              value={filter}
              className="h-11 text-base"
              onChange={(event) => setFilter(event.currentTarget.value)}
              placeholder="Filter by project or thread"
            />
          )}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <SharedThreadRows
              phone
              visibleRows={rows}
              filter={filter}
              busy={false}
              select={(threadId) => {
                window.history.pushState(null, "", "/phone");
                setSelected(threadId);
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}

function PhoneConversation({ threadId }: { readonly threadId: ThreadId }) {
  const { operation, onAct } = useThreadOperation(manifestKey, async (action) => {
    if (action.type === "launch" || action.threadId !== threadId)
      throw new PeerThreadAccessError("Choose a shared thread.");
    return actOnSharedPhoneThread(action);
  });
  return (
    <LinkedThreadView
      target={{ sharedPhone: true, threadId }}
      canOperate
      onAct={onAct}
      actionError={operation.error}
      pendingAction={operation.isPending}
    />
  );
}
