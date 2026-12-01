import { expect, test } from 'vitest';
import { opencodeAgentDef, vibeAgentDef } from '../index.js';

test('the defs catalog exports OpenCode and Vibe', () => {
  expect(opencodeAgentDef).toBeDefined();
  expect(vibeAgentDef).toBeDefined();
  expect(vibeAgentDef.id).toBe('vibe');
});
