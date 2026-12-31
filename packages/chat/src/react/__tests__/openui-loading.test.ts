import { expect, it, vi } from 'vitest';
import { openUI } from '../openui/index.js';
import { createScreenRegistry, screenRunInstructions } from '../screens.js';

const calls = vi.hoisted(() => ({ language: vi.fn(), ui: vi.fn(), theme: vi.fn() }));
vi.mock('@openuidev/react-lang', () => {
  calls.language(Reflect.get(globalThis, Symbol.for('openui.devtools.autoMount')));
  return { Renderer: vi.fn(), defineComponent: vi.fn(), BuiltinActionType: {} };
});
vi.mock('@openuidev/react-ui/genui-lib', () => {
  calls.ui();
  return { openuiLibrary: { extend: () => ({ components: {}, prompt: () => 'guide' }) } };
});
vi.mock('@openuidev/react-components/theme', () => {
  calls.theme();
  return { ThemeProvider: vi.fn() };
});

it('does not load Open UI while off and prevents devtools before evaluating the library', async () => {
  const registry = createScreenRegistry({ entries: [openUI] });
  await screenRunInstructions({ registry, enabled: false });
  for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
  await screenRunInstructions({ registry, enabled: true });
  expect(calls.language).toHaveBeenCalledWith(true);
});
