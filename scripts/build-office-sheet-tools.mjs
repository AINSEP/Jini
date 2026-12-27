// Writes the office plugin's sheet tool declarations from the commands @jini-ai/office ships.
// Run from the repository root after building @jini-ai/office: node scripts/build-office-sheet-tools.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildSpreadsheetTools, spreadsheetToolDescription } from '../packages/office/dist/spreadsheets/tools.js';

const root = new URL('../packages/agent-plugins/office/', import.meta.url);
// The plugin already lists sheets; Library file analysis belongs to the Spreadsheets plugin; office_export exports.
const elsewhere = new Set(['sheet.list', 'sheet.inspect', 'sheet.query', 'sheet.saveResult', 'sheet.setRange', 'sheet.export']);
const effects = { read: 'read', 'local-reversible': 'write', delete: 'destructive', destructive: 'destructive' };

export const pluginToolName = id => id.replace('.', '_');
const moduleName = id => `tools/${id.replace(/[._]/gu, '-')}.mjs`;

/** Every agent-visible sheet command, as the plugin declares it. */
export function officeSheetDeclarations() {
  return buildSpreadsheetTools({}).filter(tool => !tool.uiOnly && !elsewhere.has(tool.id)).map(tool => {
    const title = `${tool.id.split('.')[1].replaceAll('_', ' ')} (spreadsheet)`;
    return { id: tool.id, declaration: {
      name: pluginToolName(tool.id), description: spreadsheetToolDescription(tool), effect: effects[tool.risk],
      module: moduleName(tool.id), inputSchema: tool.inputSchema, purpose: tool.description,
      metadata: { title: title[0].toUpperCase() + title.slice(1),
        search: { keywords: `office spreadsheet workbook sheet ${tool.id.split('.')[1].replaceAll('_', ' ')}`, queries: [tool.description] } },
    } };
  });
}

async function write() {
  const declarations = officeSheetDeclarations();
  const names = new Set(declarations.map(entry => entry.declaration.name));
  const manifestUrl = new URL('jini-agent-tools.json', root);
  const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
  manifest.tools = [...manifest.tools.filter(tool => !names.has(tool.name)), ...declarations.map(entry => entry.declaration)];
  await writeFile(manifestUrl, `${JSON.stringify(manifest, null, 2)}\n`);
  for (const { id, declaration } of declarations) {
    await writeFile(new URL(declaration.module, root),
      `import { spreadsheetTool } from './spreadsheet.mjs';\n\nexport default spreadsheetTool('${id}');\n`);
  }
  const pluginUrl = new URL('plugin.json', root);
  const plugin = JSON.parse(await readFile(pluginUrl, 'utf8'));
  const page = plugin.extensions.jini.page.subpages.spreadsheets;
  page.tools = ['sheet_list', ...declarations.map(entry => entry.declaration.name)];
  await writeFile(pluginUrl, `${JSON.stringify(plugin, null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await write();
