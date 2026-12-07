import { describe, expect, it } from "vitest";
import type { Project } from "~/types";
import type { FleetMachine } from "./fleet";
import {
  committedMention,
  isMachineMentionPrefix,
  mentionName,
  mentionNames,
  mentionRouteWarning,
  rankRoutes,
  resolveMention,
  resolveTrailingMention,
  stripTrailingMention,
  trailingMention,
} from "./routing";

const project = (environmentId: string) => ({ id: `p-${environmentId}`, environmentId }) as Project;
const machine = (
  environmentId: string,
  label: string,
  status: FleetMachine["status"] = "connected",
  working = 0,
) =>
  ({
    environmentId,
    label,
    status,
    working: Array.from({ length: working }),
  }) as unknown as FleetMachine;

const studio = machine("studio", "Studio");
const mac = machine("local", "This Mac");

describe("mention names", () => {
  it("keeps machine @names unique and never lets a machine take @auto", () => {
    const names = mentionNames([
      machine("a", "Studio"),
      machine("b", "studio"),
      machine("c", "Auto"),
    ]);
    expect([...names.values()]).toEqual(["studio", "studio-2", "auto-2"]);
    expect(mentionName("***")).toBe("machine");
  });

  it("tells a typed word from a finished one and strips either", () => {
    expect(trailingMention("fix it @stu")).toBe("stu");
    expect(trailingMention("fix it @studio ")).toBeNull();
    expect(committedMention("fix it @Studio ")).toBe("studio");
    expect(committedMention("fix it @studio")).toBeNull();
    expect(stripTrailingMention("fix it @studio ")).toBe("fix it");
    expect(stripTrailingMention("fix the build @studio")).toBe("fix the build");
    expect(stripTrailingMention("@auto")).toBe("");
    expect(stripTrailingMention("mail a@b.com now")).toBe("mail a@b.com now");
  });

  it("claims a prefix of a machine name or auto, but not a bare @ or another word", () => {
    const names = ["this-mac", "studio"];
    expect(isMachineMentionPrefix("stu", names)).toBe(true);
    expect(isMachineMentionPrefix("STUDIO", names)).toBe(true);
    expect(isMachineMentionPrefix("au", names)).toBe(true);
    expect(isMachineMentionPrefix("this-", names)).toBe(true);
    expect(isMachineMentionPrefix("src", names)).toBe(false);
    expect(isMachineMentionPrefix("studios", names)).toBe(false);
    expect(isMachineMentionPrefix("", names)).toBe(false);
  });
});

describe("routing", () => {
  const ranked = rankRoutes(
    [
      { environmentId: "local", label: "This Mac", kind: "tabs", project: project("local") },
      { environmentId: "studio", label: "Studio", kind: "tabs", project: project("studio") },
    ],
    [mac, machine("studio", "Studio", "connected", 0)],
    { on: false, weights: {} },
    "local",
  );

  it("ranks connected machines that have the project, free ones first", () => {
    const busy = rankRoutes(
      [
        { environmentId: "local", label: "This Mac", kind: "tabs", project: project("local") },
        { environmentId: "studio", label: "Studio", kind: "tabs", project: project("studio") },
        { environmentId: "off", label: "Off", kind: "tabs", project: project("off") },
      ],
      [machine("local", "This Mac", "connected", 2), studio, machine("off", "Off", "offline")],
      { on: false, weights: {} },
      "local",
    );
    expect(busy.map((entry) => entry.machine.environmentId)).toEqual(["studio", "local"]);
  });

  it("resolves a typed @name to a route, @auto to the best one, and an unknown word to nothing", () => {
    expect(resolveMention("studio", [mac, studio], ranked)?.choice?.project.environmentId).toBe(
      "studio",
    );
    expect(resolveMention("AUTO", [mac, studio], ranked)?.kind).toBe("auto");
    expect(resolveMention("someone", [mac, studio], ranked)).toBeNull();
  });

  it("resolves a trailing @machine at send time and strips it", () => {
    const resolved = resolveTrailingMention("fix the build @studio", [mac, studio], ranked);
    expect(resolved?.text).toBe("fix the build");
    expect(resolved?.route.choice?.project.environmentId).toBe("studio");
    expect(resolveTrailingMention("fix it @auto  ", [mac, studio], ranked)?.text).toBe("fix it");
  });

  it("leaves unknown @words, addresses and mid-message mentions untouched", () => {
    expect(resolveTrailingMention("ask @alice", [mac, studio], ranked)).toBeNull();
    expect(resolveTrailingMention("mail a@studio", [mac, studio], ranked)).toBeNull();
    expect(resolveTrailingMention("@studio fix it", [mac, studio], ranked)).toBeNull();
    expect(resolveTrailingMention("fix it", [mac, studio], ranked)).toBeNull();
  });

  it("warns in plain words when the named machine cannot take it", () => {
    const offline = machine("nas", "NAS", "offline");
    const route = resolveMention("nas", [mac, offline], ranked)!;
    expect(mentionRouteWarning(route)).toEqual({
      title: "NAS cannot take this",
      description: "It is not connected. The conversation stays where it is.",
    });
    expect(mentionRouteWarning(resolveMention("auto", [mac], [])!)?.title).toBe(
      "No machine can take this right now",
    );
    expect(mentionRouteWarning(resolveMention("studio", [mac, studio], ranked)!)).toBeNull();
  });
});
