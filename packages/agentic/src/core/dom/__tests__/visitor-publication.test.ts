import { afterEach, expect, it, vi } from 'vitest';
import { createDomPageDriver } from '../dom-page-driver.js';
const roots: HTMLElement[] = [];
function setup(markup: string) {
  const root = document.createElement('main'); root.innerHTML = markup; root.dataset.agentPublication = 'rev'; document.body.append(root); roots.push(root);
  const publication = { revision: 'rev', elements: [
    { handle: 'panel', action: 'read' as const }, { handle: 'toggle', action: 'menu' as const },
    { handle: 'secret', action: 'fill' as const }, { handle: 'submit', action: 'submit' as const },
  ] };
  return { root, driver: createDomPageDriver({ root, pages: {} }, { publication }) };
}
afterEach(() => roots.splice(0).forEach(root => root.remove()));
it('publication hides unmarked, duplicate, private, hidden and credential handles on every read', async () => {
  const { driver } = setup('<section data-agent-element="panel">Public<span hidden>Hidden</span><span style="display:none">CSS secret</span><span data-agent-private>Private</span><input value="secret" type="password"></section><button data-agent-element="toggle">One</button><button data-agent-element="toggle">Two</button><input data-agent-element="secret" type="password" value="hunter2"><p data-agent-element="unmarked">Unmarked</p>');
  expect((await driver.findElements({})).map(e => e.handle)).toEqual(['panel']);
  const state = await driver.describeState!({ handle: 'panel' });
  expect(state?.text).toBe('Public');
  expect(await driver.describeState!({ handle: 'secret' })).toBeNull();
  await expect(driver.click({ handle: 'toggle' })).rejects.toThrow('no element published as "toggle" on this page');
  await expect(driver.fill({ handle: 'secret', text: 'x' })).rejects.toThrow('no element published as "secret" on this page');
});
it('rechecks identity, visibility, action class and publication revision before effects', async () => {
  const { root, driver } = setup('<button type="button" data-agent-element="toggle">Menu</button><section data-agent-element="panel">Content</section>');
  const clicked = vi.fn(); root.firstElementChild!.addEventListener('click', clicked);
  await driver.click({ handle: 'toggle' }); expect(clicked).toHaveBeenCalledTimes(1);
  await expect(driver.click({ handle: 'panel' })).rejects.toThrow('Published action unavailable');
  root.firstElementChild!.setAttribute('hidden', '');
  await expect(driver.click({ handle: 'toggle' })).rejects.toThrow('no element published as "toggle" on this page');
  root.firstElementChild!.removeAttribute('hidden');
  root.firstElementChild!.replaceWith(root.firstElementChild!.cloneNode(true));
  await expect(driver.click({ handle: 'toggle' })).rejects.toThrow('no element published as "toggle" on this page');
  root.dataset.agentPublication = 'new';
  expect(await driver.findElements({})).toEqual([]);
});
it('never follows links through click, and rejects a submitter whose form target changed', async () => {
  const { root, driver } = setup('<a href="/admin" data-agent-element="toggle">Link</a><form action="/contact"><button data-agent-element="submit">Send</button></form>');
  await expect(driver.click({ handle: 'toggle' })).rejects.toThrow('Published action unavailable');
  root.querySelector('form')!.action = '/admin';
  await expect(driver.click({ handle: 'submit' })).rejects.toThrow('no element published as "submit" on this page');
});
it('cancellation during observation prevents the later effect', async () => {
  const { root, driver } = setup('<button type="button" data-agent-element="toggle">Menu</button>');
  const { executePageCapability } = await import('../../page-executor.js');
  const effect = vi.fn(); root.firstElementChild!.addEventListener('click', effect);
  await executePageCapability({ driver, capabilityId: 'page.click', input: { handle: 'toggle' } });
  expect(effect).toHaveBeenCalledTimes(1);
  const controller = new AbortController();
  const click = vi.fn(driver.click.bind(driver));
  const describe = driver.describeState!.bind(driver);
  const observed = vi.fn(async (...args: Parameters<typeof describe>) => {
    const result = await describe(...args); controller.abort(); return result;
  });
  const guarded = { ...driver, click, describeState: observed };
  await expect(executePageCapability({ driver: guarded, capabilityId: 'page.click', input: { handle: 'toggle' } }, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });  // jsdom's AbortSignal has no `reason`, so assert the standard abort error name
  expect(observed).toHaveBeenCalledTimes(1);
  expect(controller.signal.aborted).toBe(true);
  expect(click).not.toHaveBeenCalled();
  expect(effect).toHaveBeenCalledTimes(1);
});
it('native submit can acknowledge acceptance before its effect, and rechecks the target afterwards', async () => {
  const root = document.createElement('main'); root.dataset.agentPublication = 'rev';
  root.innerHTML = '<form action="/contact"><button type="submit" data-agent-element="send">Send</button></form>';
  document.body.append(root); roots.push(root);
  let effect: (() => Promise<void>) | undefined;
  let submitted = 0;
  root.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); submitted++; });
  const driver = createDomPageDriver({ root, pages: {} }, { publication: { revision: 'rev', elements: [
    { handle: 'send', action: 'submit', target: { action: '/contact', method: 'get' } },
  ] }, deferSubmit: ({ execute }) => { effect = execute; } });
  await driver.click({ handle: 'send' });
  expect(submitted).toBe(0); expect(effect).toBeTypeOf('function');
  root.querySelector('form')!.action = '/admin';
  await expect(effect!()).rejects.toThrow('no element published as "send" on this page'); expect(submitted).toBe(0);
});
it.each([
  ['<button type="submit" data-agent-element="send">Send</button>'],
  ['<input type="submit" value="Send" data-agent-element="send">'],
])('a deferred native submit %s executed against the unchanged submitter submits exactly once', async (submitter) => {
  const { root, driver, submitted, effect } = deferredSubmitSetup(submitter);
  await driver.click({ handle: 'send' });
  expect(submitted()).toBe(0);
  await effect()!();
  expect(submitted()).toBe(1);
  expect(root.querySelector('[data-agent-element="send"]')!.isConnected).toBe(true);
});
it('a deferred native submit refuses when a same-handle submitter replaced the accepted one', async () => {
  const { root, driver, submitted, effect } = deferredSubmitSetup();
  await driver.click({ handle: 'send' });
  const accepted = root.querySelector('button')!;
  accepted.replaceWith(accepted.cloneNode(true));
  await expect(effect()!()).rejects.toThrow(new Error('Submission target changed'));
  expect(submitted()).toBe(0);
});
it('a published submitter refuses a form carrying a hidden field, whose labels list is null', async () => {
  const root = document.createElement('main'); root.dataset.agentPublication = 'rev';
  root.innerHTML = '<form action="/contact"><input type="hidden" name="ref" value="home"><button type="submit" data-agent-element="send">Send</button></form>';
  document.body.append(root); roots.push(root);
  expect(root.querySelector('input')!.labels).toBeNull();
  let submitted = 0;
  root.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); submitted++; });
  const driver = createDomPageDriver({ root, pages: {} }, { publication: { revision: 'rev', elements: [
    { handle: 'send', action: 'submit', target: { action: '/contact', method: 'get' } },
  ] } });
  await expect(driver.click({ handle: 'send' })).rejects.toThrow(new Error('Published action unavailable'));
  expect(submitted).toBe(0);
});
function deferredSubmitSetup(submitter = '<button type="submit" data-agent-element="send">Send</button>') {
  const root = document.createElement('main');
  root.innerHTML = `<form action="/contact">${submitter}</form>`;
  document.body.append(root); roots.push(root);
  let effect: (() => Promise<void>) | undefined;
  let submitted = 0;
  root.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); submitted++; });
  const driver = createDomPageDriver({ root, pages: {} }, { deferSubmit: ({ execute }) => { effect = execute; } });
  return { root, driver, submitted: () => submitted, effect: () => effect };
}
it('published submitters cannot submit unmarked credential or payment controls', async () => {
  for (const field of ['<input type="password" name="password">', '<input autocomplete="cc-number" name="number">']) {
    const root = document.createElement('main'); root.dataset.agentPublication = 'rev';
    root.innerHTML = `<form action="/contact">${field}<button type="submit" data-agent-element="send">Send</button></form>`;
    document.body.append(root); roots.push(root);
    const submit = vi.fn((event: Event) => event.preventDefault()); root.querySelector('form')!.addEventListener('submit', submit);
    const driver = createDomPageDriver({ root, pages: {} }, { publication: { revision: 'rev', elements: [
      { handle: 'send', action: 'submit', target: { action: '/contact', method: 'get' } },
    ] } });
    await expect(driver.click({ handle: 'send' })).rejects.toThrow('Published action unavailable'); expect(submit).not.toHaveBeenCalled();
  }
});
it('payment autocomplete protects dropdown reads and selection as well as text fields', async () => {
  const root = document.createElement('main'); root.dataset.agentPublication = 'rev';
  root.innerHTML = '<select data-agent-element="expiry" autocomplete="cc-exp-month"><option>January</option></select>';
  document.body.append(root); roots.push(root);
  const driver = createDomPageDriver({ root, pages: {} }, { publication: { revision: 'rev', elements: [{ handle: 'expiry', action: 'select' }] } });
  expect(await driver.findElements({})).toEqual([]);
  expect(await driver.describeState!({ handle: 'expiry' })).toBeNull();
  await expect(driver.selectOption({ handle: 'expiry', option: 'January' })).rejects.toThrow('no element published as "expiry" on this page');
});


