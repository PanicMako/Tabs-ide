import {
  GUEST_ROUTE_PREFIX,
  GuestShareCreateResult,
  GuestShareCreateInput,
  GuestRedeemRequest,
  GuestSubmitRequest,
  type GuestShareId,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";

export class GuestShareClientError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
  ) {
    super(reason);
    this.name = "GuestShareClientError";
  }
}

type GuestShareFetch = typeof fetch;

export interface GuestShareSnapshot {
  readonly title: string;
  readonly guestName: string;
  readonly expiresAt: string;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly text: string;
    readonly status: "pending" | "sent" | "dismissed";
    readonly submittedAt: string;
  }>;
  readonly transcript: ReadonlyArray<{
    readonly id: string;
    readonly role: "guest" | "owner" | "assistant";
    readonly text: string;
  }>;
  readonly model: { readonly name: string; readonly shortName?: string };
}

async function request(fetcher: GuestShareFetch, input: RequestInfo | URL, init: RequestInit) {
  const response = await fetcher(input, {
    ...init,
    credentials: "include",
    cache: "no-store",
  });
  if (response.ok) return;
  let reason = "Guest request failed.";
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "message" in body &&
      typeof body.message === "string"
    ) {
      reason = body.message;
    }
  } catch {
    // Keep the stable local message when the server response isn't JSON.
  }
  throw new GuestShareClientError(response.status, reason);
}

export async function createGuestShare(
  requestBody: typeof GuestShareCreateInput.Type,
  fetcher: GuestShareFetch = fetch,
): Promise<typeof GuestShareCreateResult.Type> {
  const response = await fetcher(`${GUEST_ROUTE_PREFIX}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    let reason = "Could not create a guest link.";
    try {
      const body: unknown = await response.json();
      if (
        typeof body === "object" &&
        body !== null &&
        "message" in body &&
        typeof body.message === "string"
      )
        reason = body.message;
    } catch {}
    throw new GuestShareClientError(response.status, reason);
  }
  const result = Schema.decodeUnknownSync(Schema.toCodecJson(GuestShareCreateResult))(
    await response.json(),
  );
  return result;
}

export async function redeemGuestShare(
  requestBody: typeof GuestRedeemRequest.Type,
  fetcher: GuestShareFetch = fetch,
): Promise<void> {
  await request(fetcher, `${GUEST_ROUTE_PREFIX}/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
  });
}

export async function checkGuestShareSession(
  shareId: GuestShareId,
  fetcher: GuestShareFetch = fetch,
): Promise<void> {
  const query = new URLSearchParams({ share: shareId });
  await request(fetcher, `${GUEST_ROUTE_PREFIX}/session?${query}`, { method: "GET" });
}

export async function readGuestShare(
  shareId: GuestShareId,
  fetcher: GuestShareFetch = fetch,
): Promise<GuestShareSnapshot> {
  const query = new URLSearchParams({ share: shareId });
  const response = await fetcher(`${GUEST_ROUTE_PREFIX}/share?${query}`, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    let reason = "This guest session is no longer active.";
    try {
      const body: unknown = await response.json();
      if (
        typeof body === "object" &&
        body !== null &&
        "message" in body &&
        typeof body.message === "string"
      )
        reason = body.message;
    } catch {}
    throw new GuestShareClientError(response.status, reason);
  }
  return (await response.json()) as GuestShareSnapshot;
}

export async function submitGuestMessage(
  requestBody: typeof GuestSubmitRequest.Type,
  fetcher: GuestShareFetch = fetch,
): Promise<void> {
  const query = new URLSearchParams({ share: requestBody.shareId });
  await request(fetcher, `${GUEST_ROUTE_PREFIX}/messages?${query}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
  });
}

export async function resolveGuestMessage(
  requestBody: { readonly threadId: string; readonly messageId: string; readonly accept: boolean },
  fetcher: GuestShareFetch = fetch,
): Promise<void> {
  await request(fetcher, `${GUEST_ROUTE_PREFIX}/resolve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
  });
}

export async function closeGuestShare(
  threadId: string,
  fetcher: GuestShareFetch = fetch,
): Promise<void> {
  await request(fetcher, `${GUEST_ROUTE_PREFIX}/close`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadId }),
  });
}
