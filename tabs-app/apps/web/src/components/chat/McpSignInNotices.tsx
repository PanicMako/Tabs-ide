import {
  ProviderThreadId,
  type EnvironmentApi,
  type OrchestrationThreadActivity,
  type ThreadId,
} from "@tabs/contracts";
import { CheckIcon, ChevronDownIcon, ExternalLinkIcon, KeyRoundIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { openInSystemBrowser } from "../../browserLinkTarget";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";

type McpApi = EnvironmentApi["providerMcpSignIn"];
type Notice = {
  readonly id: string;
  readonly providerThreadId: ProviderThreadId;
  readonly server: string;
};

const bannerClass = "bg-card dark:bg-card";

function collectSignInNotices(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  activeProviderThreadId: ProviderThreadId | null,
): Notice[] {
  const notices = new Map<string, Notice>();
  for (const activity of activities) {
    if (activity.kind !== "provider.mcp.sign-in") continue;
    const payload = activity.payload;
    if (
      !payload ||
      typeof payload !== "object" ||
      !("server" in payload) ||
      !("providerThreadId" in payload)
    )
      continue;
    const { server, providerThreadId } = payload;
    if (typeof server !== "string" || typeof providerThreadId !== "string") continue;
    if (activeProviderThreadId !== null && activeProviderThreadId !== providerThreadId) continue;
    notices.set(JSON.stringify([providerThreadId, server]), {
      id: activity.id,
      providerThreadId: ProviderThreadId.make(providerThreadId),
      server,
    });
  }
  return Array.from(notices.values());
}

function signInError(error: unknown, fallback: string): string {
  if (
    error &&
    typeof error === "object" &&
    "_tag" in error &&
    error._tag === "ProviderMcpSignInError" &&
    "detail" in error &&
    typeof error.detail === "string"
  )
    return error.detail;
  return fallback;
}

function McpSignInNotice({
  api,
  threadId,
  notice,
  grouped,
  onConnected,
}: {
  readonly api: McpApi;
  readonly threadId: ThreadId;
  readonly notice: Notice;
  readonly grouped: boolean;
  readonly onConnected: (noticeId: Notice["id"]) => void;
}) {
  const { providerThreadId, server } = notice;
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [status, setStatus] = useState<"idle" | "starting" | "finishing">("idle");
  const [error, setError] = useState<string | null>(null);
  const pending = status === "starting" || status === "finishing";
  const connection = { threadId, providerThreadId, server };

  const start = async () => {
    setStatus("starting");
    setError(null);
    try {
      const result = await api.start(connection);
      if (result.authorizationUrl === null) {
        setOpen(false);
        onConnected(notice.id);
      } else {
        const url = new URL(result.authorizationUrl);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
          throw new Error("Invalid authorization URL");
        }
        setAuthorizationUrl(url.toString());
        setStatus("idle");
      }
    } catch (cause) {
      setError(signInError(cause, "Could not start MCP sign-in."));
      setStatus("idle");
    }
  };

  const complete = async () => {
    setStatus("finishing");
    setError(null);
    try {
      await api.complete({ ...connection, callbackUrl: callbackUrl.trim() });
      setCallbackUrl("");
      setAuthorizationUrl(null);
      setOpen(false);
      onConnected(notice.id);
    } catch (cause) {
      setError(signInError(cause, "Could not finish MCP sign-in."));
      setStatus("idle");
    }
  };

  return (
    <Alert
      role="group"
      className={
        grouped ? "rounded-none border-0 bg-transparent py-2 dark:bg-transparent" : bannerClass
      }
    >
      {!grouped && <KeyRoundIcon aria-hidden="true" />}
      <AlertDescription className="wrap-anywhere">
        {grouped ? server : `${server} needs authorization`}
      </AlertDescription>
      <AlertAction>
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (pending && next) return;
            setOpen(next);
            if (!next) {
              setCallbackUrl("");
              setError(null);
            } else if (!authorizationUrl) {
              void start();
            }
          }}
        >
          <DialogTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-label={`Sign in to ${server}`}
              />
            }
          >
            Sign in
          </DialogTrigger>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>Sign in to {server}</DialogTitle>
              <DialogDescription>
                Approve access in your browser. If the browser cannot reach the callback, copy its
                full address and paste it here.
              </DialogDescription>
            </DialogHeader>
            <form
              className="flex min-h-0 flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                if (authorizationUrl && !pending) void complete();
              }}
            >
              <DialogPanel className="flex flex-col gap-3">
                {status === "starting" && <p role="status">Preparing sign-in…</p>}
                {authorizationUrl && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        void openInSystemBrowser(authorizationUrl).catch(() =>
                          setError("Could not open the browser."),
                        );
                      }}
                    >
                      <ExternalLinkIcon aria-hidden="true" />
                      Open authorization page
                    </Button>
                    <label htmlFor={inputId} className="text-sm">
                      Callback address
                    </label>
                    <Input
                      id={inputId}
                      value={callbackUrl}
                      onChange={(event) => setCallbackUrl(event.target.value)}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      maxLength={16_384}
                      disabled={pending}
                      placeholder="Copy from the browser if needed"
                    />
                  </>
                )}
                {error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
              </DialogPanel>
              <DialogFooter>
                {authorizationUrl ? (
                  <Button type="submit" disabled={pending}>
                    {status === "finishing" ? "Checking…" : "Check sign-in"}
                  </Button>
                ) : status !== "starting" ? (
                  <Button type="button" onClick={() => void start()}>
                    Try again
                  </Button>
                ) : null}
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      </AlertAction>
    </Alert>
  );
}

