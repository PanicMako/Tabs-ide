import * as Schema from "effect/Schema";
import {
  RelayClientDeviceRecord,
  RelayDeviceRegistrationRequest,
  type RelayAgentAwarenessPreferences,
} from "@tabs/contracts/relay";

// Ported from T3's infra/relay/src/agentActivity/Devices.ts (registration,
// push-token claiming, unregistration and listing). Tabs contract schemas own
// the request validation, so no separate trust checks are needed here.

interface StoredDevice {
  readonly deviceId: string;
  readonly label: string;
  readonly platform: "ios";
  readonly iosMajorVersion: number | null;
  readonly appVersion: string | null;
  bundleId: string | null;
  apsEnvironment: "sandbox" | "production" | null;
  pushToken: string | null;
  pushToStartToken: string | null;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly createdAt: string;
  updatedAt: string;
}

export function makeDeviceRegistry() {
  const devicesByUser = new Map<string, Map<string, StoredDevice>>();

  const registerDevice = (input: {
    readonly userId: string;
    readonly registration: RelayDeviceRegistrationRequest;
  }): void => {
    const registration = Schema.decodeSync(RelayDeviceRegistrationRequest)(input.registration);
    const userDevices = devicesByUser.get(input.userId) ?? new Map<string, StoredDevice>();
    // A push token can only be owned by one device; claiming it for this device
    // clears it from the device that previously owned it.
    if (registration.pushToken !== undefined) {
      for (const device of userDevices.values()) {
        if (
          device.deviceId !== registration.deviceId &&
          device.pushToken === registration.pushToken
        ) {
          device.pushToken = null;
        }
      }
    }
    if (registration.pushToStartToken !== undefined) {
      for (const device of userDevices.values()) {
        if (
          device.deviceId !== registration.deviceId &&
          device.pushToStartToken === registration.pushToStartToken
        ) {
          device.pushToStartToken = null;
        }
      }
    }
    const now = new Date().toISOString();
    const existing = userDevices.get(registration.deviceId);
    // Older builds preserve routing fields the new registration omits.
    const device: StoredDevice = existing
      ? {
          ...existing,
          label: registration.label,
          iosMajorVersion: registration.iosMajorVersion ?? null,
          appVersion: registration.appVersion ?? null,
          pushToken: registration.pushToken ?? existing.pushToken,
          pushToStartToken: registration.pushToStartToken ?? existing.pushToStartToken,
          preferences: registration.preferences,
          updatedAt: now,
        }
      : {
          deviceId: registration.deviceId,
          label: registration.label,
          platform: registration.platform,
          iosMajorVersion: registration.iosMajorVersion ?? null,
          appVersion: registration.appVersion ?? null,
          bundleId: registration.bundleId ?? null,
          apsEnvironment: registration.apsEnvironment ?? null,
          pushToken: registration.pushToken ?? null,
          pushToStartToken: registration.pushToStartToken ?? null,
          preferences: registration.preferences,
          createdAt: now,
          updatedAt: now,
        };
    if (registration.bundleId !== undefined) {
      device.bundleId = registration.bundleId;
    }
    if (registration.apsEnvironment !== undefined) {
      device.apsEnvironment = registration.apsEnvironment;
    }
    userDevices.set(registration.deviceId, device);
    devicesByUser.set(input.userId, userDevices);
  };

  const unregisterDevice = (input: {
    readonly userId: string;
    readonly deviceId: string;
  }): void => {
    devicesByUser.get(input.userId)?.delete(input.deviceId);
  };

  const hasDevice = (userId: string, deviceId: string): boolean =>
    devicesByUser.get(userId)?.has(deviceId) ?? false;

  const listDevicesForUser = (userId: string): RelayClientDeviceRecord[] => {
    const userDevices = devicesByUser.get(userId);
    if (userDevices === undefined) return [];
    const records: RelayClientDeviceRecord[] = [];
    for (const device of userDevices.values()) {
      // The client record requires an iOS major version.
      if (device.iosMajorVersion === null) continue;
      records.push({
        deviceId: device.deviceId,
        label: device.label,
        platform: device.platform,
        iosMajorVersion: device.iosMajorVersion,
        appVersion: device.appVersion,
        notifications: {
          // Clients keep the preference on while the device has no token; nothing is delivered then.
          enabled: device.preferences.notificationsEnabled && device.pushToken !== null,
          notifyOnApproval: device.preferences.notifyOnApproval,
          notifyOnInput: device.preferences.notifyOnInput,
          notifyOnCompletion: device.preferences.notifyOnCompletion,
          notifyOnFailure: device.preferences.notifyOnFailure,
        },
        liveActivities: {
          enabled: device.preferences.liveActivitiesEnabled,
        },
        updatedAt: device.updatedAt,
      });
    }
    return records;
  };

  return {
    registerDevice,
    unregisterDevice,
    hasDevice,
    listDevicesForUser,
  };
}
