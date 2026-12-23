/** The one answer a resume endpoint gives when it verified an approval answer but cannot tell
 *  whether the answer reached the paused run. Reply with a failed status and this code (as
 *  `{ code }` or `{ error: { code } }`), never the HTTP 400 that means the request expired. */
export const APPROVAL_DELIVERY_UNKNOWN_CODE = "APPROVAL_DELIVERY_UNKNOWN";

type Carrier = { code?: unknown; error?: unknown; payload?: unknown };

function carrier(value: unknown): Carrier {
  return value !== null && typeof value === "object" ? value : {};
}

/** Reads the code from a response body, an error carrying it, or an SDK error's parsed `payload`. */
export function carriesApprovalDeliveryUnknown({ value }: { value: unknown }, _optional: Record<string, never> = {}): boolean {
  const { code, error, payload } = carrier(value);
  const body = carrier(payload);
  return [code, carrier(error).code, body.code, carrier(body.error).code].includes(APPROVAL_DELIVERY_UNKNOWN_CODE);
}
