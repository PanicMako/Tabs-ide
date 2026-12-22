import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStorage } from "../lib/storage";

const customer = { name: "  Embassy  ", machineIds: ["prod", "prod"], localProjectIds: ["tools"] };
let storage = createMemoryStorage();
let events: EventTarget;

beforeEach(() => {
  vi.resetModules();
  storage = createMemoryStorage();
  events = new EventTarget();
  vi.stubGlobal("window", {
    localStorage: storage,
    addEventListener: events.addEventListener.bind(events),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("local customer profiles", () => {
  it("keeps Personal unchanged and denies new machines until explicitly included", async () => {
    const profiles = await import("./customerProfiles");
    expect(profiles.isPersonalProfile()).toBe(true);
    expect(profiles.machineAllowed("anything")).toBe(true);
    const created = profiles.createCustomerProfile(customer);
    expect(created.name).toBe("Embassy");
    expect(created.machineIds).toEqual(["prod"]);
    expect(profiles.isPersonalProfile()).toBe(true);
    const listener = vi.fn();
    const stop = profiles.subscribeCustomerProfiles(listener);
    profiles.switchCustomerProfile(created.id);
    const snapshot = profiles.getCustomerProfiles();
    profiles.switchCustomerProfile(created.id);
    expect(profiles.getCustomerProfiles()).toBe(snapshot);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(profiles.machineAllowed("prod")).toBe(true);
    expect(() => profiles.requireMachineAllowed("new")).toThrow(profiles.ProfileMachineError);
    profiles.updateCustomerProfile(created.id, { ...customer, name: "Renamed", machineIds: [] });
    expect(profiles.activeCustomerProfile().name).toBe("Renamed");
    expect(profiles.machineAllowed("prod")).toBe(false);
    stop();
    profiles.deleteCustomerProfile(created.id);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(profiles.isPersonalProfile()).toBe(true);
    expect(profiles.machineAllowed("new")).toBe(true);
  });

  it("creates and activates in one publication and persists only the profile fields", async () => {
    const profiles = await import("./customerProfiles");
    const listener = vi.fn();
    profiles.subscribeCustomerProfiles(listener);
    const input = { ...customer, secret: "private", drafts: ["draft"] };
    const created = profiles.createCustomerProfile(input, { activate: true });
    expect(listener).toHaveBeenCalledOnce();
    expect(profiles.activeCustomerProfile()).toBe(created);
    const raw = String(storage.getItem(profiles.CUSTOMER_PROFILES_KEY));
    expect(JSON.parse(raw)).toEqual({ version: 1, activeId: created.id, profiles: [created] });
    expect(raw).not.toContain("private");
    expect(raw).not.toContain("draft");
    vi.resetModules();
    const reopened = await import("./customerProfiles");
    expect(reopened.activeCustomerProfile()).toEqual(created);
    expect(reopened.machineAllowed("new")).toBe(false);
  });

  it("rejects ambiguous names, invalid ids and changes to Personal", async () => {
    const profiles = await import("./customerProfiles");
    profiles.createCustomerProfile(customer);
    for (const name of ["", " ", "EMBASSY", "personal", "a".repeat(81)]) {
      expect(() => profiles.createCustomerProfile({ ...customer, name })).toThrow();
    }
    expect(() =>
      profiles.createCustomerProfile({ ...customer, name: "Test", machineIds: [""] }),
    ).toThrow();
    expect(() => profiles.updateCustomerProfile("personal", customer)).toThrow();
    expect(() => profiles.deleteCustomerProfile("personal")).toThrow();
    expect(() => profiles.switchCustomerProfile("missing")).toThrow();
    expect(profiles.getCustomerProfiles().profiles).toHaveLength(2);
  });

  it("does not publish a switch if persistence fails", async () => {
    const profiles = await import("./customerProfiles");
    const created = profiles.createCustomerProfile(customer, { activate: true });
    vi.spyOn(storage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const listener = vi.fn();
    profiles.subscribeCustomerProfiles(listener);
    expect(() => profiles.switchCustomerProfile("personal")).toThrow(/save profiles/);
    expect(listener).not.toHaveBeenCalled();
    expect(profiles.activeCustomerProfile()).toBe(created);
  });

  it("uses current disk data for cross-window changes, even for a delayed event", async () => {
    const profiles = await import("./customerProfiles");
    const created = profiles.createCustomerProfile(customer);
    const listener = vi.fn();
    profiles.subscribeCustomerProfiles(listener);
    storage.setItem(
      profiles.CUSTOMER_PROFILES_KEY,
      JSON.stringify({
        version: 1,
        activeId: created.id,
        profiles: [created],
      }),
    );
    const dispatch = (key: string | null) =>
      events.dispatchEvent(Object.assign(new Event("storage"), { key }));
    dispatch("different");
    expect(listener).not.toHaveBeenCalled();
    dispatch(profiles.CUSTOMER_PROFILES_KEY);
    expect(profiles.machineAllowed("new")).toBe(false);
    expect(profiles.activeCustomerProfile().id).toBe(created.id);
    storage.removeItem(profiles.CUSTOMER_PROFILES_KEY);
    dispatch(null);
    expect(profiles.isPersonalProfile()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it.each([
    "{",
    "null",
    '{"version":1,"activeId":"unknown","profiles":[]}',
    '{"version":1,"activeId":"customer-a","profiles":[{"id":"customer-a","name":"Remote","machineIds":null,"localProjectIds":[]}]}',
  ])("pauses excluded work on a damaged selection %s", async (raw) => {
    const profiles = await import("./customerProfiles");
    storage.setItem(profiles.CUSTOMER_PROFILES_KEY, raw);
    expect(profiles.getCustomerProfiles().damaged).toBe(true);
    expect(profiles.machineAllowed("new")).toBe(false);
    expect(() => profiles.createCustomerProfile(customer)).toThrow();
    expect(storage.getItem(profiles.CUSTOMER_PROFILES_KEY)).toBe(raw);
    profiles.switchCustomerProfile("personal");
    expect(profiles.isPersonalProfile()).toBe(true);
  });

  it("keeps a local creation with its owner across a delayed response", async () => {
    const profiles = await import("./customerProfiles");
    const first = profiles.createCustomerProfile(customer, { activate: true });
    const second = profiles.createCustomerProfile(
      { ...customer, name: "Beta", localProjectIds: [] },
      { activate: true },
    );
    profiles.includeCreatedLocalProject(first.id, "local");
    profiles.includeCreatedLocalProject(first.id, "local");
    expect(profiles.activeCustomerProfile()).toBe(second);
    profiles.switchCustomerProfile(first.id);
    expect(profiles.activeCustomerProfile().localProjectIds).toEqual(["tools", "local"]);
    profiles.deleteCustomerProfile(first.id);
    profiles.includeCreatedLocalProject(first.id, "gone");
    expect(profiles.getCustomerProfiles().profiles).toHaveLength(2);
  });

  it("discards the result of an access revoked during async work, including a switch back", async () => {
    const profiles = await import("./customerProfiles");
    const created = profiles.createCustomerProfile(customer);
    const pending = profiles.withMachineAccess("other", async () => {
      profiles.switchCustomerProfile(created.id);
      profiles.switchCustomerProfile("personal");
      return "hidden";
    });
    await expect(pending).rejects.toBeInstanceOf(profiles.ProfileMachineError);
    profiles.switchCustomerProfile(created.id);
    const run = vi.fn(async () => "ok");
    await expect(profiles.withMachineAccess(undefined, run)).rejects.toThrow(/Personal/);
    expect(run).not.toHaveBeenCalled();
    await expect(profiles.withMachineAccess("prod", run)).resolves.toBe("ok");
  });
});
