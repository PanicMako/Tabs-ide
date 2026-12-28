import * as Schema from "effect/Schema";
import { RelayLiveActivityRegistrationRequest } from "@tabs/contracts/relay";

// Ported from T3's infra/relay/src/agentActivity/LiveActivities.ts (registration
// and per-device removal). Device existence is enforced by the caller, which
// owns the device registry.

export class LiveActivityDeviceNotRegisteredError extends Error {
  readonly deviceId: string;
  constructor(deviceId: string) {
    super(`Device ${deviceId} is not registered.`);
    this.name = "LiveActivityDeviceNotRegisteredError";
    this.deviceId = deviceId;
  }
}

interface StoredLiveActivity {
  readonly deviceId: string;
  readonly activityPushToken: string;
  readonly userId: string;
  readonly updatedAt: string;
}

export function makeLiveActivityRegistry() {
  const activitiesByDevice = new Map<string, StoredLiveActivity>();

  const register = (input: {
    readonly userId: string;
    readonly registration: RelayLiveActivityRegistrationRequest;
  }): void => {
    const registration = Schema.decodeSync(RelayLiveActivityRegistrationRequest)(
      input.registration,
    );
    const key = `${input.userId}/${registration.deviceId}`;
    const now = new Date().toISOString();
    activitiesByDevice.set(key, {
      deviceId: registration.deviceId,
      activityPushToken: registration.activityPushToken,
      userId: input.userId,
      updatedAt: now,
    });
  };

  const removeForDevice = (input: { readonly userId: string; readonly deviceId: string }): void => {
    activitiesByDevice.delete(`${input.userId}/${input.deviceId}`);
  };

  const hasLiveActivity = (userId: string, deviceId: string): boolean =>
    activitiesByDevice.has(`${userId}/${deviceId}`);

  return {
    register,
    removeForDevice,
    hasLiveActivity,
  };
}
