import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import {
  AuthOrchestrationOperateScope,
  GUEST_ROUTE_PREFIX,
  guestSessionCookieName,
} from "@tabs/contracts";
import { requireEnvironmentScope } from "../auth/http.ts";
import { GuestShareHttpService } from "./GuestShareHttpService.ts";

const NO_STORE = { "cache-control": "no-store" };
const jsonError = (status: number, message: string) =>
  HttpServerResponse.json({ message }, { status, headers: NO_STORE });
const params = (request: HttpServerRequest.HttpServerRequest) =>
  new URLSearchParams(request.url.split("?", 2)[1] ?? "");
const sessionFor = (request: HttpServerRequest.HttpServerRequest, shareId: string) =>
  request.cookies[guestSessionCookieName(shareId)] ?? "";

const createRoute = HttpRouter.add(
  "POST",
  `${GUEST_ROUTE_PREFIX}/shares`,
  Effect.gen(function* () {
    yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.option);
    if (
      body._tag === "None" ||
      typeof body.value !== "object" ||
      body.value === null ||
      !("threadId" in body.value) ||
      typeof body.value.threadId !== "string"
    )
      return yield* jsonError(400, "The request was not valid.");
    const shares = yield* GuestShareHttpService;
    return yield* shares.create(body.value.threadId).pipe(
      Effect.flatMap((result) => HttpServerResponse.json(result, { headers: NO_STORE })),
      Effect.catch(() => jsonError(503, "Guest sharing is unavailable.")),
    );
  }),
);

const redeemRoute = HttpRouter.add(
  "POST",
  `${GUEST_ROUTE_PREFIX}/redeem`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.option);
    if (
      body._tag === "None" ||
      typeof body.value !== "object" ||
      body.value === null ||
      !("credential" in body.value) ||
      !("name" in body.value) ||
      typeof body.value.credential !== "string" ||
      body.value.credential.length > 512 ||
      typeof body.value.name !== "string" ||
      body.value.name.trim().length === 0 ||
      body.value.name.length > 40
    )
      return yield* jsonError(400, "The request was not valid.");
    const shares = yield* GuestShareHttpService;
    return yield* shares.redeem(body.value.credential, body.value.name).pipe(
      Effect.flatMap(({ shareId, token }) =>
        HttpServerResponse.empty({ status: 204, headers: NO_STORE }).pipe(
          HttpServerResponse.setCookie(guestSessionCookieName(shareId), token, {
            httpOnly: true,
            secure: true,
            sameSite: "strict",
            path: GUEST_ROUTE_PREFIX,
            maxAge: 60 * 60 * 24,
          }),
        ),
      ),
      Effect.catch(() => jsonError(403, "This guest link is no longer active.")),
    );
  }),
);

const sessionRoute = HttpRouter.add(
  "GET",
  `${GUEST_ROUTE_PREFIX}/session`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const shareId = params(request).get("share");
    if (!shareId) return yield* jsonError(400, "The request was not valid.");
    const shares = yield* GuestShareHttpService;
    return yield* shares.read(shareId, sessionFor(request, shareId)).pipe(
      Effect.as(HttpServerResponse.empty({ status: 204, headers: NO_STORE })),
      Effect.catch(() => jsonError(403, "This guest session is no longer active.")),
    );
  }),
);

const readRoute = HttpRouter.add(
  "GET",
  `${GUEST_ROUTE_PREFIX}/share`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const shareId = params(request).get("share");
    if (!shareId) return yield* jsonError(400, "The request was not valid.");
    const shares = yield* GuestShareHttpService;
    return yield* shares.read(shareId, sessionFor(request, shareId)).pipe(
      Effect.flatMap((view) => HttpServerResponse.json(view, { headers: NO_STORE })),
      Effect.catch(() => jsonError(403, "This guest session is no longer active.")),
    );
  }),
);

const submitRoute = HttpRouter.add(
  "POST",
  `${GUEST_ROUTE_PREFIX}/messages`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const shareId = params(request).get("share");
    if (!shareId) return yield* jsonError(400, "The request was not valid.");
    const body = yield* request.json.pipe(Effect.option);
    if (
      body._tag === "None" ||
      typeof body.value !== "object" ||
      body.value === null ||
      !("shareId" in body.value) ||
      !("text" in body.value) ||
      body.value.shareId !== shareId ||
      typeof body.value.text !== "string" ||
      body.value.text.length > 4_000
    )
      return yield* jsonError(400, "The request was not valid.");
    const shares = yield* GuestShareHttpService;
    return yield* shares.submit(shareId, sessionFor(request, shareId), body.value.text).pipe(
      Effect.as(HttpServerResponse.empty({ status: 204, headers: NO_STORE })),
      Effect.catch(() => jsonError(403, "This guest session is no longer active.")),
    );
  }),
);

const resolveRoute = HttpRouter.add(
  "POST",
  `${GUEST_ROUTE_PREFIX}/resolve`,
  Effect.gen(function* () {
    yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.option);
    if (
      body._tag === "None" ||
      typeof body.value !== "object" ||
      body.value === null ||
      !("threadId" in body.value) ||
      !("messageId" in body.value) ||
      !("accept" in body.value) ||
      typeof body.value.threadId !== "string" ||
      typeof body.value.messageId !== "string" ||
      typeof body.value.accept !== "boolean"
    )
      return yield* jsonError(400, "The request was not valid.");
    const shares = yield* GuestShareHttpService;
    return yield* shares.resolve(body.value.threadId, body.value.messageId, body.value.accept).pipe(
      Effect.as(HttpServerResponse.empty({ status: 204, headers: NO_STORE })),
      Effect.catch(() => jsonError(409, "The guest message is no longer pending.")),
    );
  }),
);

const closeRoute = HttpRouter.add(
  "POST",
  `${GUEST_ROUTE_PREFIX}/close`,
  Effect.gen(function* () {
    yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.option);
    if (
      body._tag === "None" ||
      typeof body.value !== "object" ||
      body.value === null ||
      !("threadId" in body.value) ||
      typeof body.value.threadId !== "string"
    )
      return yield* jsonError(400, "The request was not valid.");
    const shares = yield* GuestShareHttpService;
    return yield* shares.close(body.value.threadId).pipe(
      Effect.as(HttpServerResponse.empty({ status: 204, headers: NO_STORE })),
      Effect.catch(() => jsonError(409, "The guest link could not be closed.")),
    );
  }),
);

export const layer = Layer.mergeAll(
  createRoute,
  redeemRoute,
  sessionRoute,
  readRoute,
  submitRoute,
  resolveRoute,
  closeRoute,
);
