import { render, screen } from '../../../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SourceConfigPort } from '../../../../source-config-list/ports.js';
import type { SourceConfigItem, SourceFieldValues, SourceUpdateInput } from '../../../../source-config-list/types.js';
import { ExternalMcpTab } from '../ExternalMcpTab.js';

/**
 * @file Every per-server and draft action the assembled tab exposes must reach the host port with
 * the right server id (or the draft values), and a test verdict must render beside what it tested.
 */

const SOURCE: SourceConfigItem = { id: 'github', label: 'GitHub', enabled: true, trust: 'trusted', fields: { id: 'github', transport: 'stdio', command: 'npx' } };

function createFullPort() {
  const calls: { remove: string[]; update: [string, SourceUpdateInput][]; test: [string | undefined, SourceFieldValues | undefined][] } = {
    remove: [], update: [], test: [],
  };
  const port: SourceConfigPort = {
    fetchSources: async () => [SOURCE],
    addSource: async () => ({ ok: false, message: 'Rejected by host.' }),
    removeSource: async (id) => { calls.remove.push(id); return true; },
    updateSource: async (id, patch) => { calls.update.push([id, patch]); return { ...SOURCE, ...patch }; },
    testSource: async (id, draft) => { calls.test.push([id, draft]); return { ok: true, message: id ? `Reached ${id}` : 'Draft reachable' }; },
  };
  return { port, calls };
}

describe('ExternalMcpTab server actions', () => {
  it('routes enable toggle, test and remove for a server to the port with that server id', async () => {
    const { port, calls } = createFullPort();
    render(<ExternalMcpTab dependencies={{ port }} />);
    await screen.findByText('GitHub');

    await userEvent.click(screen.getByRole('checkbox', { name: 'Enable GitHub' }));
    expect(calls.update).toEqual([['github', { enabled: false }]]);

    await userEvent.click(screen.getByRole('button', { name: 'GitHub trusted' }));
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(calls.test).toEqual([['github', undefined]]);
    expect(await screen.findByText(/Reached github/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(calls.remove).toEqual(['github']);
  });

});

describe('ExternalMcpTab draft test', () => {
  it('tests the unsaved draft with no server id and shows the verdict inside the add form', async () => {
    const { port, calls } = createFullPort();
    render(<ExternalMcpTab dependencies={{ port }} />);
    await screen.findByText('GitHub');
    await userEvent.click(screen.getByRole('button', { name: 'Add server' }));
    await userEvent.type(screen.getByLabelText(/^ID/), 'draft-server');
    await userEvent.selectOptions(screen.getByLabelText(/^Transport/), 'stdio');
    await userEvent.type(screen.getByLabelText(/^Command/), 'npx');
    const [draftTest] = screen.getAllByRole('button', { name: 'Test' });
    await userEvent.click(draftTest!);
    expect(calls.test).toHaveLength(1);
    expect(calls.test[0]![0]).toBeUndefined();
    expect(calls.test[0]![1]).toEqual(expect.objectContaining({ id: 'draft-server', transport: 'stdio', command: 'npx' }));
    expect(await screen.findByText(/Draft reachable/)).toBeInTheDocument();
  });
});
