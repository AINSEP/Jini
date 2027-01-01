import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createToolRegistry } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import type { DocumentPatch, DocPort } from '../src/docs/types.js';
import { createDocCommands, registerDocImageCommand } from '../src/docs/commands.js';
import { deckRequest, type DeckRequest } from '../src/slides/schema.js';
import { registerSlidesTools } from '../src/slides/tools.js';
import { createMemoryDeckPersistence } from '../src/slides/memory.js';
import { createDeckStore } from '../src/slides/store.js';
import type { DeckPort } from '../src/slides/port.js';
import type { SheetPatch } from '../src/spreadsheets/model.js';
import type { WorkbookPort } from '../src/spreadsheets/repository.js';
import { buildSpreadsheetTools, sheetPatchSchema, sheetRequest, type SpreadsheetToolHost } from '../src/spreadsheets/tools.js';

type Inventory<K extends string> = Record<K, string>;
type EditId = Parameters<ReturnType<typeof createDocCommands>['edit']>[0];

// A full HTML save is an editor transport operation. Assistants edit sections and selections.
const documents = {
  'doc.edit': 'editor: full HTML save',
  'doc.insert_image': 'doc.insert_image',
  'doc.insert': 'doc_insert',
  'doc.replace_section': 'doc_replace_section',
  'doc.rewrite_selection': 'doc_rewrite_selection',
  'doc.replace_text': 'doc_replace_text',
  'doc.format': 'doc_format',
  'doc.page': 'doc_page',
  'doc.insert_element': 'doc_insert_element',
  'doc.remove_element': 'doc_remove_element',
  'doc.edit_table': 'doc_edit_table',
  'doc.move_section': 'doc_move_section',
} satisfies Inventory<DocumentPatch['op'] | EditId>;

// Grid snapshots belong to the editor. Individual cell edits use range writes on the assistant side.
const spreadsheets = {
  'sheet.grid': 'editor: grid snapshot', 'sheet.capture': 'editor: grid capture', 'sheet.edit': 'sheet_set_range',
  'sheet.set_range': 'sheet_set_range', 'sheet.add_rows': 'sheet_add_rows', 'sheet.add_sheet': 'sheet_add_sheet',
  'sheet.add_chart': 'sheet_add_chart', 'sheet.update_chart': 'sheet_update_chart',
  'sheet.copy_range': 'sheet_copy_range', 'sheet.fill': 'sheet_fill', 'sheet.format': 'sheet_format',
  'sheet.manage_sheet': 'sheet_manage_sheet', 'sheet.delete_rows': 'sheet_delete_rows',
  'sheet.delete_columns': 'sheet_delete_columns', 'sheet.recalc': 'sheet_recalc',
  'sheet.insert_rows': 'sheet_insert_rows', 'sheet.insert_columns': 'sheet_insert_columns',
  'sheet.sort_range': 'sheet_sort_range', 'sheet.replace': 'sheet_replace',
  'sheet.add_rule': 'sheet_add_rule', 'sheet.annotate': 'sheet_annotate',
  'sheet.add_image': 'sheet_add_image', 'sheet.remove_feature': 'sheet_remove_feature',
} satisfies Inventory<SheetPatch['op']>;

const localSheets = { list: 'sheet.listLocal', open: 'sheet.openLocal', save: 'sheet.setRange' } satisfies
  Inventory<typeof sheetRequest._output['type']>;

// The editor's preview and chart helpers are frontend-only. Agents inspect a capture and
// submit chart content through the slide update command.
const slides = {
  list: 'deck.list', get: 'deck.get', open: 'deck.open', create: 'deck.create',
  add_slide: 'deck.add_slide', update_slide: 'deck.update_slide', apply_theme: 'deck.apply_theme',
  rename: 'deck.rename', move_slide: 'deck.move_slide', remove_slide: 'deck.remove_slide',
  duplicate_slide: 'deck.duplicate_slide', move_to: 'deck.move_to', replace_text: 'deck.replace_text',
  set_style: 'deck.set_style', preview: 'deck.preview', undo: 'deck.undo', history: 'deck.history',
  restore: 'deck.restore', export: 'deck.export', chart: 'deck.chart', image: 'deck.image',
} satisfies Inventory<DeckRequest['type']>;

// Accepting pending suggestions belongs to the owner. The assistant can read the pending state.
const docPort = {
  create: 'doc_create', open: 'doc_open', read: 'doc_read', edit: 'doc_insert', accept: 'owner: document review',
  undo: 'doc_undo', save: 'doc_save', importFile: 'doc_import_files', export: 'doc_export',
} satisfies Inventory<keyof DocPort>;
const workbookPort = {
  create: 'sheet_create', open: 'sheet_open', readRange: 'sheet_read_range', edit: 'sheet_set_range',
  accept: 'owner: workbook review', undo: 'sheet_undo', redo: 'sheet_redo', inspect: 'sheet.inspect',
  query: 'sheet.query', importFile: 'editor: workbook import', export: 'office_export',
} satisfies Inventory<keyof WorkbookPort>;
const deckPort = {
  list: 'deck.list', get: 'deck.get', create: 'deck.create', edit: 'deck.update_slide', undo: 'deck.undo',
  preview: 'deck.preview', capture: 'deck.capture', saveMarkup: 'deck.save_markup', export: 'deck.export',
} satisfies Inventory<keyof DeckPort>;