it('a publication never authorizes an untagged descendant action through a read region', async () => {
  const { root, driver } = setup('<section data-agent-element="panel"><button>Reveal</button></section>');
  const clicked = vi.fn(); root.querySelector('button')!.addEventListener('click', clicked);
  await expect(driver.click({ handle: 'panel' })).rejects.toThrow('Published action unavailable');
  expect(clicked).not.toHaveBeenCalled();
});

it('published controls still refuse disabled-fieldset and active-modal background effects', async () => {
  const { root, driver } = setup('<fieldset disabled><button data-agent-element="toggle">Open</button></fieldset>');
  const clicked = vi.fn(); root.querySelector('button')!.addEventListener('click', clicked);
  await expect(driver.click({ handle: 'toggle' })).rejects.toThrow(/disabled/);
  root.querySelector('fieldset')!.removeAttribute('disabled');
  root.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true">Human modal</div>');
  await expect(driver.click({ handle: 'toggle' })).rejects.toThrow(/modal/);
  expect(clicked).not.toHaveBeenCalled();
});

it.each([
  ['<label><input type="checkbox" id="other"><div role="switch" aria-checked="false" data-agent-element="secret">On</div></label>'],
  ['<input type="checkbox" id="other"><label for="other"><span><div role="switch" aria-checked="false" data-agent-element="secret">On</div></span></label>'],
])('never changes an unpublished control through a label around a published switch: %s', async (markup) => {
  const { root, driver } = setup(markup);
  await expect(driver.setChecked!({ handle: 'secret', checked: true })).rejects.toThrow('Published action unavailable');
  expect(root.querySelector<HTMLInputElement>('#other')!.checked).toBe(false);
});

