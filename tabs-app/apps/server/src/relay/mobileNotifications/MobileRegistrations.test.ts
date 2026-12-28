import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@tabs/contracts";
import type {
  RelayAgentActivityAggregateRow,
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayClientDeviceRecord,
  RelayDeviceRegistrationRequest,
  RelayLiveActivityRegistrationRequest,
} from "@tabs/contracts/relay";

import {
  attentionTransitionRows,
  shouldAlertForActivity,
  terminalTransitionRows,
} from "./agentActivityAlerts.ts";

import { LiveActivityDeviceNotRegisteredError } from "./LiveActivities.ts";
import { makeMobileRegistrations } from "./MobileRegistrations.ts";

const userId = "user-1";

const registration = (
  overrides: Partial<RelayDeviceRegistrationRequest> = {},
): RelayDeviceRegistrationRequest => ({
  deviceId: "device-1",
  label: "iPhone",
  platform: "ios",
  iosMajorVersion: 18,
  preferences: {
    liveActivitiesEnabled: true,
    notificationsEnabled: true,
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: true,
    notifyOnFailure: true,
  },
  ...overrides,
});

const liveActivityRegistration = (
  overrides: Partial<RelayLiveActivityRegistrationRequest> = {},
) => ({
  deviceId: "device-1",
  activityPushToken: "activity-token",
  ...overrides,
});

const activityState = (
  overrides: Partial<RelayAgentActivityState> = {},
): RelayAgentActivityState => ({
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
  projectTitle: "Project",
  threadTitle: "Thread",
  phase: "running",
  headline: "Working",
  modelTitle: "Model",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deepLink: "/threads/env-1/thread-1",
  ...overrides,
});

describe("mobile registrations", () => {
  it("registers a device and lists it with notification preference enabled only when a push token exists", () => {
    const registrations = makeMobileRegistrations();
    registrations.registerDevice({ userId, registration: registration() });
    const devices: RelayClientDeviceRecord[] = registrations.listDevices(userId);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.deviceId).toBe("device-1");
    expect(devices[0]?.notifications.enabled).toBe(false);

    registrations.registerDevice({
      userId,
      registration: registration({ pushToken: "push-token" }),
    });
    const withToken = registrations.listDevices(userId);
    expect(withToken[0]?.notifications.enabled).toBe(true);
  });

  it("claims a push token for the new device and clears it from the previous owner", () => {
    const registrations = makeMobileRegistrations();
    registrations.registerDevice({
      userId,
      registration: registration({ deviceId: "device-1", pushToken: "push-token" }),
    });
    registrations.registerDevice({
      userId,
      registration: registration({ deviceId: "device-2", pushToken: "push-token" }),
    });
    const devices = registrations.listDevices(userId);
    expect(devices.map((device) => device.deviceId)).toEqual(["device-1", "device-2"]);
    // The previous owner keeps its row but loses the claimed token.
    expect(devices[0]?.notifications.enabled).toBe(false);
    expect(devices[1]?.notifications.enabled).toBe(true);
  });

  it("preserves push token routing fields when a device re-registers without them", () => {
    const registrations = makeMobileRegistrations();
    registrations.registerDevice({
      userId,
      registration: registration({ pushToken: "push-token" }),
    });
    registrations.registerDevice({
      userId,
      registration: registration({ label: "iPhone 2" }),
    });
    const devices = registrations.listDevices(userId);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.label).toBe("iPhone 2");
    expect(devices[0]?.notifications.enabled).toBe(true);
  });

  it("rejects a registration payload that violates the contract schema", () => {
    const registrations = makeMobileRegistrations();
    expect(() =>
      registrations.registerDevice({
        userId,
        registration: registration({ iosMajorVersion: 12 }),
      }),
    ).toThrow();
  });

  it("rejects a live activity registration for an unknown device", () => {
    const registrations = makeMobileRegistrations();
    expect(() =>
      registrations.registerLiveActivity({
        userId,
        registration: liveActivityRegistration(),
      }),
    ).toThrow(LiveActivityDeviceNotRegisteredError);
  });

  it("registers a live activity for a known device and unregisters the device without it", () => {
    const registrations = makeMobileRegistrations();
    registrations.registerDevice({ userId, registration: registration() });
    registrations.registerLiveActivity({
      userId,
      registration: liveActivityRegistration(),
    });
    expect(registrations.hasLiveActivity(userId, "device-1")).toBe(true);
    registrations.unregisterDevice({ userId, deviceId: "device-1" });
    expect(registrations.hasLiveActivity(userId, "device-1")).toBe(false);
    expect(() =>
      registrations.registerLiveActivity({
        userId,
        registration: liveActivityRegistration(),
      }),
    ).toThrow(LiveActivityDeviceNotRegisteredError);
    expect(registrations.listDevices(userId)).toEqual([]);
  });

  it("builds the agent activity aggregate from the host states", () => {
    const registrations = makeMobileRegistrations();
    const aggregate: RelayAgentActivityAggregateState | null =
      registrations.getAgentActivitySnapshot({
        activeStates: [activityState()],
        terminalState: null,
        nowMs: Date.parse("2026-12-01T01:00:00.000Z"),
      });
    expect(aggregate).not.toBeNull();
    expect(aggregate?.activeCount).toBe(1);
    expect(aggregate?.activities[0]?.status).toBe("Working");
    expect(aggregate?.subtitle).toBe("Agent work in progress");

    const terminal = registrations.getAgentActivitySnapshot({
      activeStates: [],
      terminalState: activityState({
        phase: "completed",
        headline: "Done",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
      nowMs: Date.parse("2026-12-01T01:00:00.000Z"),
    });
    expect(terminal?.activeCount).toBe(0);
    expect(terminal?.subtitle).toBe("Agent work completed");
  });
});

