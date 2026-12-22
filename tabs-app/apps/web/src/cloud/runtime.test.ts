import { setManagedRelaySession } from "@tabs/client-runtime/relay";
import { EnvironmentId } from "@tabs/contracts";
import * as Option from "effect/Option";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  createCustomerProfile,
  deleteCustomerProfile,
  ProfileMachineError,
  switchCustomerProfile,
} from "../connection/customerProfiles";
import { appAtomRegistry } from "../state/atomRegistry";

const allowed = EnvironmentId.make("customer-machine");
const excluded = EnvironmentId.make("personal-machine");
const readClerkToken = vi.fn(async () => "session-token");
let profileId: string;
let runtime: typeof import("./runtime");

beforeEach(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    location: { protocol: "https:" },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  vi.stubGlobal("navigator", { userAgent: "browser", platform: "MacIntel", maxTouchPoints: 0 });
  runtime = await import("./runtime");
  readClerkToken.mockClear();
  setManagedRelaySession(appAtomRegistry, { accountId: "account", readClerkToken });
  profileId = createCustomerProfile({
    name: "Customer",
    machineIds: [allowed],
    localProjectIds: [],
  }).id;
});

afterEach(() => {
  switchCustomerProfile("personal");
  deleteCustomerProfile(profileId);
  setManagedRelaySession(appAtomRegistry, null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("only requests status for relay machines available in the active profile", async () => {
  switchCustomerProfile(profileId);
  const run = vi
    .spyOn(runtime.managedRelayRuntime, "runPromise")
    .mockResolvedValueOnce([{ environmentId: excluded }, { environmentId: allowed }])
    .mockResolvedValueOnce(Option.some({ connected: true }));
  expect(await runtime.listManagedRelayEnvironments()).toEqual([
    { environment: { environmentId: allowed }, status: { connected: true } },
  ]);
  expect(run).toHaveBeenCalledTimes(2);
});

it("rejects excluded relay authorization and unlink before reading a session token", async () => {
  switchCustomerProfile(profileId);
  const run = vi.spyOn(runtime.managedRelayRuntime, "runPromise");
  await expect(runtime.resolveRelayConnectionSocketUrl(excluded)).rejects.toBeInstanceOf(
    ProfileMachineError,
  );
  await expect(runtime.deregisterManagedRelayEnvironment(excluded)).rejects.toBeInstanceOf(
    ProfileMachineError,
  );
  expect(readClerkToken).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it("aborts in-flight status requests and discards rows excluded during a refresh", async () => {
  let finish!: () => void;
  const run = vi
    .spyOn(runtime.managedRelayRuntime, "runPromise")
    .mockResolvedValueOnce([{ environmentId: excluded }])
    .mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
  const listing = runtime.listManagedRelayEnvironments();
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  switchCustomerProfile(profileId);
  expect(run.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  finish();
  expect(await listing).toEqual([]);
});

it("never returns a late relay ticket after a switch away and back", async () => {
  let finish!: (url: string) => void;
  const run = vi.spyOn(runtime.managedRelayRuntime, "runPromise").mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve;
    }),
  );
  const pending = runtime.resolveRelayConnectionSocketUrl(excluded);
  switchCustomerProfile(profileId);
  switchCustomerProfile("personal");
  expect(run.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  finish("wss://relay.example/late-ticket");
  await expect(pending).rejects.toBeInstanceOf(ProfileMachineError);
});
