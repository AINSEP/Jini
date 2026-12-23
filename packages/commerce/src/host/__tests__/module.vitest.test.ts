import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

import Database from "better-sqlite3";
import express from "express";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { Logger } from "@jini-ai/core/primitives";
import { InMemorySettingsRepo } from "@jini-ai/core/settings";
import { tableExists, type KyselyKernel } from "@jini-ai/db/kernel";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { runMigrations } from "@jini-ai/db/migrate";
import { createCommerceModule } from "../module.js";
import { createCommerceStorage } from "../storage.js";
import type { CommerceModuleHost, CommerceModuleOptional } from "../types.js";
import { databasePort } from "./database-port.js";

const configuration = vi.hoisted(() => ({ current: null as null | Record<string, string> }));
vi.mock("../../catalog/commerce-settings.js", async (actual) => ({
  ...await actual<object>(),
  readCommerceConfiguration: async () => configuration.current,
}));

const MERCHANT = { providerId: "stripe", accountId: "acct", mode: "test", publicOrigin: "https://shop.example" };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

type Host = CommerceModuleHost<KyselyKernel<unknown>>;

function mount(overrides: Partial<Host> = {}, optional: CommerceModuleOptional = {}) {
  const kernel = openMemorySqliteKernel<unknown>({ open: (filePath, options) => new Database(filePath, options) });
  const warnings: Array<{ message: string; error?: unknown }> = [];
  const warn: Logger["warn"] = ({ message }, { error } = {}) => { warnings.push({ message, error }); };
  const host: Host = {
    kernel,
    database: databasePort(kernel),
    scope: { workspaceId: "ws", siteId: "site" },
    settings: { repo: new InMemorySettingsRepo(), ready: Promise.resolve() },
    isEnabled: async () => false,
    paymentProviders: () => [],
    providerConfig: {} as Host["providerConfig"],
    httpClient: {} as Host["httpClient"],
    clock: { nowMs: () => 1_000 } as Host["clock"],
    idGen: { newId: () => "id" },
    migrations: { run: runMigrations, catalogLedgerTable: "host_commerce_migrations" },
    worker: { owner: true, lockDirectory: fs.mkdtempSync(path.join(os.tmpdir(), "commerce-module-")) },
    ...overrides,
  };
  const commerce = createCommerceModule(host, { logger: { info: () => {}, warn, error: warn }, ...optional });
  return { commerce, kernel, warnings };
}