function nativeCommands() {
  const registry = createToolRegistry({});
  const store = createDeckStore({
    storage: createMemoryDeckPersistence(), workspaceId: 'inventory', changed: vi.fn(), newId: randomUUID,
    sanitizer: { sanitizeSlide: content => content, sanitizeStyle: style => style },
  });
  registerSlidesTools({
    registry, store, policy: { authorize: () => 'allow' }, caller: () => ({ actor: 'agent' }),
    deckImport: { open: vi.fn(), read: vi.fn(), savePictures: vi.fn() },
    assets: { chart: vi.fn(), image: vi.fn() }, documents: vi.fn(), renderer: { capture: vi.fn(), render: vi.fn() },
    exportFile: vi.fn(), navigate: vi.fn(), setWorkspace: vi.fn(), markups: { get: vi.fn(), save: vi.fn() },
  });
  registerDocImageCommand({
    registry, policy: { authorize: () => 'allow' },
    host: { docs: {} as DocPort, resolve: vi.fn(), publish: vi.fn(), readImage: vi.fn() },
  });
  return registry.list({}).map(tool => ({ id: tool.id, uiOnly: tool.metadata?.callerScope === 'authenticated-frontend' }));
}

it('covers every request and patch in the editor schemas', () => {
  expect(Object.keys(slides).sort()).toEqual(deckRequest.options.map(option => option.shape.type.value).sort());
  expect(Object.keys(spreadsheets).sort()).toEqual(sheetPatchSchema.options.map(option => option.shape.op.value).sort());
  expect(Object.keys(localSheets).sort()).toEqual(sheetRequest.options.map(option => option.shape.type.value).sort());
});

const catalog = {
  listDocuments: 'doc_list', renameDocument: 'doc_rename', duplicateDocument: 'doc_duplicate', trashDocument: 'doc_trash',
  listWorkbooks: 'sheet_list', renameWorkbook: 'sheet_rename', duplicateWorkbook: 'sheet_duplicate',
  trashWorkbook: 'sheet_trash', deleteWorksheet: 'sheet_delete_sheet', findCells: 'sheet_find',
  saveQuery: 'sheet.saveResult', exportWorkbook: 'sheet.export', presentDeck: 'deck.present',
  saveDeck: 'deck.save', duplicateDeck: 'deck.duplicate', findSlideText: 'deck.find', deleteDeck: 'deck.delete',
  importDeck: 'deck.import',
};

it('maps operations to commands that an assistant can discover', () => {
  const manifest = new URL('../../agent-plugins/office/jini-agent-tools.json', import.meta.url);
  const { tools } = JSON.parse(readFileSync(manifest, 'utf8')) as { tools: { name: string }[] };
  const sheets = buildSpreadsheetTools({
    workbooks: {} as WorkbookPort, sheets: {} as SpreadsheetToolHost['sheets'],
    resolve: vi.fn(), catalog: vi.fn(), load: vi.fn(), listLocal: vi.fn(), openLocal: vi.fn(),
    saveCopy: vi.fn(), saveResult: vi.fn(), exportFile: vi.fn(),
  });
  const native = [...sheets, ...nativeCommands()];
  const ids = new Set([...tools.map(tool => tool.name), ...native.filter(tool => !tool.uiOnly).map(tool => tool.id)]);
  const editor = new Set(native.filter(tool => tool.uiOnly).map(tool => tool.id));
  expect([...editor].sort()).toEqual([
    'deck.chart', 'deck.history', 'deck.image', 'deck.preview', 'deck.restore', 'sheet.listLocal', 'sheet.openLocal',
  ]);
  const local = new Set(['editor: full HTML save', 'editor: grid snapshot', 'editor: grid capture',
    'editor: workbook import', 'owner: document review', 'owner: workbook review']);
  const inventories = [documents, spreadsheets, localSheets, slides, docPort, workbookPort, deckPort, catalog];
  const covered = new Set(inventories.flatMap(inventory => Object.values(inventory)));
  const advertised = tools.map(tool => tool.name).filter(name => /^(doc|sheet)_/.test(name));
  expect.soft(advertised.filter(id => !covered.has(id))).toEqual([]);
  for (const { id } of native) {
    const pluginId = id.replace('.', '_');
    expect.soft(covered.has(id) || covered.has(pluginId), id).toBe(true);
  }
  for (const inventory of inventories) {
    for (const [op, command] of Object.entries(inventory)) {
      if (editor.has(command) || local.has(command)) expect.soft(ids, op).not.toContain(command);
      else expect.soft(ids, op).toContain(command);
    }
  }
});
