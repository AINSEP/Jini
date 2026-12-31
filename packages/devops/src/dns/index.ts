/**
 * `@jini-ai/devops/dns` — the generic DNS kernel: RRset contract, pure planner + fingerprint,
 * NS delegation check, authoritative propagation verification and the built-in
 * `manual` provider, and nameserver replacement through a host's registrar adapter. Applying record changes (D4)
 * and vendor providers live elsewhere.
 */
export * from './contract.js';
export * from './records.js';
export * from './spf.js';
export * from './plan.js';
export * from './delegation.js';
export * from './verify.js';
export * from './approval.js';
export * from './manual.js';
export * from './nameservers.js';
export * from './registry.js';
export * from './binding-sweeper.js';
