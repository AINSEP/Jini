import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createAgentPluginPageHandler } from '@jini-ai/http-kit/agent-plugin-pages';
import { readAgentPluginAsset, readAgentPluginHtmlFragment } from '@jini-ai/agent-plugins/html-fragment';
import { createAgentPluginLayout, createAgentPluginLifecycle } from '@jini-ai/agent-plugins/lifecycle';
import {
  createAgentPluginToolProjection, createIssuedTokenMemories, defineAgentPluginToolContribution,
} from '@jini-ai/agent-plugins/lifecycle/tools';
import { JSDOM } from 'jsdom';
import { createPluginContributionRegistry, pluginToolIdFor } from '@jini-ai/plugins/host';
import { init, parse } from 'es-module-lexer';
import { forceRemove } from '../../dist/lifecycle/__tests__/fixtures/force-remove.js';
import { ports } from '../../dist/lifecycle/__tests__/test-support.js';
import { emptyCatalog, mountEmptyOffice } from './empty-host.mjs';
import docTool from '../tools/list-docs.mjs';
import sheetTool from '../tools/list-spreadsheets.mjs';
import toolManifest from '../jini-agent-tools.json' with { type: 'json' };
import manifest from '../plugin.json' with { type: 'json' };

const page = manifest.extensions.jini.page;
const html = await readFile(new URL('../' + page.html, import.meta.url), 'utf8');
const workspaceId = 'workspace';
const pluginId = 'office';

async function install(t) {
  const root = await mkdtemp(join(tmpdir(), 'office-plugin-'));
  t.after(() => forceRemove(root));
  const layout = createAgentPluginLayout({ root });
  const lifecycle = createAgentPluginLifecycle({ ...ports, layout });
  const archive = await lifecycle.packAgentPluginDirectory({ sourceDir: fileURLToPath(new URL('../', import.meta.url)) });
  await lifecycle.installAgentPlugin({
    layout, workspaceId, archive: archive.bytes, expectedSha256: archive.sha256,
    archiveReader: lifecycle.createBundledSourceArchiveReader({}),
  });
  await lifecycle.recordBundledAgentPluginDigests({
    workspaceRoot: layout.forWorkspace({ workspaceId }).root,
    seeded: [{ pluginId, archiveDigest: archive.sha256 }],
  });
  await lifecycle.setAgentPluginEnabled({ workspaceId, pluginId, enabled: true, actor: 'owner' });
  return lifecycle;
}

