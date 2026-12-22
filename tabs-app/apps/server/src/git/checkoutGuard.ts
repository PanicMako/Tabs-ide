import * as Effect from "effect/Effect";
import { guardCheckout, type CheckoutGit } from "./checkoutLease.ts";
import { assertCheckoutIdle } from "./sharedCheckoutGuard.ts";

// Capture services at RPC construction, but read activity only after waiting
// for any in-flight branch mutation or turn startup to finish.
export const makeCheckoutGuard = (git: CheckoutGit) =>
  Effect.context<Effect.Services<ReturnType<typeof assertCheckoutIdle>>>().pipe(
    Effect.map(
      (services) => (operation: string) =>
        guardCheckout(git, (cwd) =>
          assertCheckoutIdle(operation, cwd).pipe(Effect.provide(services)),
        ),
    ),
  );
