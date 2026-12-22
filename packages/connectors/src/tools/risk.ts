/**
 * @file Independently derived risk for each connector tool.
 *
 * Read from what the handlers actually do, not from the catalog's own
 * declaration: `find_connector` only reads the catalog port; `connect_connector`
 * writes through the installer (a stored connection and possibly an OAuth
 * authorization). `deletes-durable-state` does not apply: a connect can be
 * undone by disconnecting.
 */

import type { AgentToolSideEffect } from '@jini-ai/core';

export const connectorsDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  ['find_connector', 'none'],
  ['connect_connector', 'mutates-durable-state'],
  ['list_connectors', 'none'],
]);
