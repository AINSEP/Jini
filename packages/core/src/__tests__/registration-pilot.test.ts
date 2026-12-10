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

const validateExample = ({ schema, example }: { schema: unknown; example: Readonly<Record<string, unknown>> }) =>
  schema === inputSchema && example.action === 'restart';

function build(entry: AgentToolDefinition, options: Parameters<typeof buildDomainRegistrations>[1] = { validateExample }): ToolRegistration {
  return buildDomainRegistrations({
    domain: 'sites', catalogModule: 'sites/tools', catalog: new Map([[entry.name, entry]]),
    handlers: { [entry.name]: handler }, derivedRisk: new Map([[entry.name, 'mutates-durable-state']]),
  }, options)[0]!;
}

it('refuses a missing action variant before a registration can be projected', () => {
  const actionVariants = { inputKey: 'action', values: ['start', 'stop'] };
  expect(() => build({ ...definition, metadata: { ...definition.metadata, actionVariants } })).toThrow(/site_power.*restart/);
});

it.each([
  ['does not match the input schema', { example: { action: 'reboot' }, validateExample }],
  ['no input schema validator was supplied', { example: { action: 'restart' } }],
  ['input validator failed while checking the example', { example: { action: 'restart' }, validateExample: () => { throw new Error('private validator details'); } }],
  ['could not be read', { get example(): typeof definition.metadata.example { throw new Error('private getter details'); }, validateExample }],
] as const)('keeps the tool and reports the example issue once (%s)', (reason, fixture) => {
  const { example: _removed, ...expectedMetadata } = definition.metadata;
  const metadata = Object.defineProperty({ ...expectedMetadata }, 'example', Object.getOwnPropertyDescriptor(fixture, 'example')!);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const registration = build({ ...definition, metadata }, 'validateExample' in fixture ? { validateExample: fixture.validateExample } : {});
    expect(registration.descriptor).toMatchObject({ id: definition.name, metadata: expectedMetadata, inputSchema });
    expect(registration.descriptor.metadata).not.toHaveProperty('example');
    expect(registration.handler).toBe(handler);
    expect(warn).toHaveBeenCalledExactlyOnceWith(`site_power: input example ignored — ${reason}`);
  } finally { warn.mockRestore(); }
});

it('does not invoke an unreadable descriptor example while building a registration', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const registration = build({ ...definition, get inputExample(): never { throw new Error('private catalog example details'); } });
    expect(registration.descriptor).not.toHaveProperty('inputExample');
    expect(registration.descriptor.metadata).toBe(definition.metadata);
    expect(registration.handler).toBe(handler);
    expect(warn).toHaveBeenCalledExactlyOnceWith('site_power: input example ignored — could not be read');
  } finally { warn.mockRestore(); }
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
