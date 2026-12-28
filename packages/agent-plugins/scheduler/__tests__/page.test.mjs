import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { mountScheduler } from '../ui/scheduler.mjs';

async function mount(options) {
  const { window } = new JSDOM('<section></section>');
  globalThis.FormData = window.FormData;
  // jsdom listeners accept only jsdom's own abort signals.
  globalThis.AbortController = window.AbortController;
  const root = window.document.querySelector('section');
  const calls = [];
  const row = { id: 'job', revision: 1, name: 'Brief', enabled: true, schedule: { kind: 'hourly', minute: 5 },
    spend: { autoPay: true, per: 'run' }, limits: { costMicros: 5 } };
  const replies = { context: { timeZone: 'UTC', handlers: [{ kind: 'agent-run', label: 'Agent job' }] }, list: { schedules: [row] } };
  const invoke = async (name, input) => { calls.push([name, input]); return replies[name.slice('scheduler_'.length)] ?? {}; };
  const rules = { checkedScheduleValue: () => row.schedule };
  const page = mountScheduler({ root, invoke, rules }, options);
  await page.ready;
  return { window, root, calls, page };
}

test('without run limits the page has no auto-pay box and saves no spending settings', async () => {
  const { window, root, calls, page } = await mount({ showRunLimits: false });
  assert.equal(root.querySelector('[name="autoPay"]'), null);
  [...root.querySelectorAll('li button')].find(button => button.textContent === 'Edit').click();
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await new Promise(resolve => setImmediate(resolve));
  const [, input] = calls.find(([name]) => name === 'scheduler_update');
  assert.equal('spend' in input.patch, false);
  assert.equal('limits' in input.patch, false);
  page.dispose();
});

test('run limits are shown by default', async () => {
  const { root, page } = await mount();
  assert.ok(root.querySelector('[name="autoPay"]'));
  page.dispose();
});

test('a host translate function covers visible, empty and aria text', async () => {
  const { root, page } = await mount({ locale: 'es', translate: key => (key === 'Scheduler' ? 'Planner <b>' : undefined) });
  assert.equal(root.getAttribute('aria-label'), 'Planner <b>');
  assert.equal(root.querySelector('h2').textContent, 'Planner <b>');
  assert.equal(root.querySelector('[data-list]').getAttribute('aria-label'), 'Programaciones');
  assert.ok([...root.querySelectorAll('li span')].some(span => span.textContent === 'Aún no hay ejecuciones'));
  page.dispose();
});

test('the flow builder keeps ordered steps and existing agent job settings', async () => {
  const { window, root, calls, page } = await mount();
  root.querySelector('[data-new]').click();
  const form = root.querySelector('form');
  const { job, input } = form.elements;
  job.value = 'agent-run';
  job.dispatchEvent(new window.Event('change'));
  assert.equal(root.querySelector('[data-flow]').hidden, false);
  input.value = JSON.stringify({ prompt: 'Old instructions', notifyWhen: 'judged', model: 'selected' });
  const apply = root.querySelector('[data-apply-flow]');
  apply.click();
  assert.equal(JSON.parse(input.value).prompt, 'Old instructions');
  root.querySelector('[data-steps]').value = 'Read the report\n\nSummarize changes';
  apply.click();
  const flow = JSON.parse(input.value);
  assert.match(flow.prompt, /1\. Read the report\n2\. Summarize changes$/);
  assert.equal(flow.notifyWhen, 'judged');
  assert.equal(flow.model, 'selected');
  form.elements.name.value = 'Review report';
  form.elements.kind.value = 'hourly';
  form.dispatchEvent(new window.Event('input', { bubbles: true }));
  form.elements.minute.value = '5';
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await new Promise(resolve => setImmediate(resolve));
  const [, saved] = calls.find(([name]) => name === 'scheduler_create');
  assert.equal(saved.name, 'Review report');
  assert.deepEqual(saved.job, { kind: 'agent-run', input: flow });
  page.dispose();
});
