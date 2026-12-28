import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayClientDeviceRecord,
  RelayDeviceRegistrationRequest,
  RelayLiveActivityRegistrationRequest,
} from "@tabs/contracts/relay";
import {
  LiveActivityDeviceNotRegisteredError,
  makeLiveActivityRegistry,
} from "./LiveActivities.ts";
import { makeDeviceRegistry } from "./Devices.ts";
import { makeAggregateState } from "./agentActivityAggregate.ts";

// Composition of the device and live activity registries, matching T3's
// MobileRegistrations service: device registration, live activity
// registration (device must exist), unregistration (revoke) and the agent
// activity snapshot for a user.

export interface MobileRegistrations {
  readonly registerDevice: (input: {
    readonly userId: string;
    readonly registration: RelayDeviceRegistrationRequest;
  }) => void;
  readonly registerLiveActivity: (input: {
    readonly userId: string;
    readonly registration: RelayLiveActivityRegistrationRequest;
  }) => void;
  readonly unregisterDevice: (input: {
    readonly userId: string;
    readonly deviceId: string;
  }) => void;
  readonly listDevices: (userId: string) => RelayClientDeviceRecord[];
  readonly hasLiveActivity: (userId: string, deviceId: string) => boolean;
  readonly getAgentActivitySnapshot: (input: {
    readonly activeStates: ReadonlyArray<RelayAgentActivityState>;
    readonly terminalState: RelayAgentActivityState | null;
    readonly nowMs: number;
  }) => RelayAgentActivityAggregateState | null;
}

export function makeMobileRegistrations(): MobileRegistrations {
  const devices = makeDeviceRegistry();
  const liveActivities = makeLiveActivityRegistry();

  return {
    registerDevice: (input) => {
      devices.registerDevice(input);
    },
    registerLiveActivity: (input) => {
      if (!devices.hasDevice(input.userId, input.registration.deviceId)) {
        throw new LiveActivityDeviceNotRegisteredError(input.registration.deviceId);
      }
      liveActivities.register(input);
    },
    unregisterDevice: (input) => {
      // Revoke removes the live activity card first, then the device row.
      liveActivities.removeForDevice(input);
      devices.unregisterDevice(input);
    },
    listDevices: (userId) => devices.listDevicesForUser(userId),
    hasLiveActivity: (userId, deviceId) => liveActivities.hasLiveActivity(userId, deviceId),
    getAgentActivitySnapshot: (input) => makeAggregateState(input),
  };
}
