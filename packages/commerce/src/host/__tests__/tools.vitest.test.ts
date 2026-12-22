import { describe, expect, test } from "vitest";

import { commerceToolContribution, describeResolutionApproval } from "../tools.js";

describe("commerce host tools", () => {
  test("every tool the module registers has a declared risk and approval class", () => {
    const ids = ["commerce_create_price", "commerce_create_product", "commerce_get_status", "commerce_resolve_unknown"];
    expect([...commerceToolContribution.risk.keys()].sort()).toEqual(ids);
    expect(Object.keys(commerceToolContribution.metadata).sort()).toEqual(ids);
    expect(commerceToolContribution.risk.get("commerce_resolve_unknown")).toBe("mutates-durable-state");
  });

  test("the approval card states the stored payment facts", () => {
    const card = describeResolutionApproval({
      orderId: "o1", paymentId: "p1", amount: { currency: "USD", minorUnits: 1250 }, mode: "live", outcome: "succeeded", reason: "seen in dashboard",
    });
    expect(card).toMatchObject({ toolId: "commerce_resolve_unknown", errorCode: "COMMERCE", confirmLabel: "Record verified outcome" });
    expect(card.details.map((detail) => "value" in detail ? detail.value : undefined))
      .toEqual(["o1", "p1", "USD 12.50", "live", "succeeded", "seen in dashboard"]);
  });
});
