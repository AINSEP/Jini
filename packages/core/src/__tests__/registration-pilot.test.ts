import { expect, it, vi } from 'vitest';
import type { AgentToolDefinition } from '../agent-tools.js';
import { buildDomainRegistrations } from '../registration-kit.js';
import type { ToolRegistration } from '../tool-registry.js';

const inputSchema = {
  type: 'object',
  properties: { action: { type: 'string', enum: ['start', 'stop', 'restart'] } },
  required: ['action'],
} as const;
const outputSchema = { type: 'object', properties: { operationId: { type: 'string' } } };
const handler = vi.fn(async () => ({ operationId: 'operation-1' }));
const definition = {
  name: 'site_power', description: 'Change site power', sideEffects: 'mutates-durable-state',
  authorization: { permission: 'sites.manage' }, inputSchema, outputSchema,
  metadata: {
    actionVariants: { inputKey: 'action', values: ['start', 'stop', 'restart'] },
    example: { action: 'restart' }, prerequisiteRead: 'list_sites', resultReference: 'operationId',
    callerScope: 'host',
    approval: { class: 'edit', confirmation: 'policy' },
  },
} as const satisfies AgentToolDefinition;

function build(entry: AgentToolDefinition): ToolRegistration {
  return buildDomainRegistrations({
    domain: 'sites', catalogModule: 'sites/tools', catalog: new Map([[entry.name, entry]]),
    handlers: { [entry.name]: handler }, derivedRisk: new Map([[entry.name, 'mutates-durable-state']]),
  }, {
    validateExample: ({ schema, example }) => schema === inputSchema && example.action === 'restart',
  })[0]!;
}

it('refuses a missing action variant before a registration can be projected', () => {
  const actionVariants = { inputKey: 'action', values: ['start', 'stop'] };
  expect(() => build({ ...definition, metadata: { ...definition.metadata, actionVariants } })).toThrow(/site_power.*restart/);
});

it('refuses an invalid example using the injected schema validator', () => {
  const example = { action: 'reboot' };
  expect(() => build({ ...definition, metadata: { ...definition.metadata, example } })).toThrow(/site_power.*example/);
});

it('refuses a flipped risk declaration even with complete metadata', () => {
  expect(() => build({ ...definition, sideEffects: 'none' })).toThrow(/derives 'mutates-durable-state'/);
});

it('retains declared schemas, handler and explicit approval metadata', () => {
  const registration = build(definition);
  expect(registration.descriptor.inputSchema).toBe(inputSchema);
  expect(registration.descriptor.outputSchema).toBe(outputSchema);
  expect(registration.descriptor.metadata).toBe(definition.metadata);
  expect(registration.descriptor.requiresConfirmation).toBeUndefined();
  expect(registration.handler).toBe(handler);
});
