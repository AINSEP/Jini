import { FixedRootKeyKeyring } from '@jini-ai/platform/secrets';
import { createSharedProviderKeys, type ProviderSecret } from '@jini-ai/agent-runtime/provider-env';
import { openComputerProviderKeys } from '../computer-provider-keys.js';
import { storage } from './computer-storage.js';

const appId = process.argv[2]!;
const home = process.argv[3]!;
const mode = process.argv[4];
const providerId = 'example';
const target = { providerId, baseUrl: 'https://example.test' };
const fake = 'fake-private-123456789xyz';
const local: ProviderSecret[] = [{ ...target, id: 'local-' + appId, value: fake + 'local',
  savedAt: null, uses: [] }];
let approval = false;
let prompts = 0;
let approvals = 0;
let choice: 'here' | 'everywhere' | 'cancel' = 'cancel';
const { records, status } = await openComputerProviderKeys({
  storage,
  host: { kind: mode === 'server' ? 'server' : 'desktop', singleUser: mode !== 'multi', localOnly: true },
  enabled: mode !== 'default', appId,
  local: { read: async () => local, change: async edit => { local.splice(0, local.length, ...edit(local)); } },
  osKeyring: async () => mode === 'missing' ? undefined : new FixedRootKeyKeyring({ hex: '42'.repeat(32), hkdfSalt: 'fixture' }),
  chooseRemoval: async () => { prompts++; return choice; },
}, { home });
const { port, chatKey, savedKeysFor } = createSharedProviderKeys({
  records, providers: [{ ...target, label: 'Example' }],
  tables: { opencode: [{ providerId, envName: 'EXAMPLE_API_KEY', label: 'Example', helpUrl: '' }] },
  check: async () => true, approveDelete: async () => { approvals++; return approval; },
});

async function state() {
  const env = await savedKeysFor(target)({ agentId: 'opencode', providerId, names: ['EXAMPLE_API_KEY'] },
    { signal: new AbortController().signal });
  const chat = await chatKey(target);
  return { keys: await port.list(), chat: Boolean(chat), cli: Boolean(env.EXAMPLE_API_KEY),
    copiedValueMatches: chat === fake + 'local', sameCredential: chat !== undefined && chat === env.EXAMPLE_API_KEY,
    prompts, approvals, localIntact: local[0]?.value === fake + 'local', status };
}
interface Message { action: string; id: string; scope: typeof choice; approved: boolean }
async function execute({ action, id, scope, approved }: Message) {
  if (action === 'add') await port.add({ providerId, value: fake + appId });
  if (action === 'enable') await port.switchUse({ id, use: 'chat', enabled: true });
  if (action === 'share') await port.share!({ id });
  if (action === 'remove') {
    choice = scope;
    approval = approved;
    await port.remove({ id });
  }
  return state();
}

process.on('message', (request: Message) => {
  void execute(request).then(result => process.send?.(result), () => process.send?.({ failed: true }));
});
process.send?.(await state());
