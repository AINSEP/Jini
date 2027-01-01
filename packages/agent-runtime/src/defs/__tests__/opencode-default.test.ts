import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import type { ModelDiscoveryContext } from '@jini-ai/core/contracts/agents';
import { resolveModelForLaunch } from '../../model-discovery-native.js';
import { opencodeAgentDef } from '../opencode/index.js';
import { opencodeAcpAgentDef } from '../opencode-acp/index.js';
import { offlineDiscoveryDeps } from './discovery-fakes.js';

const preferred = 'opencode/big-pickle';
const paid = 'provider/premium-model';
const listing = [paid, '{"cost":{"input":2}}', 'other/imposter-free', 'opencode/unknown',
  '{"cost":{"input":0,"output":0}}', 'opencode/alternative-free', preferred].join('\n');
const program = `
const [command, ...args] = process.argv.slice(1);
if (command === 'debug') console.log('{"model":"provider/premium-model"}');
else if (command === 'models' && process.env.LIST) console.log(process.env.LIST);
else if (command === 'run') console.log(JSON.stringify(args));
else process.exitCode = 1;
`;
function fixture(list = listing, env = {}) {
  const context: ModelDiscoveryContext = { executable: process.execPath, cwd: process.cwd(), env: { LIST: list, ...env } };
  const deps = offlineDiscoveryDeps();
  deps.process.run = ({ args, context, signal }) =>
    promisify(execFile)(process.execPath, ['-e', program, ...args], { env: context.env, signal });
  return { context, deps };
}

for (const def of [opencodeAgentDef, opencodeAcpAgentDef]) {
  it.each([{}, { OPENAI_API_KEY: 'made-up-a', ANTHROPIC_API_KEY: 'made-up-b', OPENCODE_API_KEY: 'made-up-c' }])(
    def.id + ' pins the preferred live free default with or without provider keys', async env => {
      const { context, deps } = fixture(listing, env);
      const selected = await resolveModelForLaunch({ def, context }, { deps, allowCliDefault: true });
      expect(selected.model).toBe(preferred);
      expect(selected.catalog.models.map(row => row.pricing)).toEqual(['paid','unknown','unknown','free','free']);
      expect(JSON.stringify(selected)).not.toContain('made-up');
      expect(await def.resolveDefaultModel({ context, catalog: selected.catalog }, { deps }))
        .toMatchObject({ status: 'resolved', id: preferred });
    });

  it(def.id + ' refuses unavailable, stale and unpriced defaults and follows a changed live list', async () => {
    const { context, deps } = fixture('opencode/other-free');
    const launch = () => resolveModelForLaunch({ def, context }, { deps, allowCliDefault: true });
    expect((await launch()).model).toBe('opencode/other-free');
    for (const list of ['', 'provider/fake-free\nopencode/unknown\n{"cost":{"input":0}}', paid]) {
      context.env.LIST = list;
      await expect(launch()).rejects.toThrow(/no free.*model.*pick/i);
    }
  });

  it(def.id + ' distinguishes the person’s choice, session model, host default and implicit resume', async () => {
    const { context, deps } = fixture();
    const select = async (options: Partial<ModelDiscoveryContext>) =>
      (await resolveModelForLaunch({ def, context: { ...context, ...options } }, { deps })).model;
    expect(await select({ model: paid })).toBe(paid);
    const resume = { resumeSessionId: 'ses_fixture' };
    expect(await select({ ...resume, resumedModelId: paid })).toBe(paid);
    expect(await select({ ...resume, resumedModelId: 'default' })).toBe(preferred);
    expect(await select({ ...resume, model: 'default' })).toBe(preferred);
    expect(await select({ ...resume, resumedModelId: preferred, model: paid })).toBe(paid);
    expect(await select({ openCodeDefaultModel: paid })).toBe(paid);
    expect(await select({ openCodeDefaultModel: paid, model: preferred })).toBe(preferred);
  });
}

it('preserves a picked ACP id when a catalog preference would substitute the first paid row', async () => {
  const { context, deps } = fixture();
  const selected = await resolveModelForLaunch({ def: opencodeAcpAgentDef,
    context: { ...context, model: 'custom/picked' } }, { deps, catalogSelection: 'prefer-listed' });
  expect(selected.model).toBe('custom/picked');
});

it('returns the model-specific refusal when a live probe throws instead of returning a snapshot', async () => {
  const { context, deps } = fixture();
  const def = { ...opencodeAgentDef, discoverModels: async () => { throw new Error('fake-provider-secret'); } };
  await expect(resolveModelForLaunch({ def, context }, { deps })).rejects.toThrow(/no free.*model.*pick/i);
});

it('exposes the effective default separately from paid configuration and excludes contradictory price evidence', async () => {
  const { context, deps } = fixture('opencode/offer-free\n{"cost":{"input":3}}\nopencode/other-free');
  const catalog = await opencodeAgentDef.discoverModels({ context }, { deps });
  expect(catalog.defaultSelectionId).toBe('opencode/other-free');
  expect(catalog.models.map(row => row.pricing)).toEqual(['paid', 'free']);
  const host = await opencodeAgentDef.discoverModels({ context: { ...context, openCodeDefaultModel: paid } }, { deps });
  expect(host.defaultSelectionId).toBe(paid);
});

it('excludes a locally rejected default from a repeated listing and both pickers', async () => {
  const { context, deps } = fixture();
  await resolveModelForLaunch({ def: opencodeAgentDef, context }, { deps });
  const refreshed = { ...context, rejectedOpenCodeModel: preferred };
  const result = await resolveModelForLaunch({ def: opencodeAgentDef, context: refreshed }, { deps });
  expect(result.model).toBe('opencode/alternative-free');
  for (const def of [opencodeAgentDef, opencodeAcpAgentDef]) {
    const catalog = await def.discoverModels({ context }, { deps });
    expect(catalog.models.some(row => row.id === preferred)).toBe(false);
    expect(catalog.defaultSelectionId).toBe('opencode/alternative-free');
  }
});
