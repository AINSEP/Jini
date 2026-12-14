import { expect, it, vi } from "vitest";
import { createWebScreenshotCatalog } from "../agent-tools.js";
import { contributeWebScreenshotTools } from "../tool-registrations.js";

it("denied callers do not reach the service and both site factories share one service", async () => {
  const screenshot = vi.fn<Parameters<typeof contributeWebScreenshotTools>[0]["service"]["screenshot"]>(async () => ({ content: [{ type: "text" as const, text: "captured" }] }));
  const openOwnSiteFor = vi.fn(() => async () => ({ origin: "http://site", close: async () => {} }));
  const saveCaptureFilesFor = vi.fn(({ workspaceId }: { workspaceId: string }) => async () => [workspaceId]);
  const catalog = createWebScreenshotCatalog({ limits: { maxUrlLength: 2048, maxFullPageHeightPx: 20000, maxWaitMs: 10000, defaultWaitMs: 0, viewportNames: ["desktop"], minViewportPx: 240, maxViewportPx: 3840 },
    permission: "host.capture", sitePathDescription: "Host page", themeIdDescription: "Host theme" });
  const contributor = contributeWebScreenshotTools({ service: { screenshot }, catalog, permission: "host.capture",
    readInput: () => ({ target: { kind: "url", url: "https://example.test" }, viewport: "desktop", fullPage: false, waitMs: 0 }) },
    { openOwnSiteFor, saveCaptureFilesFor });
  const first = contributor.build({ workspaceId: "one", authorize: async () => ({ allowed: false, reason: "denied" }) }, undefined)[0]!;
  const ctx = { executionId: "exec", principal: { id: "actor" }, run: { id: "run" }, input: {}, signal: new AbortController().signal };
  await expect(first.handler(ctx)).rejects.toThrow();
  expect(screenshot).not.toHaveBeenCalled();
  const second = contributor.build({ workspaceId: "two", authorize: async () => ({ allowed: true, reason: "granted" }) }, undefined)[0]!;
  await second.handler(ctx);
  expect(screenshot).toHaveBeenCalledTimes(1);
  expect(screenshot.mock.calls[0]?.[0]).toMatchObject({ openOwnSite: expect.any(Function), saveCaptureFiles: expect.any(Function) });
  expect(openOwnSiteFor).toHaveBeenCalledTimes(2);
  expect(saveCaptureFilesFor).toHaveBeenCalledTimes(2);
});

it("declares the draft, custom size, colour-scheme and loopback-aware inputs", () => {
  const catalog = createWebScreenshotCatalog({ limits: { maxUrlLength: 2048, maxFullPageHeightPx: 20000, maxWaitMs: 10000, defaultWaitMs: 0, viewportNames: ["desktop"], minViewportPx: 240, maxViewportPx: 3840 },
    permission: "host.capture", sitePathDescription: "Host page", themeIdDescription: "Host theme" });
  const schema = catalog[0]!.inputSchema as unknown as { properties: Record<string, { enum?: readonly string[]; minimum?: number; maximum?: number }> };
  expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["entryId", "width", "height", "colorScheme", "viewport"]));
  expect(schema.properties.colorScheme?.enum).toEqual(["light", "dark"]);
  expect([schema.properties.width?.minimum, schema.properties.width?.maximum]).toEqual([240, 3840]);
  expect([schema.properties.height?.minimum, schema.properties.height?.maximum]).toEqual([240, 3840]);
  expect(catalog[0]!.description).toMatch(/entryId.*draft preview/);
});

it("omits optional site adapters for a public capture and forwards the caller signal", async () => {
  const screenshot = vi.fn<Parameters<typeof contributeWebScreenshotTools>[0]["service"]["screenshot"]>(
    async () => ({ content: [{ type: "text", text: "public capture" }] }),
  );
  const catalog = createWebScreenshotCatalog({ limits: { maxUrlLength: 2048, maxFullPageHeightPx: 20000, maxWaitMs: 10000, defaultWaitMs: 0, viewportNames: ["desktop"], minViewportPx: 240, maxViewportPx: 3840 },
    permission: "host.capture", sitePathDescription: "Host page", themeIdDescription: "Host theme" });
  const input = { target: { kind: "url", url: "https://public.example.test/" }, viewport: "desktop", fullPage: true, waitMs: 125 } as const;
  const readInput = vi.fn(() => input);
  const contributor = contributeWebScreenshotTools({ service: { screenshot }, catalog, permission: "host.capture", readInput });
  const registration = contributor.build({ workspaceId: "public", authorize: async () => ({ allowed: true, reason: "granted" }) }, undefined)[0]!;
  const signal = new AbortController().signal;
  const raw = { publicUrl: "https://public.example.test/" };
  await expect(registration.handler({ executionId: "exec", principal: { id: "actor" }, run: { id: "run" }, input: raw, signal }))
    .resolves.toEqual({ content: [{ type: "text", text: "public capture" }] });
  expect(readInput.mock.calls).toStrictEqual([[{ input: raw }]]);
  expect(screenshot.mock.calls).toStrictEqual([[{ input }, { signal }]]);
});

it("binds the selected site's origins and the authenticated preview caller outside model input", async () => {
  const catalog = createWebScreenshotCatalog({ limits: { maxUrlLength: 2048, maxFullPageHeightPx: 8000, maxWaitMs: 5000, defaultWaitMs: 0, viewportNames: ["desktop"] },
    permission: "host.capture", sitePathDescription: "Host page", themeIdDescription: "Host theme" });
  const opened = vi.fn(async () => ({ origin: "http://localhost:4200", close: async () => {} }));
  const contributor = contributeWebScreenshotTools({
    catalog, permission: "host.capture",
    readInput: () => ({ target: { kind: "draft", entryId: "42" }, viewport: "desktop", fullPage: false, waitMs: 0 }),
    service: { async screenshot({ openOwnSite, allowedLocalOrigins }) {
      expect(await allowedLocalOrigins!()).toEqual(["http://localhost:4201"]);
      await openOwnSite!({}, { entryId: "42" });
      return { content: [] };
    } },
  }, { openOwnSiteFor: () => opened, allowedLocalOriginsFor: deps => () => [`http://localhost:${deps.workspaceId}`] });
  const registration = contributor.build({ workspaceId: "4201", authorize: async () => ({ allowed: true, reason: "granted" }) }, undefined)[0]!;
  await registration.handler({ executionId: "exec", principal: { id: "reader" }, run: { id: "run" }, input: { principalId: "owner" }, signal: new AbortController().signal });
  expect(opened).toHaveBeenCalledWith({}, { entryId: "42", principalId: "reader" });
});
