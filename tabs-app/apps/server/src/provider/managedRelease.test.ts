import { expect, it } from "vite-plus/test";
import { selectManagedRelease } from "./managedRelease.ts";

const pin = { version: "1.8.0", source: "pin" };
const latest = { version: "1.10.0", source: "latest" };

it("installs only the known platform pin on first setup", () => {
  expect(selectManagedRelease(null, pin, latest)).toBe(pin);
  expect(selectManagedRelease(null, null, latest)).toBeNull();
});

it("selects the newest eligible release and never moves a stable version backwards", () => {
  expect(selectManagedRelease("1.0.0", pin, latest)).toBe(latest);
  expect(selectManagedRelease("1.0.0", latest, pin)).toBe(latest);
  expect(selectManagedRelease("1.10.0-alpha.1", pin, latest)).toBe(latest);
  expect(selectManagedRelease("v1.10.0", pin, latest)).toBeNull();
  expect(selectManagedRelease("2.0.0", pin, latest)).toBeNull();
});
