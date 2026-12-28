import { expect, it } from 'vitest';
import { defineBuiltInTheme } from '../built-in.js';
import { createAppearance } from '../server/index.js';
import { classicTheme, glideTheme, monoTheme } from '../themes/index.js';
import { memoryStore } from './fixtures.js';

it.each([glideTheme, monoTheme, classicTheme])('$id is a complete theme that needs no network', theme => {
  // Registering it as a folder runs the same checks as an uploaded package, with no font imports allowed.
  expect(defineBuiltInTheme(theme.id, { manifest: theme.manifest, css: theme.css }).manifest).toEqual(theme.manifest);
});

it('switches between the opt-in themes and exports one that imports again', async () => {
  const service = createAppearance(memoryStore(), { themes: [glideTheme, monoTheme, classicTheme] });
  expect((await service.set({ theme: 'classic' })).theme).toBe('classic');
  const exported = await service.exportActive();
  expect((await service.importTheme({ package: exported })).themes).toHaveLength(4);
});
