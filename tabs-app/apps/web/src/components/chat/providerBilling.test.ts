import { EnvironmentId } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { confirmProviderBilling } from "./providerBilling";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("remembers billing approval only for the same machine, instance and credential source", async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const left = EnvironmentId.make("left");
  const right = EnvironmentId.make("right");
  const account = makeTestServerProvider({
    auth: { status: "authenticated", credentialSource: "api_key" },
  });
  expect(await confirmProviderBilling(left, account, confirm)).toBe(false);
  expect(await confirmProviderBilling(left, account, confirm)).toBe(true);
  expect(await confirmProviderBilling(left, account, confirm)).toBe(true);
  expect(confirm).toHaveBeenCalledTimes(2);
  await confirmProviderBilling(right, account, confirm);
  await confirmProviderBilling(
    left,
    makeTestServerProvider({ instanceId: "work", auth: account.auth }),
    confirm,
  );
  await confirmProviderBilling(
    left,
    { ...account, auth: { ...account.auth, credentialSource: "byok" } },
    confirm,
  );
  await confirmProviderBilling(left, makeTestServerProvider(), confirm);
  expect(confirm).toHaveBeenCalledTimes(5);
});
