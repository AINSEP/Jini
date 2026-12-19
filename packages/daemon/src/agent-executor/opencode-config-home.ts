import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { ExecutorScope, MutableRunInput } from './launch.js';

function managedConfigExists(programData: string | undefined): boolean {
  const base = process.platform === 'darwin' ? '/Library/Application Support/opencode'
    : process.platform === 'win32' ? join(programData || 'C:\\ProgramData', 'opencode') : '/etc/opencode';
  // Managed config takes precedence over inline config, so it cannot be safely combined with this mode.
  if (['opencode.json', 'opencode.jsonc'].some(file => existsSync(join(base, file)))) return true;
  if (process.platform !== 'darwin') return false;
  const preferences = '/Library/Managed Preferences';
  return [preferences, join(preferences, userInfo().username)].some(path => existsSync(join(path, 'ai.opencode.managed.plist')));
}

export async function stageOpenCodeConfigHome({ scope, input, def, programData }: {
  scope: Pick<ExecutorScope, 'filesystemTemps' | 'failBeforeSpawn'>; input: MutableRunInput; def: RuntimeAgentDef; programData: string | undefined;
}, _options = {}): Promise<{ home: string; providers: Readonly<Record<string, unknown>> } | undefined> {
  const providers = input.openCodeIsolatedProviders;
  // An explicit host provider map opts in. Existing runs retain access to their configured login and sessions.
  if (providers === undefined) return undefined;
  // The data store is private too, so a resume token from another home cannot be honored.
  if (def.id !== 'opencode' || input.permissionMode !== 'restricted' || input.resumeSessionId) {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'NATIVE_TOOL_POLICY_UNSUPPORTED',
      message: 'An isolated OpenCode configuration requires a new restricted OpenCode session.' });
  }

  let home: string;
  try {
    if (managedConfigExists(programData)) throw new Error('Managed configuration is present');
    home = await mkdtemp(join(tmpdir(), 'jini-opencode-'));
  } catch {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED',
      message: 'Could not isolate the OpenCode configuration for this run.' });
  }
  scope.filesystemTemps.set(input.runId, [...(scope.filesystemTemps.get(input.runId) ?? []), home]);
  return { home, providers };
}
