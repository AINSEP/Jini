import { expect, test } from 'vitest';
import { opencodeAgentDef } from '../opencode/index.js';
import { vibeAgentDef } from '../vibe/index.js';

test('definition owners provide OpenCode and Vibe', () => {
  expect(opencodeAgentDef).toBeDefined();
  expect(vibeAgentDef).toBeDefined();
  expect(vibeAgentDef.id).toBe('vibe');
});
