import { expect, it, vi } from "vitest";
import { CommerceUnavailableError } from "../../catalog/plugin-server.js";
import { createOrderRoute } from "../purchase.js";

const errorId = "ERR-0123-4567-89AB-CDEF";
const code = "COMMERCE_UNAVAILABLE";

it.each([
  {
    error: new CommerceUnavailableError("Checkout storage is still being prepared."),
    body: { error: `Checkout storage is still being prepared. (COMMERCE_UNAVAILABLE, error ${errorId})`, code },
  },
  {
    error: Object.assign(new Error("private provider failure"), { code }),
    body: { error: `Checkout is unavailable. Ask the shop owner to check the payment settings. (error ${errorId})`, code },
  },
])("records a checkout failure once and returns the permitted copy", async ({ error, body }) => {
  const record = vi.fn(() => ({ errorId }));
  const result = await createOrderRoute.handle({
    input: { workspaceId: "w", body: { priceId: "p" } },
    deps: {
      workspaceId: "w",
      markNoStore: vi.fn(),
      resolveCommerce: () => true,
      checkLimit: async () => ({ allowed: true }),
      setRetryAfter: vi.fn(),
      buyer: async () => "m",
      sameOrigin: () => true,
      checkoutOrigin: async () => "https://shop.example",
      requestOrigin: () => "https://shop.example",
      activate: async () => ({ ready: true, reason: null }),
      createOrder: async () => { throw error; },
    },
  }, { reporter: { record } });
  expect(result).toMatchObject({ ok: true, value: { status: 503, body } });
  expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: "Check checkout", operation: "commerce.checkout" });
});
