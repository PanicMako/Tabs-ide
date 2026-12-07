import type { Project } from "~/types";
import { weightFor } from "~/lib/loadBalancing";
import type { FleetMachine } from "./fleet";

export interface RouteOption {
  readonly environmentId: string;
  readonly label: string;
  readonly kind: "tabs" | "t3";
  readonly project: Project | null;
}

export interface RouteChoice {
  readonly machine: FleetMachine;
  readonly project: Project;
  readonly reasons: readonly string[];
  readonly score: number;
}

/**
 * Orders the machines that can take a new conversation for this project. It reads only real
 * state: who has the project, who is connected, who is already working, and (when load
 * balancing is on) the weights saved in Settings. Machines that cannot take it are left out.
 */
export function rankRoutes(
  options: readonly RouteOption[],
  machines: readonly FleetMachine[],
  balancing: { readonly on: boolean; readonly weights: Readonly<Record<string, number>> },
  currentEnvironmentId: string | undefined,
): RouteChoice[] {
  const choices: RouteChoice[] = [];
  for (const option of options) {
    const machine = machines.find((entry) => entry.environmentId === option.environmentId);
    if (!machine || !option.project || machine.status !== "connected") continue;
    const reasons = ["has this project"];
    let score = 0;
    if (machine.working.length === 0) {
      reasons.push("free now");
      score += 2;
    } else {
      reasons.push(`${machine.working.length} already working`);
    }
    if (balancing.on && option.kind === "tabs") {
      const weight = weightFor(balancing.weights, machine.environmentId);
      reasons.push(`balancing weight ${weight}%`);
      score += weight / 100;
    }
    if (machine.environmentId === currentEnvironmentId) score += 0.05;
    choices.push({ machine, project: option.project, reasons, score });
  }
  return choices.toSorted((a, b) => b.score - a.score);
}

/** The trailing `@word` of a prompt (no space typed after it yet), or null. */
export function trailingMention(prompt: string): string | null {
  return /(?:^|\s)@([\w-]*)$/.exec(prompt)?.[1] ?? null;
}

/** A `@word` the user finished with a space (or a line break), at the very end, or null. */
export function committedMention(prompt: string): string | null {
  return /(?:^|\s)@([\w-]+)\s+$/.exec(prompt)?.[1]?.toLowerCase() ?? null;
}

export function mentionName(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "machine"
  );
}

/**
 * One unique `@name` per machine. Two machines called "Studio" become `studio` and `studio-2`, and
 * nothing can take `auto`, which always means "the best machine right now".
 */
export function mentionNames(machines: readonly FleetMachine[]): ReadonlyMap<string, string> {
  const byEnvironment = new Map<string, string>();
  const used = new Set<string>(["auto"]);
  for (const machine of machines) {
    const base = mentionName(machine.label);
    let name = base;
    for (let n = 2; used.has(name); n += 1) name = `${base}-${n}`;
    used.add(name);
    byEnvironment.set(machine.environmentId, name);
  }
  return byEnvironment;
}

export type MentionRoute =
  | { readonly kind: "auto"; readonly choice: RouteChoice | null }
  | {
      readonly kind: "machine";
      readonly machine: FleetMachine;
      readonly choice: RouteChoice | null;
    };

/** What an exactly typed `@name` means right now, or null when it is not a machine at all. */
export function resolveMention(
  name: string,
  machines: readonly FleetMachine[],
  ranked: readonly RouteChoice[],
): MentionRoute | null {
  const wanted = name.toLowerCase();
  if (wanted === "auto") return { kind: "auto", choice: ranked[0] ?? null };
  const names = mentionNames(machines);
  const machine = machines.find((entry) => names.get(entry.environmentId) === wanted);
  if (!machine) return null;
  return {
    kind: "machine",
    machine,
    choice: ranked.find((entry) => entry.machine.environmentId === machine.environmentId) ?? null,
  };
}

/** The prompt with its trailing `@word` (and any space after it) removed, so it is never sent. */
export function stripTrailingMention(prompt: string): string {
  return prompt.replace(/(^|\s)@[\w-]*\s*$/, "$1").replace(/\s+$/, "");
}

/**
 * The trailing `@machine` / `@auto` word of a message that is sent while it is still the last
 * word, with the route it means and the message without it. Null for any other `@word`, so
 * addresses and unknown mentions stay in the message.
 */
export function resolveTrailingMention(
  prompt: string,
  machines: readonly FleetMachine[],
  ranked: readonly RouteChoice[],
): { readonly text: string; readonly route: MentionRoute } | null {
  const word = /(?:^|\s)@([\w-]+)\s*$/.exec(prompt)?.[1];
  if (!word) return null;
  const route = resolveMention(word, machines, ranked);
  return route ? { text: stripTrailingMention(prompt), route } : null;
}

/** The warning to show when a typed `@name` cannot take the conversation, or null when it can. */
export function mentionRouteWarning(
  route: MentionRoute,
): { readonly title: string; readonly description: string } | null {
  if (route.choice) return null;
  if (route.kind === "auto")
    return {
      title: "No machine can take this right now",
      description: "None of your connected machines has this project.",
    };
  return {
    title: `${route.machine.label} cannot take this`,
    description:
      route.machine.status === "connected"
        ? "It does not have this project. The conversation stays where it is."
        : "It is not connected. The conversation stays where it is.",
  };
}

/** True when `query` is the start of a machine's `@name` or of `@auto` (so it is not a file). */
export function isMachineMentionPrefix(query: string, names: Iterable<string>): boolean {
  const wanted = query.toLowerCase();
  if (!wanted) return false;
  for (const name of ["auto", ...names]) if (name.startsWith(wanted)) return true;
  return false;
}