it('selects a published radio only when the radio it would clear is published for filling', async () => {
  const { root, driver } = setup('<input type="radio" name="plan" id="current" checked><input type="radio" name="plan" data-agent-element="secret">');
  await expect(driver.setChecked!({ handle: 'secret', checked: true })).rejects.toThrow('Published action unavailable');
  const current = root.querySelector<HTMLInputElement>('#current')!;
  expect(current.checked).toBe(true);
  current.checked = false;
  await expect(driver.setChecked!({ handle: 'secret', checked: true })).resolves.toEqual({ checked: true, changed: true });
});

it.each([
  ['<input type="checkbox" data-agent-element="toggle">'],
  ['<input type="radio" data-agent-element="toggle">'],
  ['<button type="button" role="switch" aria-checked="false" data-agent-element="toggle">Alerts</button>'],
  ['<label data-agent-element="toggle"><input type="checkbox">Alerts</label>'],
  ['<label><input type="checkbox"><span data-agent-element="toggle">Alerts</span></label>'],
])('page.click never changes a checked state for a visitor: %s', async (markup) => {
  const { root, driver } = setup(markup);
  const clicked = vi.fn(); root.addEventListener('click', clicked);
  await expect(driver.click({ handle: 'toggle' })).rejects.toThrow('use page.set_checked');
  expect(clicked).not.toHaveBeenCalled();
});

it('page.click still toggles a checkbox for a driver without a publication', async () => {
  const { root } = setup('<input type="checkbox" data-agent-element="toggle">');
  await createDomPageDriver({ root, pages: {} }).click({ handle: 'toggle' });
  expect(root.querySelector('input')!.checked).toBe(true);
});
