import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { terminalThemeFromApp } from "../terminalThemeFromApp";
import {
  authOutput,
  authTerminalWriter,
  type AuthTerminalPacket,
} from "./providerAuthTerminal.logic";

export default function ProviderAuthTerminal(props: {
  output: string;
  outputOffset: number | undefined;
  send: (packet: AuthTerminalPacket) => Promise<boolean>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props.send);
  latest.current = props.send;
  const terminal = useRef<Terminal | null>(null);
  const offset = useRef(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const writer = authTerminalWriter(
      (packet) => latest.current(packet),
      () => setFailed(true),
    );
    const term = new Terminal({
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 250,
      theme: terminalThemeFromApp(),
      // Keep provider output inert. A sign-in must never launch a shell link.
      linkHandler: { activate: () => {} },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    });
    try {
      term.open(element);
      terminal.current = term;
      offset.current = 0;
      term.attachCustomKeyEventHandler((event) => event.key !== "Tab");
      term.onData((data) => writer.write({ type: "terminal", data }));
      term.onBinary((data) => writer.write({ type: "terminal", data, binary: true }));
      term.onResize(({ cols, rows }) =>
        writer.write({
          type: "terminal",
          data: "",
          size: { cols: Math.min(cols, 500), rows: Math.min(rows, 200) },
        }),
      );
      observer.observe(element);
      fit.fit();
      term.focus();
    } catch {
      writer.close();
      setFailed(true);
    }
    return () => {
      observer.disconnect();
      writer.close();
      terminal.current = null;
      term.dispose();
    };
  }, []);

  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    const next = authOutput(offset.current, props.output, props.outputOffset);
    offset.current = next.offset;
    if (next.reset) term.reset();
    if (next.data) term.write(next.data);
  }, [props.output, props.outputOffset]);

  return (
    <>
      <div
        ref={host}
        role="group"
        aria-label="Provider sign-in terminal"
        className="h-60 min-w-0 overflow-hidden rounded-surface border border-border/70 bg-background p-2"
      />
      {failed && (
        <p role="alert" className="text-xs text-destructive-foreground">
          The sign-in terminal stopped responding. Cancel and try again.
        </p>
      )}
    </>
  );
}