test('serves the active Office fragment and assets through the shared page handler', async t => {
  const lifecycle = await install(t);
  const handle = createAgentPluginPageHandler({ ports: {
    findTrustedPluginPackages: lifecycle.findTrustedPluginPackages,
    readFragment: readAgentPluginHtmlFragment,
    readAsset: readAgentPluginAsset,
  } });
  const input = { workspaceId, pluginId };
  const response = await handle(input);
  assert.equal(response.status, 200);
  const { value } = await response.json();
  assert.match(value.html, /^<div data-jini-plugin="office">/);
  const prefix = '/api/agent-plugins/pages/office/assets/';
  const assets = new Map(await Promise.all(value.assets.map(async url => {
    assert.ok(url.startsWith(prefix));
    const assetPath = url.slice(prefix.length);
    const asset = await handle({ ...input, assetPath });
    assert.equal(asset.status, 200, assetPath);
    return [assetPath, await asset.text()];
  })));
  assert.match(assets.get('ui/styles.css'), /@layer jini-plugin/);
  // The list page's search icon sits inside the box that the label draws.
  assert.match(assets.get('ui/styles.css'), /\.jini-office-search \.jini-office-input \{ border: 0; \}/);
  assert.match(assets.get('pdf/page.js'), /pdf\.bundle\.js/);
  assert.match(assets.get('pdf/ui/pdf.bundle.js'), /createPdfPageAdapter/);
  assert.match(assets.get('slides/styles.css'), /--jini-office-slides-cover-bg/);
  assert.match(assets.get('slides/page.js'), /import\('\.\/slides\.bundle\.js'\)/);
  assert.ok(assets.get('slides/slides.bundle.js').includes('mountSlides'));
  assert.match(assets.get('spreadsheets/page.js'), /sheet-chrome\.bundle\.js/);
  assert.ok(assets.get('slides/sheet-chrome.bundle.js').includes('mountSheetMenuRow'));
  // Every import a browser would follow from a served module has to name another served asset.
  await init;
  for (const [assetPath, source] of assets) {
    if (!assetPath.endsWith('.js')) continue;
    for (const { n } of parse(source, assetPath)[0]) {
      if (!n || !/^\.{1,2}\//.test(n)) continue;
      const target = new URL(n, new URL(assetPath, 'http://host/')).pathname.slice(1);
      assert.ok(!target.endsWith('.mjs'), `${assetPath} still imports ${n}`);
      assert.ok(assets.has(target), `${assetPath} imports undeclared ${n}`);
    }
  }
  for (const { asset } of Object.values(page.subpages)) {
    const served = asset.replace(/\.mjs$/, '.js');
    assert.ok(assets.has(served), served);
    assert.ok(assets.get('ui/office.js').includes('../' + served), served);
  }
  assert.equal((await handle({ ...input, workspaceId: 'another-workspace' })).status, 404);
  assert.equal((await handle({ ...input, assetPath: 'plugin.json' })).status, 404);
  await lifecycle.setAgentPluginEnabled({ workspaceId, pluginId, enabled: false, actor: 'owner' });
  assert.equal((await handle(input)).status, 404);
});

test('mounts every declared route in a CSS-free host and calls the registered catalog tools', async t => {
  const lifecycle = await install(t);
  const definition = defineAgentPluginToolContribution({ filename: 'jini-agent-tools.json' });
  const { items, refusals } = await lifecycle.loadPluginContributions({ workspaceId, definition });
  assert.deepEqual(refusals, []);
  assert.deepEqual(items.map(item => item.descriptor.name), toolManifest.tools.map(tool => tool.name));
  const registry = createPluginContributionRegistry({});
  const projection = createAgentPluginToolProjection({
    registry, toolIdFor: pluginToolIdFor, issuedTokens: createIssuedTokenMemories(), capabilities: () => ({}),
  });
  const documents = {
    invoke({ id, input }) {
      assert.equal(id, 'doc.read');
      assert.deepEqual(input, {});
      return { text: 'Stored document', revision: 3, savedRevision: 3, pending: 0 };
    },
  };
  const notes = { invoke: ({ id, input }) => {
    assert.equal(id, 'note.list');
    assert.deepEqual(input, { query: '' });
    return { notes: [], truncated: false };
  } };
  const stickies = { invoke: ({ id }) => {
    assert.equal(id, 'stickies.list');
    return { items: [], total: 0, desktopAvailable: false };
  } };
  const loaded = items.map(item => ({ ...item, module: item.module.withWorkspace({ catalog: emptyCatalog, documents, notes, stickies }) }));
  assert.deepEqual(projection.sync({ loaded, refusals }).refusals, []);
  const docRead = registry.list({})[0].tools.find(tool => tool.name === 'doc_read');
  assert.deepEqual(await docRead.handler({ pluginId, auth: { workspaceId }, input: {} }), {
    text: 'Stored document', revision: 3, savedRevision: 3, pending: 0,
  });
  const calls = [];
  const invoke = async (name, input) => {
    const tool = registry.list({})[0].tools.find(tool => tool.name === name);
    assert.equal(tool.effect, 'read');
    const reply = await tool.handler({ pluginId, auth: { workspaceId }, input });
    const rows = reply.notes ?? reply.items ?? reply;
    assert.deepEqual(rows, []);
    calls.push(name);
    return rows;
  };
  const { root, office } = mountEmptyOffice({ html, subpages: page.subpages, invoke, options: { locale: 'es' } });
  t.after(office.destroy);
  await office.ready;
  assert.equal(root.querySelector('[role="status"]').textContent, 'No se encontraron archivos');
  assert.equal(root.querySelector('button[aria-current="page"]').textContent, 'Documentos');
  for (const [piece, { views }] of Object.entries(page.subpages)) {
    const descriptor = await import('@jini-ai/agent-plugins/office/' + piece);
    assert.deepEqual(descriptor.default.views, views);
    for (const view of views) {
      await office.open(piece, view);
      assert.equal(root.querySelector('.jini-office-page').dataset.piece, piece);
      assert.equal(root.querySelector('.jini-office-page').dataset.view, view);
    }
  }
  assert.deepEqual(calls, ['doc_list', 'doc_list', 'doc_list', 'sheet_list', 'sheet_list', 'note_list', 'note_list', 'stickies_list', 'stickies_list']);
  assert.equal(root.ownerDocument.styleSheets.length, 0);
  assert.equal(root.querySelectorAll('[style]').length, 0);
});

test('keeps catalog filters, full results and coded adapter errors', async () => {
  const signal = new AbortController().signal;
  const rows = Array.from({ length: 151 }, (_, i) => ({ ref: String(i), title: 'Budget', revision: 2 }));
  const catalog = {
    list(input) {
      assert.deepEqual(input, { piece: 'docs', search: 'Budget', trash: false, signal });
      return rows;
    },
  };
  assert.equal(await docTool.withWorkspace({ catalog }).invoke({ input: { search: 'Budget', query: 'ignored', trash: false }, signal }), rows);
  assert.deepEqual(await sheetTool.invoke({ input: {} }), {
    error: { code: 'OFFICE_CATALOG_UNAVAILABLE', message: 'The host has not connected an Office catalog.' },
  });
  const invalid = Object.assign(new Error('Choose a valid catalog range.'), { name: 'OfficeError', code: 'invalid-range' });
  const failing = docTool.withWorkspace({ catalog: { list: () => { throw invalid; } } });
  assert.deepEqual(await failing.invoke({ input: {} }), { error: { code: invalid.code, message: invalid.message } });
  assert.deepEqual(await failing.invoke({ input: {}, signal: AbortSignal.abort() }), {
    error: { code: 'ABORTED', message: 'The Office catalog request was cancelled.' },
  });
});

test('cancels old mounts and supports piece omissions and host locale injection', async t => {
  const contexts = [];
  const pending = Promise.withResolvers();
  let disposed = 0;
  const loaders = {
    docs: async () => ({ mount: context => {
      contexts.push(context);
      return pending.promise;
    } }),
    slides: async () => ({ mount: context => { contexts.push(context); } }),
  };
  const { root, office } = mountEmptyOffice({ html, subpages: page.subpages, options: {
    loaders, disabledPieces: ['pdf'], locale: 'en-GB',
    translate: (text, locale) => text === 'Slides' ? 'Presentation ' + locale : undefined,
  } });
  t.after(office.destroy);
  await Promise.resolve();
  assert.equal(contexts[0].route.piece, 'docs');
  await office.open('slides', 'presenter', { ref: 'a' });
  assert.deepEqual(contexts[1].route, { piece: 'slides', view: 'presenter', params: { ref: 'a' } });
  assert.equal(contexts[1].locale, 'en-GB');
  assert.equal(contexts[1].t('Slides'), 'Presentation en-GB');
  assert.equal(contexts[0].signal.aborted, true);
  pending.resolve(() => { disposed += 1; });
  await office.ready;
  assert.equal(disposed, 1);
  assert.equal(root.querySelector('[data-piece="pdf"]'), null);
  assert.equal((await office.open('pdf')).code, 'OFFICE_PAGE_NOT_FOUND');
  await office.open('notes');
  assert.equal(root.querySelector('[role="alert"]').dataset.code, 'OFFICE_PAGE_ADAPTER_UNAVAILABLE');
});

test('retains the legacy catalog inputs alongside uncapped runtime schemas', async () => {
  const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
  const legacy = await readJson('./legacy-catalog-schemas.json');
  const { tools } = await readJson('../jini-agent-tools.json');
  for (const { name, inputSchema } of tools.filter(tool => ['doc_list', 'sheet_list'].includes(tool.name))) {
    const original = legacy[name.replace('_', '.')];
    assert.equal(original.properties.search.maxLength, 240);
    assert.equal(original.properties.query.maxLength, 240);
    delete original.properties.search.maxLength;
    delete original.properties.query.maxLength;
    assert.deepEqual(inputSchema, original);
  }
});

test('the packaged Slides page draws its controls as icons', async t => {
  const dom = new JSDOM('<main></main>', { url: 'https://example.test/' });
  const names = ['window', 'document', 'navigator', 'location', 'Element', 'HTMLElement', 'Node', 'MutationObserver'];
  const before = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of names) {
    Object.defineProperty(globalThis, name, { value: name === 'window' ? dom.window : dom.window[name], configurable: true });
  }
  dom.window.HTMLCanvasElement.prototype.getContext = () => null;
  const deck = {
    id: '00000000-0000-4000-8000-000000000001', revision: 1, title: 'Deck', theme: 'paper', canUndo: false,
    slides: [{ id: '00000000-0000-4000-8000-000000000002', content: { layout: 'bullets', title: 'One', notes: '', bullets: [] } }],
  };
  const { mountSlides } = await import('../slides/slides.bundle.mjs');
  const mounted = mountSlides({ root: dom.window.document.querySelector('main'), initialHash: `#/slides/${deck.id}`, invoke: async () => deck });
  t.after(() => {
    mounted.destroy();
    names.forEach((name, index) => before[index] ? Object.defineProperty(globalThis, name, before[index]) : delete globalThis[name]);
  });
  let button;
  for (let attempt = 0; !button && attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    button = dom.window.document.querySelector('button[aria-label="Add slide"]');
  }
  assert.ok(button?.querySelector('svg'));
  assert.equal(button.textContent, '');
});

