import { expect, it, vi } from 'vitest';
import { createNavigationTools } from '../../navigation-tools.js';
import { createRendererPagePort } from '../index.js';

it('drives the renderer DOM through the existing page guards and exposes opt-in navigation', async () => {
  const root = document.createElement('main');
  root.innerHTML = '<section data-agent-page="records">' +
    '<button data-agent-element="refresh" data-agent-role="button">Refresh</button>' +
    '<input type="password" data-agent-element="password" data-agent-role="field"></section>';
  document.body.append(root);
  const readContext = vi.fn(() => ({ route: '/records', tab: null, openRecord: null, selection: null, visibleItems: [] }));
  const navigation = createNavigationTools({ ports: { listPages: () => [], openPage: () => ({ ok: true }), readContext } });
  try {
    const port = createRendererPagePort({ root, pages: {} }, { navigation });
    await expect(port.execute({ capabilityId: 'page.find_elements', input: { role: 'button' } }))
      .resolves.toMatchObject({ elements: [{ handle: 'refresh', label: 'Refresh' }] });
    await expect(port.execute({ capabilityId: 'page.fill', input: { handle: 'password', text: 'unsafe' } }))
      .rejects.toThrow(/password/);
    expect(root.querySelector('input')!.value).toBe('');
    await expect(port.execute({ capabilityId: 'page.context', input: {} })).resolves.toMatchObject({ route: '/records' });
  } finally {
    root.remove();
  }
});
