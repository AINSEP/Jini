import { describe, expect, it } from 'vitest';
import type { ModelDiscoveryContext, ModelDiscoveryDeps } from '@jini-ai/core/contracts/agents';
import { withAgentTurn } from '../agent-turns.js';
import { resolveModelForLaunch } from '../model-discovery-native.js';
import { opencodeAcpAgentDef as def } from '../defs/opencode-acp/index.js';

// `opencode-acp` is a definition of its own whose discovery port belongs to `opencode`.
const model = 'provider/model-new';
const context: ModelDiscoveryContext = { executable: '/cli', version: '1', cwd: '/workspace', env: { HOME: '/home/fake' }, model };

function fakeDeps(): ModelDiscoveryDeps {
  const unused = async (): Promise<never> => { throw new Error('not used by this definition'); };
  return {
    process: { async run() { return { stdout: `${model}\n`, stderr: '' }; } },
    fs: { async read() { return null; } },
    http: { list: unused }, credential: { connection: unused }, acp: { probe: unused }, rpc: { probe: unused },
    clock: { now: () => 0 }, cache: new Map(),
  };
}

/** A blocked check pauses its own clock, so only a real limit ends a test that deadlocks. */
function withinLimit<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the check never started')), 2000); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

describe("a held turn and another agent's discovery port", () => {
  it('lets a launch finish when its discovery belongs to another agent', async () => {
    await expect(withinLimit(resolveModelForLaunch({ def, context }, { deps: fakeDeps() }))).resolves.toMatchObject({ model, catalog: { freshness: 'fresh' } });
  });

  it("lets a launch join the other agent's catalog check that a scan already queued", async () => {
    const deps = fakeDeps();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const holder = withAgentTurn({ agentId: 'turn-holder', work: () => held });
    const scan = def.discoverModels({ context }, { deps });
    try {
      await expect(withinLimit(resolveModelForLaunch({ def, context }, { deps }))).resolves.toMatchObject({ model, catalog: { freshness: 'fresh' } });
      await expect(withinLimit(scan)).resolves.toMatchObject({ freshness: 'fresh' });
    } finally {
      release();
      await holder;
    }
  });
});
