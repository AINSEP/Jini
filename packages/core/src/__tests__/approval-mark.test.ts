import { afterEach, expect, it, vi } from 'vitest';
import { applyApprovalPolicy } from '../approval.js';
import { createToolRegistry, type ToolRegistration } from '../tool-registry.js';

const unwrapped = (id: string): ToolRegistration => ({
  descriptor: { id, metadata: { approval: { class: 'publish', confirmation: 'policy' } } },
  policy: { authorize: () => 'allow' },
  handler: async () => 'done',
});

afterEach(() => vi.restoreAllMocks());

it('warns for a policy tool registered without applyApprovalPolicy, and not for a wrapped one', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const registry = createToolRegistry({});
  const wrapped = applyApprovalPolicy({ registration: unwrapped('wrapped'), classify: () => 'publish', asks: () => true,
    describe: async () => 'Publish', askHuman: async () => ({ confirmed: true }), notConfirmed: () => undefined }, { precondition: 'stateless' });
  registry.register({ ...wrapped, handler: (ctx, options) => wrapped.handler(ctx, options) });
  expect(warn).not.toHaveBeenCalled();
  registry.register(unwrapped('bare'));
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"bare"'));
});
