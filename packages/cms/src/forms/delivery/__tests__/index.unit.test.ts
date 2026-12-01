/** The child event name remains part of the Forms package contract. */
import { expect, test } from "vitest";
import { FORM_DELIVERY_EVENT } from "../../index.js";

test("the child job event name is form.submission.delivery", () => {
  expect(FORM_DELIVERY_EVENT).toBe("form.submission.delivery");
});