const aggregateRow = (
  overrides: Partial<RelayAgentActivityAggregateRow> = {},
): RelayAgentActivityAggregateRow => ({
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
  projectTitle: "Project",
  threadTitle: "Thread",
  modelTitle: "Model",
  phase: "running",
  status: "Working",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deepLink: "/threads/env-1/thread-1",
  ...overrides,
});

const aggregate = (
  rows: ReadonlyArray<RelayAgentActivityAggregateRow>,
): RelayAgentActivityAggregateState => ({
  title: "Tabs",
  subtitle: "Agent work in progress",
  activeCount: rows.length,
  updatedAt: rows[0]?.updatedAt ?? "2026-12-01T00:00:00.000Z",
  activities: rows,
});

const preferences = {
  liveActivitiesEnabled: true,
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
};

describe("agent activity alert policy", () => {
  it("only reports aggregate rows that newly entered an attention phase", () => {
    const previous = aggregate([aggregateRow()]);
    const next = aggregate([
      aggregateRow({
        phase: "waiting_for_approval",
        status: "Approval",
        updatedAt: "2026-12-01T00:01:00.000Z",
      }),
    ]);
    expect(
      attentionTransitionRows({ previousAggregate: previous, nextAggregate: next, preferences }),
    ).toEqual([next.activities[0]]);
  });

  it("filters terminal transitions by the device notification preferences", () => {
    const previous = aggregate([aggregateRow({ phase: "running" })]);
    const next = aggregate([
      aggregateRow({ phase: "completed", status: "Done", updatedAt: "2026-12-01T00:01:00.000Z" }),
    ]);
    const rows = terminalTransitionRows({
      previousAggregate: previous,
      nextAggregate: next,
      preferences,
      nowMs: Date.parse("2026-12-01T00:02:00.000Z"),
    });
    expect(rows).toHaveLength(1);

    const disabled = terminalTransitionRows({
      previousAggregate: previous,
      nextAggregate: next,
      preferences: { ...preferences, notifyOnCompletion: false },
      nowMs: Date.parse("2026-12-01T00:02:00.000Z"),
    });
    expect(disabled).toEqual([]);
  });

  it("decides single-activity alerts by the row phase and freshness", () => {
    expect(
      shouldAlertForActivity({
        phase: "waiting_for_approval",
        updatedAt: "2026-12-01T00:01:00.000Z",
        preferences,
        nowMs: Date.parse("2026-12-01T00:02:00.000Z"),
      }),
    ).toBe(true);
    expect(
      shouldAlertForActivity({
        phase: "completed",
        updatedAt: "2026-12-01T00:01:00.000Z",
        preferences: { ...preferences, notifyOnCompletion: false },
        nowMs: Date.parse("2026-12-01T00:02:00.000Z"),
      }),
    ).toBe(false);
  });
});