export function McpSignInNotices({
  activities,
  api,
  threadId,
  activeProviderThreadId,
}: {
  readonly activities: readonly OrchestrationThreadActivity[];
  readonly api: McpApi;
  readonly threadId: ThreadId;
  readonly activeProviderThreadId: ProviderThreadId | null;
}) {
  const notices = useMemo(
    () => collectSignInNotices(activities, activeProviderThreadId),
    [activities, activeProviderThreadId],
  );
  const [connectedIds, setConnectedIds] = useState<ReadonlySet<Notice["id"]>>(() => new Set());
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const regionRef = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);
  const pendingNotices = notices.filter(({ id }) => !connectedIds.has(id));
  const pendingCount = pendingNotices.length;
  const grouped = pendingCount > 1;

  useEffect(() => {
    if (!restoreFocus.current) return;
    const frame = requestAnimationFrame(() => {
      restoreFocus.current = false;
      const region = regionRef.current;
      (region?.querySelector("button") ?? region)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [connectedIds]);

  function markConnected(id: Notice["id"]) {
    restoreFocus.current = true;
    if (pendingCount <= 2) setExpanded(false);
    setConnectedIds((current) => new Set(current).add(id));
  }

  const [firstNotice] = notices;
  if (!firstNotice) return null;
  return (
    <section
      ref={regionRef}
      aria-label="MCP server sign-in"
      tabIndex={-1}
      className="flex flex-col gap-2 pt-3"
    >
      {grouped && (
        <Alert role="group" className={bannerClass}>
          <KeyRoundIcon aria-hidden="true" />
          <AlertDescription role="status">{pendingCount} connectors need sign-in</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? "Hide details" : "Details"}
              <ChevronDownIcon aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
            </Button>
          </AlertAction>
        </Alert>
      )}
      {pendingCount > 0 ? (
        <ul
          id={listId}
          hidden={grouped && !expanded}
          className={
            grouped
              ? "max-h-[min(12rem,30dvh)] divide-y divide-border/60 overflow-y-auto overscroll-contain rounded-2xl border bg-card"
              : undefined
          }
        >
          {pendingNotices.map((notice) => (
            <li key={notice.id}>
              <McpSignInNotice
                api={api}
                threadId={threadId}
                notice={notice}
                grouped={grouped}
                onConnected={markConnected}
              />
            </li>
          ))}
        </ul>
      ) : (
        <Alert role="status" className={bannerClass}>
          <CheckIcon aria-hidden="true" />
          <AlertDescription className="min-h-7 justify-center wrap-anywhere sm:min-h-6">
            {notices.length === 1 ? `${firstNotice.server} connected` : "Connectors connected"}
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
