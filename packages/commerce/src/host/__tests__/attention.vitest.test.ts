import { describe, expect, test } from "vitest";

import type { PaymentsLedger } from "../../payments/kernel.js";
import { createCommerceAttentionReader } from "../attention.js";

const scope = { workspaceId: "ws", siteId: "site" };
const unknown = (id: number, siteId: string) => ({ id: `p${id}`, updatedAt: id, siteId, reference: `order-${id}` });
const projection = (siteId: string, reference: string) => ({ paymentId: null, subject: "order-projection", evidenceJson: JSON.stringify({ siteId, reference }) });

function reader({ pages = [] as ReturnType<typeof unknown>[][], quarantine = [] as object[], payments = true }) {
  const tx = {
    listUnknownPayments: async (_query: object, { after }: { after?: { id: string } }) =>
      pages[after ? pages.findIndex((page) => page.at(-1)?.id === after.id) + 1 : 0] ?? [],
    listQuarantine: async () => quarantine,
    getPayment: async () => null,
  };
  const ledger = { transaction: ({ fn }: { fn: (value: typeof tx) => unknown }) => fn(tx) } as unknown as PaymentsLedger;
  return createCommerceAttentionReader({ ledger, scope, storage: { payments }, now: () => 0 });
}

describe("commerce attention", () => {
  test("pages past another site's unknown payments", async () => {
    const others = Array.from({ length: 10 }, (_, index) => unknown(index, "other"));
    expect(await reader({ pages: [others, [unknown(11, "site")]] })()).toEqual(["order-11"]);
  });

  test("only this site's readable projection records are listed", async () => {
    const quarantine = [projection("site", "mine"), projection("other", "theirs"), { paymentId: null, subject: "order-projection", evidenceJson: "{" }];
    expect(await reader({ quarantine })()).toEqual(["mine"]);
  });

  test("nothing is scanned before the payment tables exist", async () => {
    expect(await reader({ quarantine: [projection("site", "mine")], payments: false })()).toEqual([]);
  });
});
