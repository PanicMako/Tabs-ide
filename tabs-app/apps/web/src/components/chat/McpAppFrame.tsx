import { type EnvironmentId, type McpAppInitialStateInput, type ThreadId } from "@tabs/contracts";
import {
  boundedMcpAppJson,
  clampMcpAppHeight,
  MCP_APP_COLOR_SCHEME_PARAM,
  MCP_APP_DEFAULT_HEIGHT,
  MCP_APP_DOCUMENT_MESSAGE,
  MCP_APP_PROTOCOL_VERSION,
  mcpAppFileName,
  type McpAppReference,
} from "@tabs/shared/mcpApp";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { APP_VERSION } from "../../branding";
import { environmentApi } from "../../connection/environmentApiRegistry";
import { useTheme } from "../../hooks/useTheme";
import { showCustomConfirm } from "../../lib/customConfirm";
import { Button } from "../ui/button";
import "./conversation-cards.css";

type Json = import("effect/Schema").Json;
const MAX_PENDING = 16;
const MAX_MESSAGES_AWAITING_DOCUMENT = 32;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function McpAppFrame({
  target,
  app,
  environmentId,
  conversationThreadId,
}: {
  readonly app: McpAppReference;
  readonly target: McpAppInitialStateInput;
  readonly environmentId: EnvironmentId;
  readonly conversationThreadId: ThreadId | undefined;
}) {
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? "dark" : "light";
  const [height, setHeight] = useState(MCP_APP_DEFAULT_HEIGHT);
  const [bridgeFailed, setBridgeFailed] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [src, setSrc] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const themeState = useRef(theme);
  themeState.current = theme;
  const liveBridge = useRef<null | { post: (message: unknown) => void; initialized: boolean }>(
    null,
  );
  const appFiles = useQuery({
    queryKey: [
      "mcp-app-files",
      environmentId,
      target.threadId,
      target.itemId,
      app.attachmentId,
      generation,
    ],
    queryFn: async () => {
      const api = await environmentApi(environmentId);
      if (!api.mcpApps) throw new Error("This environment does not support MCP Apps.");
      const [asset, state] = await Promise.all([
        api.assets.createUrl({
          resource: {
            _tag: "attachment",
            attachmentId: app.attachmentId,
            mimeType: "text/html",
            fileName: mcpAppFileName(app),
            disposition: "inline",
          },
        }),
        api.mcpApps.initialState(target),
      ]);
      return { asset, state };
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  useEffect(() => {
    if (liveBridge.current?.initialized) {
      liveBridge.current.post({
        jsonrpc: "2.0",
        method: "ui/notifications/host-context-changed",
        params: { theme },
      });
    }
  }, [theme]);

  useEffect(() => {
    if (!appFiles.data) return;
    const latest = appFiles.data;
    const url = new URL(latest.asset.relativeUrl);
    url.searchParams.set(MCP_APP_COLOR_SCHEME_PARAM, themeState.current);
    let port: MessagePort | undefined;
    let disposed = false;
    let pending = 0;
    let probeId = 0;
    let framesLoaded = 0;
    let initializationRequested = false;
    let confirming = false;
    const unconfirmed = new Map<number, unknown>();
    const send = (message: unknown) => {
      if (!disposed && boundedMcpAppJson(message)) {
        port?.postMessage({ message, origin: window.location.origin });
      }
    };
    const bridge = { post: send, initialized: false };
    liveBridge.current = bridge;
    const startTimer = window.setTimeout(() => {
      if (!bridge.initialized) setBridgeFailed(true);
    }, 12_000);

    const answer = (id: string | number, run: () => Promise<unknown>) => {
      if (pending >= MAX_PENDING) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "Too many requests in flight." },
        });
        return;
      }
      pending += 1;
      void run()
        .then(
          (result) => {
            if (boundedMcpAppJson({ jsonrpc: "2.0", id, result }))
              send({ jsonrpc: "2.0", id, result });
            else
              send({
                jsonrpc: "2.0",
                id,
                error: { code: -32000, message: "MCP response is too large." },
              });
          },
          (error: unknown) =>
            send({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32000,
                message: error instanceof Error ? error.message : "The request failed.",
              },
            }),
        )
        .finally(() => {
          pending -= 1;
        });
    };
    const confirm = async (message: string) => {
      if (confirming || disposed) throw new Error("Another app request is awaiting confirmation.");
      confirming = true;
      try {
        if (!(await showCustomConfirm(message)) || disposed)
          throw new Error("Declined by the user.");
      } finally {
        confirming = false;
      }
    };

    const receive = (value: unknown) => {
      const message = record(value);
      if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") return;
      const params = record(message.params) ?? {};
      const method = message.method;
      const id = message.id;
      if (id === undefined) {
        if (
          method === "ui/notifications/initialized" &&
          initializationRequested &&
          !bridge.initialized
        ) {
          bridge.initialized = true;
          window.clearTimeout(startTimer);
          setBridgeFailed(false);
          send({
            jsonrpc: "2.0",
            method: "ui/notifications/tool-input",
            params: { arguments: latest.state.arguments },
          });
          send({
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: latest.state.result,
          });
        } else if (
          bridge.initialized &&
          method === "ui/notifications/size-changed" &&
          typeof params.height === "number"
        ) {
          setHeight(clampMcpAppHeight(params.height));
        }
        return;
      }
      if (typeof id !== "string" && (typeof id !== "number" || !Number.isFinite(id))) return;
      if (method === "ui/initialize") {
        if (bridge.initialized) return;
        initializationRequested = true;
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_APP_PROTOCOL_VERSION,
            hostInfo: { name: "Tabs", version: APP_VERSION },
            hostCapabilities: {
              serverTools: {},
              serverResources: {},
              updateModelContext: { text: {}, structuredContent: {} },
              sandbox: { ...(app.csp ? { csp: app.csp } : {}) },
            },
            hostContext: {
              theme: themeState.current,
              platform: "desktop",
              displayMode: "inline",
              availableDisplayModes: ["inline"],
              containerDimensions: { width: frame.current?.clientWidth ?? 0, maxHeight: 2000 },
              locale: navigator.language,
            },
          },
        });
        return;
      }
      if (!bridge.initialized) return;
      if (method === "ping") {
        send({ jsonrpc: "2.0", id, result: {} });
      } else if (method === "tools/call" && typeof params.name === "string") {
        const name = params.name;
        const args = record(params.arguments ?? {});
        answer(id, async () => {
          if (!args) throw new Error("MCP tools require object arguments.");
          if (conversationThreadId !== target.threadId)
            throw new Error("Open the originating conversation to run tools from this app.");
          const api = (await environmentApi(environmentId)).mcpApps;
          if (!api || disposed) throw new Error("The MCP App is unavailable.");
          const info = await api.toolInfo({ ...target, name });
          if (!info.callable) throw new Error("This app cannot call that tool.");
          if (!info.readOnly) {
            await confirm(
              `Allow ${app.server} to run ${info.title ?? name}?\n${JSON.stringify(args, null, 2)}`,
            );
          }
          if (disposed) throw new Error("The MCP App has closed.");
          return api.callTool({
            ...target,
            name,
            arguments: args as Record<string, Json>,
            confirmed: !info.readOnly,
          });
        });
      } else if (method === "resources/read" && typeof params.uri === "string") {
        const uri = params.uri;
        answer(id, async () => {
          const api = (await environmentApi(environmentId)).mcpApps;
          if (!api || disposed) throw new Error("The MCP App is unavailable.");
          return api.readResource({ ...target, uri });
        });
      } else if (method === "ui/update-model-context") {
        const content = params.content;
        const structured = record(params.structuredContent);
        if (
          (content !== undefined && !Array.isArray(content)) ||
          (params.structuredContent !== undefined && !structured)
        ) {
          send({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: "Model context needs content blocks or an object of structured content.",
            },
          });
          return;
        }
        answer(id, async () => {
          if (!conversationThreadId) throw new Error("The MCP App has no conversation.");
          const api = (await environmentApi(environmentId)).mcpApps;
          if (!api || disposed) throw new Error("The MCP App is unavailable.");
          await api.updateModelContext({
            ...target,
            conversationThreadId,
            ...(content === undefined ? {} : { content }),
            ...(structured === null
              ? {}
              : { structuredContent: structured as Record<string, Json> }),
          });
          return {};
        });
      } else if (method === "ui/request-display-mode") {
        send({ jsonrpc: "2.0", id, result: { mode: "inline" } });
      } else {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "This operation is unavailable." },
        });
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (disposed || event.source !== frame.current?.contentWindow || event.origin !== "null")
        return;
      if (port === undefined) {
        const offered = record(event.data);
        const first = event.ports[0];
        if (offered?.t3 !== MCP_APP_DOCUMENT_MESSAGE || !first) return;
        port = first;
        first.onmessage = (reply) => {
          const id = record(reply.data)?.alive;
          if (typeof id !== "number" || !unconfirmed.has(id)) return;
          const message = unconfirmed.get(id);
          unconfirmed.delete(id);
          receive(message);
        };
        return;
      }
      if (unconfirmed.size >= MAX_MESSAGES_AWAITING_DOCUMENT || !boundedMcpAppJson(event.data))
        return;
      const id = probeId++;
      unconfirmed.set(id, event.data);
      port.postMessage({ alive: id });
    };
    const onLoad = (event: Event) => {
      if (event.target !== frame.current) return;
      if (++framesLoaded === 1) return;
      port?.close();
      disposed = true;
      setBridgeFailed(true);
    };
    window.addEventListener("message", onMessage);
    document.addEventListener("load", onLoad, true);
    setSrc(url.href);
    return () => {
      send({ jsonrpc: "2.0", id: "tabs-teardown", method: "ui/resource-teardown", params: {} });
      disposed = true;
      liveBridge.current = null;
      window.clearTimeout(startTimer);
      window.removeEventListener("message", onMessage);
      document.removeEventListener("load", onLoad, true);
      unconfirmed.clear();
      port?.close();
    };
  }, [app, appFiles.data, conversationThreadId, environmentId, target]);

  const retry = () => {
    setSrc(null);
    setBridgeFailed(false);
    setGeneration((value) => value + 1);
  };
  return (
    <div className="inline-frame mt-2">
      {appFiles.isError || bridgeFailed ? (
        <div className="inline-frame-state" data-tone="error">
          <p role="status">
            {appFiles.isError ? "Could not load the MCP App." : "The MCP App could not connect."}
          </p>
          <Button size="xs" variant="outline" onClick={retry}>
            Reload app
          </Button>
        </div>
      ) : null}
      {!src && !appFiles.isError && (
        <div className="inline-frame-state" data-tone="loading">
          <span aria-hidden="true" className="inline-frame-skeleton" />
          <p role="status">Loading MCP App…</p>
        </div>
      )}
      {src && (
        <iframe
          key={generation}
          ref={frame}
          title={`${app.tool} MCP App`}
          className="block w-full border-0 bg-background"
          style={{ height }}
          src={src}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-write 'none'"
        />
      )}
    </div>
  );
}
