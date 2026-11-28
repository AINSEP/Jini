import { expect, test } from "vitest";
import { createWebScreenshotService, readWebScreenshotInput } from "../web-screenshot.js";

test("BUG J-B09: closes an opened site when its base URL cannot be resolved", async () => {
  const lifecycle: string[] = [];
  const service = createWebScreenshotService({ ports: {
    capture: { capture: async () => { throw new Error("unexpected capture"); }, close: async () => {} },
    encodeTiles: async () => { throw new Error("unexpected encoding"); },
    nowMs: () => 0,
  } });
  const screenshot = service.screenshot({
    input: readWebScreenshotInput({ input: { sitePath: "/about" } }),
    openOwnSite: async () => {
      lifecycle.push("open");
      return { origin: "not a URL", close: async () => { lifecycle.push("close"); } };
    },
  });
  await expect(screenshot).rejects.toMatchObject({ name: "TypeError", code: "ERR_INVALID_URL" });
  expect(lifecycle).toEqual(["open", "close"]);
});
