import { createRequire } from "node:module";

import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class CheckoutCloneError extends Schema.TaggedError<CheckoutCloneError>()(
  "CheckoutCloneError",
  {
    source: Schema.String,
    destination: Schema.String,
    errno: Schema.optionalKey(Schema.Number),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

type CloneCheckout = (
  source: string,
  destination: string,
) => Effect.Effect<void, CheckoutCloneError>;

export const CheckoutCloner = Context.Reference<CloneCheckout | undefined>(
  "tabs/vcs/CheckoutCloner",
  { defaultValue: () => undefined },
);

const requireForFfi = createRequire(import.meta.url);

function openClonefile() {
  const { DataType, load, open } = requireForFfi("ffi-rs") as typeof import("ffi-rs");
  open({ library: "tabs-checkout-libsystem", path: "/usr/lib/libSystem.B.dylib" });
  return (source: string, destination: string) =>
    load({
      library: "tabs-checkout-libsystem",
      funcName: "clonefile",
      retType: DataType.I32,
      paramsType: [DataType.String, DataType.String, DataType.I32],
      // CLONE_NOFOLLOW copies symlinks as links. The destination must be absent.
      paramsValue: [source, destination, 0x0001],
      errno: true,
      runInNewThread: true,
    });
}

let clonefile: ReturnType<typeof openClonefile> | undefined;

/** macOS clonefile(2) is clone-only, unlike the system cp -c command. */
export const makeCheckoutCloner = Effect.gen(function* () {
  const override = yield* CheckoutCloner;
  if (override !== undefined) return override;
  if ((yield* HostProcessPlatform) !== "darwin") return undefined;

  const nativeClone = yield* Effect.cached(Effect.try(() => (clonefile ??= openClonefile())));
  return (source: string, destination: string) =>
    Effect.gen(function* () {
      const args = { source, destination };
      const clone = yield* nativeClone.pipe(
        Effect.mapError((cause) => new CheckoutCloneError({ ...args, cause })),
      );
      const result = yield* Effect.tryPromise({
        try: () => clone(source, destination),
        catch: (cause) => new CheckoutCloneError({ ...args, cause }),
      });
      if (typeof result !== "object" || result.value !== 0) {
        return yield* new CheckoutCloneError({
          ...args,
          ...(typeof result === "object" ? { errno: result.errnoCode } : {}),
        });
      }
    }).pipe(
      // The native call can still be writing when an awaiting fiber is interrupted.
      Effect.uninterruptible,
    );
});
