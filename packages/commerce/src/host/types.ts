import type { IRouter } from "express";

import type { ToolRegistration } from "@jini-ai/core";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { Clock, HttpClientPort, IdGenerator, Logger } from "@jini-ai/core/primitives";
import type { SettingsRepoPort } from "@jini-ai/core/settings";

import type { CommerceServer } from "../catalog/index.js";
import type { commerceStorefrontFor } from "../catalog/sql/repo.js";
import type { CommerceWorkerOptional, PaymentProviderConfigReader, WebhookReceiver, createKernelProviderRegistry } from "../payments/kernel.js";
import type { PaymentsMigrationKernel, PaymentsMigrationRunner } from "../payments/ledger/sql/migrations/index.js";
import type { CommerceDatabasePort } from "./database.js";
import type { CommerceToolPorts } from "./tools.js";
import type { CommerceStorefrontWeb } from "./web.js";
import type { CommerceHostScope } from "./worker.js";

/** Everything the store takes from the application it is mounted in. */
export interface CommerceModuleHost<Kernel extends PaymentsMigrationKernel = PaymentsMigrationKernel> {
  kernel: Kernel;
  database: CommerceDatabasePort;
  scope: CommerceHostScope;
  settings: { repo: SettingsRepoPort; ready: Promise<unknown> };
  /** May throw when the answer cannot be read: checkout then pauses and recorded payments still drain. */
  isEnabled(): Promise<boolean>;
  /** Read on every use, so a provider that is disabled or detached stops being offered at once. */
  paymentProviders(): Parameters<typeof createKernelProviderRegistry>[0]["items"];
  providerConfig: PaymentProviderConfigReader;
  httpClient: HttpClientPort;
  clock: Clock;
  idGen: IdGenerator;
  /** The ledger table has no default: a live database records the catalog history under the host's name. */
  migrations: { run: PaymentsMigrationRunner<Kernel, unknown>; catalogLedgerTable: string };
  worker: { owner: boolean; lockDirectory: string };
}

/** The host without its migration runner, the one part that depends on the host's own kernel type. */
export type CommerceHostPorts = Omit<CommerceModuleHost, "migrations">;

export interface CommerceModuleOptional {
  ownership?: CommerceWorkerOptional["withOwnership"];
  /** Receives the start of the first database work; by default it starts at once. */
  deferBackgroundWork?: (required: { start: () => void }) => void;
  /** Receives every warning with the original error; by default one safe console line. */
  logger?: Logger;
  reporter?: Pick<ErrorReporter, "record">;
  trackOperation?: ObservabilityPort["trackOperation"];
}

export interface CommerceStorefrontStatus {
  active: boolean;
  ready: boolean;
  reason: string | null;
  webhookUrl?: string | null;
  checkoutOrigin?: string | null;
}

/** Routes supply only the authenticated member and order; scope and configuration stay private. */
export interface CommerceRuntime {
  forRequest(): Pick<CommerceRuntime, "activate" | "checkoutOrigin" | "createOrder" | "pay" | "readOrder">;
  createOrder: CommerceServer["createOrder"];
  pay: CommerceServer["pay"];
  readOrder: CommerceServer["readOrder"];
  activate: CommerceServer["activate"];
  /** The operator's view: admission plus the orders that need a person. */
  status(): Promise<CommerceStorefrontStatus & { needsAttention?: string[] }>;
  storefrontStatus(): Promise<CommerceStorefrontStatus>;
  checkoutOrigin(): Promise<string | null>;
  resolveReceiver(): WebhookReceiver | null;
}

type Product = Awaited<ReturnType<ReturnType<typeof commerceStorefrontFor>["listProducts"]>>[number];
export interface CommerceReadiness { active: boolean; ready: boolean }

/** Answers empty while the store is off, not ready or failing, so the rest of the site stays up. */
export interface CommerceCatalogReader {
  listProducts(required?: Record<string, never>, optional?: { readiness?: CommerceReadiness | undefined }): Promise<Product[]>;
  findProduct(required: { idOrSlug: string }, optional?: { readiness?: CommerceReadiness | undefined }): Promise<Product | null>;
}

export interface CommerceModule {
  runtime: CommerceRuntime;
  catalog: CommerceCatalogReader;
  toolRegistrations(required: CommerceToolPorts): ToolRegistration[];
  /** Mount before any body parser: providers sign the bytes they sent.
   * Supply publicPrefix with the full public path when mounting a nested router or when a proxy rewrites the prefix. */
  registerWebhooks(router: IRouter, optional?: { prefix?: string; publicPrefix?: string }): void;
  /** Mount after the JSON body parser and before any catch-all page route. */
  registerStorefront<TTheme extends object, TVisitor>(router: IRouter, web: CommerceStorefrontWeb<TTheme, TVisitor>): void;
  /** Waits for a running settlement pass. Safe to call twice. */
  close(): Promise<void>;
}