test('waits for a closing page to save and shows a failed save', async t => {
  const failures = [];
  for (const onSaveFailed of [undefined, failure => failures.push(failure)]) {
    const saving = Promise.withResolvers();
    let opened = 0;
    const loaders = {
      docs: async () => ({ mount: ({ onLeaveSave }) => {
        opened += 1;
        return () => { if (opened === 1) onLeaveSave(saving.promise, { id: 'doc-1', title: 'Plan' }); };
      } }),
      slides: async () => ({ mount: () => {} }),
    };
    const { root, office } = mountEmptyOffice({ html, subpages: page.subpages, options: { loaders, onSaveFailed } });
    t.after(office.destroy);
    await office.ready;
    await office.open('slides');
    const reopened = office.open('docs');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(opened, 1);
    saving.reject(Object.assign(new Error('Someone else changed it.'), { code: 'revision-conflict' }));
    await reopened;
    assert.equal(opened, 2);
    const alert = root.querySelector('[role="alert"]');
    assert.equal(alert?.dataset.code, onSaveFailed ? undefined : 'revision-conflict');
    if (!onSaveFailed) assert.match(alert.textContent, /^Plan: .*not saved.*Someone else changed it/);
  }
  assert.deepEqual(failures, [{ piece: 'docs', code: 'revision-conflict', message: 'Someone else changed it.', id: 'doc-1', title: 'Plan' }]);
});

