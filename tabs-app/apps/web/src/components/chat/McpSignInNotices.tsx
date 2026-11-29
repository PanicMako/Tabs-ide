import {
  ProviderThreadId,
  type EnvironmentApi,
  type OrchestrationThreadActivity,
  type ThreadId,
} from "@tabs/contracts";
import { CheckIcon, ExternalLinkIcon, KeyRoundIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { openInSystemBrowser } from "../../browserLinkTarget";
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
import "./conversation-cards.css";

type McpApi = EnvironmentApi["providerMcpSignIn"];
type Notice = {
  readonly id: string;
  readonly providerThreadId: ProviderThreadId;
  readonly server: string;
};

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
}: {
  readonly api: McpApi;
  readonly threadId: ThreadId;
  readonly notice: Notice;
}) {
  const { providerThreadId, server } = notice;
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [status, setStatus] = useState<"idle" | "starting" | "finishing" | "connected">("idle");
  const [error, setError] = useState<string | null>(null);
  const pending = status === "starting" || status === "finishing";
  const connection = { threadId, providerThreadId, server };

  const start = async () => {
    setStatus("starting");
    setError(null);
    try {
      const result = await api.start(connection);
      if (result.authorizationUrl === null) {
        setStatus("connected");
        setOpen(false);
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
      setStatus("connected");
      setOpen(false);
    } catch (cause) {
      setError(signInError(cause, "Could not finish MCP sign-in."));
      setStatus("idle");
    }
  };

  if (status === "connected") {
    return (
      <div className="conv-card-head">
        <CheckIcon aria-hidden="true" className="conv-card-glyph" />
        <p role="status" className="conv-card-title">
          {server} connected
        </p>
      </div>
    );
  }
  return (
    <div className="conv-card-head">
      <KeyRoundIcon aria-hidden="true" className="conv-card-glyph" />
      <p className="conv-card-title min-w-0 flex-1 whitespace-normal break-words">
        {server} needs authorization
      </p>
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
            <Button type="button" size="xs" variant="outline" aria-label={`Sign in to ${server}`} />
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
    </div>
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
  if (notices.length === 0) return null;
  return (
    <section
      aria-label="MCP server sign-in"
      className="space-y-1 border-b border-border/60 px-4 py-2 text-sm"
    >
      {notices.map((notice) => (
        <McpSignInNotice key={notice.id} api={api} threadId={threadId} notice={notice} />
      ))}
    </section>
  );
}
