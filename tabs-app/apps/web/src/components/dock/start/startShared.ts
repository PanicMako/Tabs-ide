import { useEffect, useMemo, useState } from "react";
import type { ScriptSuggestion } from "../scriptSuggestions";

export interface StartCommandInput {
  label: string;
  command: string;
  run: boolean;
}

/** What every start screen receives. They differ in how they offer these actions, not in what exists. */
export type LaunchpadProps = {
  projectName: string;
  cwd: string;
  onNewTerminal: () => void;
  /** Open the full preset editor. */
  onAdd: () => void;
  /** Run a command once in a fresh Dock terminal. */
  onRunCommand: (command: string) => void;
  /** Save a command as a preset, optionally running it right away. */
  onSaveCommand: (input: StartCommandInput) => void;
  /** Save several commands as presets and start the ones marked `run` together. */
  onSaveCommands?: ((inputs: StartCommandInput[]) => void) | undefined;
  /** The project's own scripts, detected from package.json and friends. */
  loadSuggestions?: (() => Promise<ScriptSuggestion[]>) | undefined;
};

export type StartKind = "dev" | "test" | "types" | "lint" | "build" | "other";

export interface StartScript extends ScriptSuggestion {
  kind: StartKind;
  /** Keeps running until stopped (dev servers, watchers) instead of finishing. */
  keepsRunning: boolean;
  /** The part of a name like "dev:web" or "api/dev" that says which service it is. */
  service: string | null;
  /** One plain sentence saying what it does. */
  hint: string;
}

const VERB =
  /^(dev|develop|start|serve|server|watch|preview|test|tests|build|lint|typecheck|check|types|format|fmt)$/i;
const SEP = /[:/#]/;

function kindOf(name: string): StartKind {
  const text = name.toLowerCase();
  if (/^(cargo|go) run/.test(text)) return "dev";
  const part = (word: string) => new RegExp(`(^|[:/#\\s-])(${word})($|[:/#\\s-])`).test(text);
  if (part("typecheck|types|check-types|tsc")) return "types";
  if (part("test|tests|spec|e2e|vitest|jest|unit")) return "test";
  if (part("lint|format|fmt|prettier|eslint|oxlint|check")) return "lint";
  if (part("build|compile|bundle|dist|generate|codegen")) return "build";
  if (
    part(
      "dev|develop|start|serve|server|watch|preview|storybook|api|web|frontend|backend|client|app|ui|docs",
    )
  )
    return "dev";
  return "other";
}

function serviceOf(name: string): string | null {
  const parts = name.split(SEP).filter(Boolean);
  if (parts.length < 2) return null;
  return parts.find((part) => !VERB.test(part)) ?? null;
}

function hintFor(kind: StartKind, service: string | null, name: string): string {
  const of = service ? ` for ${service}` : "";
  switch (kind) {
    case "dev":
      return service
        ? `Starts ${service} and keeps it running`
        : "Starts the app and keeps it running";
    case "test":
      return `Runs the tests${of}`;
    case "types":
      return `Checks types${of}`;
    case "lint":
      return `Checks code style${of}`;
    case "build":
      return `Builds the project${of}`;
    default:
      return `Runs ${name}`;
  }
}

export function decorateScripts(list: readonly ScriptSuggestion[]): StartScript[] {
  const seen = new Set<string>();
  const out: StartScript[] = [];
  for (const script of list) {
    if (seen.has(script.command)) continue;
    seen.add(script.command);
    const kind = kindOf(script.name);
    const service = serviceOf(script.name);
    out.push({
      ...script,
      kind,
      service,
      keepsRunning: kind === "dev" || /watch/i.test(`${script.name} ${script.detail}`),
      hint: hintFor(kind, service, script.name),
    });
  }
  return out;
}

/** "npm run dev" becomes "dev", "cargo test" stays "cargo test". */
export function presetLabelFor(command: string): string {
  const words = command.trim().split(/\s+/);
  if (words.length >= 3 && words[1] === "run") return words.slice(2).join(" ");
  return words.slice(0, 2).join(" ");
}

export function directoryName(cwd: string, projectName: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) || projectName;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Loads the project's scripts once; `ready` stays false until they arrive (or fail to). */
export function useStartScripts(loadSuggestions?: (() => Promise<ScriptSuggestion[]>) | undefined) {
  const [loaded, setLoaded] = useState<ScriptSuggestion[] | null>(loadSuggestions ? null : []);
  useEffect(() => {
    if (!loadSuggestions) return;
    let active = true;
    loadSuggestions()
      .then((next) => active && setLoaded(next))
      .catch(() => active && setLoaded([]));
    return () => {
      active = false;
    };
  }, [loadSuggestions]);
  const scripts = useMemo(() => decorateScripts(loaded ?? []), [loaded]);
  return { ready: loaded !== null, scripts };
}