test('opens a page again when its last save hangs or closing it throws', async t => {
  const failures = [];
  const mountPages = closeFirst => {
    let opened = 0;
    const loaders = {
      docs: async () => ({ mount: context => {
        opened += 1;
        return opened === 1 ? () => closeFirst(context) : () => {};
      } }),
      slides: async () => ({ mount: () => {} }),
    };
    const { office } = mountEmptyOffice({ html, subpages: page.subpages, options: { loaders, onSaveFailed: failure => failures.push(failure) } });
    t.after(office.destroy);
    return { office, opened: () => opened };
  };

  const throwing = mountPages(() => { throw new Error('Closing broke.'); });
  await throwing.office.ready;
  await throwing.office.open('slides');
  await throwing.office.open('docs');
  assert.equal(throwing.opened(), 2);
  assert.deepEqual(failures.splice(0), [{ piece: 'docs', code: 'OFFICE_SAVE_FAILED', message: 'Closing broke.', id: undefined, title: undefined }]);

  const hanging = Promise.withResolvers();
  const slow = mountPages(({ onLeaveSave }) => onLeaveSave(hanging.promise));
  await slow.office.ready;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await slow.office.open('slides');
  const reopened = slow.office.open('docs');
  t.mock.timers.tick(9_999);
  assert.equal(slow.opened(), 1);
  t.mock.timers.tick(1);
  await reopened;
  assert.equal(slow.opened(), 2);
  hanging.reject(new Error('Too late to matter.'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(failures.map(({ code }) => code), ['OFFICE_SAVE_TIMEOUT']);
});

/** Asks the window to close, and says whether the close was refused. */
function refusesClose(window) {
  const event = new window.Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

test('holds the window for unsaved edits and lets a failed or hung save go', async t => {
  let dirty = false;
  let edits = 0;
  const saves = [];
  const guard = { unsaved: () => dirty, version: () => edits, save: () => {
    saves.push(Promise.withResolvers());
    return saves.at(-1).promise;
  } };
  const loaders = { docs: async () => ({ mount: ({ guardClose }) => { guardClose(guard); } }) };
  const { root, office } = mountEmptyOffice({ html, subpages: page.subpages, options: { loaders } });
  t.after(office.destroy);
  await office.ready;
  const window = root.ownerDocument.defaultView;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const edit = () => { dirty = true; edits += 1; };

  assert.equal(refusesClose(window), false);
  edit();
  assert.equal(refusesClose(window), true);
  assert.equal(refusesClose(window), true);
  assert.equal(saves.length, 1);
  saves[0].reject(new Error('Offline.'));
  await settle();
  assert.equal(refusesClose(window), false);
  assert.equal(saves.length, 1);

  edit();
  assert.equal(refusesClose(window), true);
  // A save that ends without writing counts as failed.
  saves[1].resolve();
  await settle();
  assert.equal(refusesClose(window), false);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  edit();
  assert.equal(refusesClose(window), true);
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(refusesClose(window), false);

  edit();
  assert.equal(refusesClose(window), true);
  dirty = false;
  saves[3].resolve();
  await settle();
  assert.equal(refusesClose(window), false);

  edit();
  office.destroy();
  assert.equal(refusesClose(window), false);
  assert.equal(saves.length, 4);
});

test('holds the window while a page that was left is still saving', async t => {
  const saving = Promise.withResolvers();
  const loaders = {
    docs: async () => ({ mount: ({ onLeaveSave }) => () => onLeaveSave(saving.promise) }),
    slides: async () => ({ mount: () => {} }),
  };
  const { root, office } = mountEmptyOffice({ html, subpages: page.subpages, options: { loaders } });
  t.after(office.destroy);
  await office.ready;
  const window = root.ownerDocument.defaultView;
  await office.open('slides');
  assert.equal(refusesClose(window), true);
  saving.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refusesClose(window), false);
});

test('the shared file row keeps a bounded tab history and opens imported PDFs as separate tabs', async t => {
  let imported;
  const invoke = async () => [];
  const { root, office } = mountEmptyOffice({ html, subpages: page.subpages, invoke, options: {
    importFiles: { pdf: { accept: '.pdf', async import(files) {
      imported = files.map(file => file.name);
      return imported.map(name => ({ ref: name, title: name }));
    } } },
  } });
  t.after(office.destroy);
  await office.ready;
  for (let n = 1; n <= 31; n++) {
    assert.equal(await office.view({ piece: 'docs', ref: String(n), title: `Document ${n}` }), true);
  }
  assert.equal(office.openFiles().length, 30);
  assert.equal(office.openFiles()[0].ref, '2');
  assert.equal(office.openFiles().at(-1).active, true);
  root.querySelector('.jini-office-tabs button:nth-child(2)').click();
  const { File, Event } = root.ownerDocument.defaultView;
  const picker = root.querySelector('input[type=file]');
  assert.equal(picker.multiple, true);
  Object.defineProperty(picker, 'files', { value: [new File([], 'one.pdf'), new File([], 'two.pdf')] });
  picker.dispatchEvent(new Event('change'));
  await Promise.resolve();
  assert.deepEqual(imported, ['one.pdf', 'two.pdf']);
  assert.deepEqual(office.openFiles().slice(-2).map(({ ref, active }) => ({ ref, active })), [
    { ref: 'one.pdf', active: false }, { ref: 'two.pdf', active: true },
  ]);
  assert.deepEqual([...root.querySelector('.jini-office-tabs').children].slice(0, 2).map(el => el.textContent), ['Folders', 'Add']);
  root.querySelector('.jini-office-tabs button:last-child').click();
  assert.equal(office.openFiles().some(file => file.ref === 'two.pdf'), false);
});
