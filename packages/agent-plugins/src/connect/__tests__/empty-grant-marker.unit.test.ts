import { expect, test } from "vitest";
import { isEmptyJsonList } from "../federate-mcp.js";

test.each(['[""]', "[ ]", "[]", "", null])("%j counts as a list with no tools", raw => {
  expect(isEmptyJsonList({ raw })).toBe(true);
});

test.each(['["read"]', '["*"]'])("%j names tools", raw => {
  expect(isEmptyJsonList({ raw })).toBe(false);
});