async function postWebhook(commerce: ReturnType<typeof createCommerceModule>, options?: Parameters<typeof commerce.registerWebhooks>[1]): Promise<{ status: number; body: unknown }> {
  const app = express();
  commerce.registerWebhooks(app, options);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${options?.prefix ?? "/api"}/payments/webhooks/site/stripe/test`, { method: "POST", body: "{}" });
    return { status: response.status, body: await response.json() };
  } finally {
    server.close();
  }
}

beforeEach(() => { configuration.current = null; });

describe("commerce module", () => {
  test("a store that was never enabled creates no tables and refuses webhooks", async () => {
    const { commerce, kernel } = mount();
    expect(await commerce.runtime.storefrontStatus()).toEqual({ active: false, ready: false, reason: null });
    expect(await commerce.catalog.listProducts()).toEqual([]);
    expect(await postWebhook(commerce)).toMatchObject({ status: 503, body: { code: "PAYMENTS_UNAVAILABLE" } });
    await commerce.close();
    expect(await tableExists({ kernel, table: "commerce_payments" })).toBe(false);
    expect(await tableExists({ kernel, table: "commerce_products" })).toBe(false);
  });

  test("an enabled store with no payment account says why checkout is closed", async () => {
    const { commerce } = mount({ isEnabled: async () => true });
    const reason = "Commerce has no configured payment account and deployed HTTPS site.";
    expect(await commerce.runtime.storefrontStatus()).toEqual({ active: true, ready: false, reason });
    await expect(commerce.runtime.activate()).rejects.toThrow("configure a payment account");
    await commerce.close();
  });

  test("URLs come from the configured origin and a missing provider pauses checkout", async () => {
    configuration.current = MERCHANT;
    const { commerce } = mount({ isEnabled: async () => true });
    expect(await commerce.runtime.storefrontStatus()).toMatchObject({
      active: true, ready: false,
      reason: "The selected payment provider is disabled, detached, or unavailable. Enable its plugin before accepting checkout.",
      checkoutOrigin: "https://shop.example",
      webhookUrl: "https://shop.example/api/payments/webhooks/site/stripe/test",
    });
    await commerce.close();
  });

  test.each([
    [{ prefix: "/hooks" }, "/hooks"],
    [{ prefix: "/hooks", publicPrefix: "/public" }, "/public"],
  ] as const)("advertises the mounted or proxy prefix (%o)", async (options, advertised) => {
    configuration.current = MERCHANT;
    const { commerce } = mount({ isEnabled: async () => true });
    try {
      expect((await postWebhook(commerce, options)).status).not.toBe(404);
      expect(await commerce.runtime.storefrontStatus()).toMatchObject({
        webhookUrl: `https://shop.example${advertised}/payments/webhooks/site/stripe/test`,
      });
    } finally {
      await commerce.close();
    }
  });

  test("the module registers its four tools", async () => {
    const { commerce } = mount();
    const registrations = commerce.toolRegistrations({ authorize: (async () => ({ allowed: true })) as never, askHuman: (async () => "denied") as never });
    expect(registrations.map((registration) => registration.descriptor.id).sort())
      .toEqual(["commerce_create_price", "commerce_create_product", "commerce_get_status", "commerce_resolve_unknown"]);
    expect(await commerce.runtime.status()).toMatchObject({ active: false, needsAttention: [] });
    await commerce.close();
  });

  test("an unreadable switch warns once for each outage and pauses the store", async () => {
    let failing = true;
    const { commerce, warnings } = mount({ isEnabled: async () => { if (failing) throw new Error("switch store down"); return false; } });
    const outages = () => warnings.filter(({ message }) => message.includes("activation cannot be confirmed"));
    expect((await commerce.runtime.storefrontStatus()).active).toBe(false);
    await commerce.runtime.storefrontStatus();
    expect(outages()).toHaveLength(1);
    // The line names no error text, which could quote a credential; the host's logger gets the error itself.
    expect(outages()[0]?.message).not.toContain("switch store down");
    expect(outages()[0]?.error).toMatchObject({ message: "switch store down" });
    failing = false;
    await commerce.runtime.storefrontStatus();
    failing = true;
    await commerce.runtime.storefrontStatus();
    expect(outages()).toHaveLength(2);
    await commerce.close();
  });

  test("close also waits for a payment-only migration", async () => {
    let release!: () => void;
    const run = vi.fn(() => new Promise<never>((_resolve, reject) => { release = () => reject(new Error("stopped")); }));
    const kernel = openMemorySqliteKernel<unknown>({ open: (filePath, options) => new Database(filePath, options) });
    const storage = createCommerceStorage({ host: {
      kernel, database: databasePort(kernel), migrations: { run, catalogLedgerTable: "host_commerce_migrations" },
    } });
    const migrating = expect(storage.ensurePaymentSchema()).rejects.toThrow("stopped");
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    let settled = false;
    const closing = storage.settled().then(() => { settled = true; });
    await tick();
    expect(settled).toBe(false);
    release();
    await Promise.all([closing, migrating]);
  });

  test("a deferred start that runs after close does nothing", async () => {
    let start!: () => void;
    const isEnabled = vi.fn(async () => true);
    const { commerce } = mount({ isEnabled }, { deferBackgroundWork: (work) => { start = work.start; } });
    await commerce.close();
    start();
    await tick();
    expect(isEnabled).not.toHaveBeenCalled();
  });

  test("close waits for work already running and is safe to call twice", async () => {
    let release!: (active: boolean) => void;
    const answer = new Promise<boolean>((resolve) => { release = resolve; });
    const isEnabled = vi.fn(() => answer);
    const { commerce } = mount({ isEnabled });
    await vi.waitFor(() => expect(isEnabled).toHaveBeenCalled());
    let closed = 0;
    const closing = [commerce.close(), commerce.close()].map((close) => close.then(() => { closed += 1; }));
    await tick();
    expect(closed).toBe(0);
    release(false);
    await Promise.all(closing);
    expect(closed).toBe(2);
  });
});
