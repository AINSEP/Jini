import { expect, test } from 'vitest';
import { opencodeAgentDef } from '../opencode/index.js';
import { opencodeAcpAgentDef } from '../opencode-acp/index.js';
import { vibeAgentDef } from '../vibe/index.js';

test('definition owners provide both OpenCode variants and Vibe', () => {
  expect(opencodeAgentDef).toBeDefined();
  expect(opencodeAcpAgentDef).toBeDefined();
  expect(vibeAgentDef).toBeDefined();
  expect(opencodeAcpAgentDef.id).toBe('opencode-acp');
  expect(vibeAgentDef.id).toBe('vibe');
});
