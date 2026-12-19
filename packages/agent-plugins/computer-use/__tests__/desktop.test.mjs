import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createComputerUseDriver } from '../desktop.mjs';
import { createComputerUseMcpServer } from '../rpc.mjs';

const appRecord = { running: true, pid: 42, name: 'Editor', bundle_id: 'org.example.editor' };
const windowRecord = { pid: 42, window_id: 7, is_on_screen: true, layer: 0, title: 'Document' };

function fixture({ wrongWindow = false, permit = true } = {}) {
  const inputCalls = [];
  const approvals = [];
  const driver = createComputerUseDriver({ sessionId: 'session', excludedPid: 99,
    async callTool({ name, arguments: args }) {
      assert.equal(args.session, 'session');
      switch (name) {
        case 'list_apps': return { structuredContent: { apps: [appRecord, { ...appRecord, pid: 99, name: 'Host' }] } };
        case 'list_windows': return { structuredContent: { windows: [windowRecord, { ...windowRecord, window_id: 8, minimized: true }] } };
        case 'get_window_state': return { structuredContent: {
          pid: 42, window_id: wrongWindow ? 4 : 7, window_title: 'Document',
          elements: [
            { role: 'Text', title: 'Subject', element_token: 'subject', enabled: true, value: 'Reminder' },
            { role: 'Password', title: 'Password', element_token: 'password', enabled: true, value: 'secret' },
          ],
        } };
        default: inputCalls.push({ name, args }); return { structuredContent: { effect: 'verified' } };
      }
    },
  });
  // Capture only the server configuration. The handlers, desktop adapter and authorization are real.
  const server = createComputerUseMcpServer({ createMcpToolServer: config => config, driver,
    authorize({ target }) { if (target.window && target.window !== '7') throw new Error('Window is outside the grant.'); },
    approve(details) { approvals.push(details.name); return permit; },
  });
  const call = (name, args) => server.tools.find(tool => tool.name === name).handler({ args, ctx: {} });
  return { driver, call, inputCalls, approvals };
}

test('publishes visible apps and windows while suppressing protected values', async () => {
  const { call } = fixture();
  const [{ id: app, name }] = await call('list_apps', {});
  assert.equal(name, 'Editor');
  assert.deepEqual(await call('list_windows', { app }), [{ id: '7', title: 'Document' }]);
  const { elements } = await call('snapshot', { app, window: '7' });
  assert.deepEqual(elements.map(({ id, value }) => [id, value]), [['subject', 'Reminder'], ['password', undefined]]);
});

test('requires approval and revalidates the requested element before sending input', async () => {
  const { call, inputCalls, approvals } = fixture();
  const [{ id: app }] = await call('list_apps', {});
  const args = { app, window: '7', element: 'subject', text: 'Update' };
  assert.deepEqual(await call('type_text', args), { status: 'accepted' });
  assert.deepEqual(approvals, ['type_text']);
  assert.deepEqual(inputCalls, [{ name: 'type_text', args: {
    pid: 42, window_id: 7, element_token: 'subject', delivery_mode: 'background', text: 'Update', session: 'session',
  } }]);
  await assert.rejects(call('type_text', { ...args, element: 'password' }), /unprotected element/);
  await assert.rejects(call('type_text', { ...args, window: '8' }), /outside the grant/);
  assert.equal(inputCalls.length, 1);
});

test('fails closed when the desktop driver returns the wrong window or permission is denied', async () => {
  const mismatched = fixture({ wrongWindow: true });
  const [{ id: app }] = await mismatched.call('list_apps', {});
  await assert.rejects(mismatched.call('snapshot', { app, window: '7' }), /could not verify/);
  const denied = fixture({ permit: false });
  await assert.rejects(denied.call('click', { app, window: '7', element: 'subject' }), /not approved/);
  assert.deepEqual(denied.inputCalls, []);
});
