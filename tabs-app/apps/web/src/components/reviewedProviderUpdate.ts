import type { ServerConfig, ServerProvider } from "@tabs/contracts";
import type { ProviderSetupBinding } from "./settings/providerSetupConnection";
import { buildProviderUpdateItems, type ProviderUpdateItem } from "./updateEverything.logic";

// Only display errors we wrote. RPC failures and installer output can contain
// credentials, local paths and commands from a different machine.
class ReviewedUpdateError extends Error {}

function sameRelease(driver: string, installed: string | null, offered: string): boolean {
  // The managed Antigravity executable reports an agy_acp_server_ tag. Keep
  // all build and prerelease identifiers intact, as the server does.
  const normalize = (version: string) =>
    version.replace(driver === "antigravity" ? /^(?:agy_acp_server_|v)(?=\d)/u : /^v(?=\d)/u, "");
  return !!installed && normalize(installed) === normalize(offered);
}

function selectedAccount(
  providers: readonly ServerProvider[],
  item: ProviderUpdateItem,
  instanceId = item.instanceId,
) {
  const matches = providers.filter((provider) => provider.instanceId === instanceId);
  const provider = matches[0];
  return matches.length === 1 &&
    provider?.driver === item.driver &&
    provider.enabled &&
    provider.installed &&
    provider.availability !== "unavailable"
    ? provider
    : null;
}

function stillOffered(config: ServerConfig, item: ProviderUpdateItem) {
  if (config.environment.environmentId !== item.environmentId) return false;
  const provider = selectedAccount(config.providers, item);
  if (!provider || !item.from || !sameRelease(item.driver, provider.version, item.from))
    return false;
  const live = buildProviderUpdateItems([config]).find(
    (row) => row.instanceId === item.instanceId && row.driver === item.driver,
  );
  // Linking an account or replacing one under the same ID invalidates a shared review.
  return (
    live?.canUpdate === true &&
    live.environmentId === item.environmentId &&
    live.installationId === item.installationId &&
    live.accountVersion === item.accountVersion &&
    live.from === item.from &&
    live.to === item.to &&
    live.accountCount === item.accountCount &&
    live.instanceIds.length === item.instanceIds.length &&
    live.instanceIds.every(
      (id) =>
        item.instanceIds.includes(id) && live.accountVersions?.[id] === item.accountVersions?.[id],
    )
  );
}

/** Apply just the reviewed offer. Neither the row key nor a machine label is a routing token. */
export async function runReviewedProviderUpdate(
  item: ProviderUpdateItem,
  binding: ProviderSetupBinding | null,
): Promise<void> {
  const { installationId, accountVersion, accountVersions, instanceId, driver, to } = item;
  if (
    !item.canUpdate ||
    !installationId ||
    !accountVersion ||
    !item.from ||
    !to ||
    sameRelease(driver, item.from, to)
  ) {
    throw new ReviewedUpdateError("This update needs a new review or a manual installation.");
  }
  const connectionError = "The connection changed. Reconnect and check for updates again.";
  if (!binding || binding.id !== item.environmentId) throw new ReviewedUpdateError(connectionError);

  let disconnected = false;
  let unsubscribe: (() => void) | undefined;
  const lost = new Promise<null>((resolve) => {
    unsubscribe = binding.onDisconnect?.(() => {
      disconnected = true;
      resolve(null);
    });
  });
  const requireCurrent = () => {
    if (disconnected || !binding.current()) throw new ReviewedUpdateError(connectionError);
  };
  let sent = false;
  try {
    requireCurrent();
    const live = await Promise.race([binding.read(), lost]);
    requireCurrent();
    if (!live || !stillOffered(live, item)) {
      throw new ReviewedUpdateError(
        "The account, installation or release changed. Review updates again.",
      );
    }
    const server = binding.server();
    requireCurrent();
    sent = true;
    const result = await Promise.race([
      server.updateProvider({
        provider: driver,
        instanceId,
        expected: {
          installationId,
          accountVersion,
          ...(accountVersions ? { accountVersions } : {}),
          latestVersion: to,
        },
      }),
      lost,
    ]);
    // The response contains providers only. Its machine identity comes from
    // the exact authenticated connection that sent the request.
    requireCurrent();
    const active = result && selectedAccount(result.providers, item);
    const status = active?.updateState?.status;
    if (status === "failed") {
      throw new ReviewedUpdateError("The update failed. Check provider settings on this machine.");
    }
    if (status === "unchanged") {
      throw new ReviewedUpdateError("The provider still needs an update. Check its installation.");
    }
    if (status !== "succeeded" || !active || !sameRelease(driver, active.version, to)) {
      throw new ReviewedUpdateError(
        "This machine did not confirm the requested version is active.",
      );
    }
    // Accounts sharing this installation were reviewed together, so each one must come back working.
    const everyAccountWorks = item.instanceIds.every((id) => {
      const account = selectedAccount(result.providers, item, id);
      return (
        !!account &&
        sameRelease(driver, account.version, to) &&
        !(account.status === "error" && account.auth.status !== "unauthenticated")
      );
    });
    if (!everyAccountWorks) {
      throw new ReviewedUpdateError(
        "The update did not reach every account sharing this installation. Check provider settings.",
      );
    }
  } catch (error) {
    if (error instanceof ReviewedUpdateError) throw error;
    throw new ReviewedUpdateError(
      sent
        ? "Could not confirm the update. Check the installed version before trying again."
        : "Could not verify this account. Check access to the machine and review updates again.",
    );
  } finally {
    unsubscribe?.();
  }
}
