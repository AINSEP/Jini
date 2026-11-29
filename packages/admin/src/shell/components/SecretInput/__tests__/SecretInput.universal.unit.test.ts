// No DOM on purpose (node environment): the labels helper must still name the toggle when there is
// no `document` to read `<html lang>` from, e.g. during server-side rendering.
import { expect, it } from "vitest";
import { secretToggleLabels } from "../SecretInput.js";

it("falls back to English when there is no document to read the language from", () => {
  expect(typeof document).toBe("undefined");
  expect(secretToggleLabels({ label: "Access key" })).toEqual({ show: "Show Access key", hide: "Hide Access key" });
});

it("still honours an explicit locale without a document", () => {
  expect(secretToggleLabels({ label: "Ключ" }, { locale: "ru" })).toEqual({ show: "Показать: Ключ", hide: "Скрыть: Ключ" });
});
