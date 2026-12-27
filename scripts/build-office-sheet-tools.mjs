// Writes the office plugin's sheet tool declarations from the commands @jini-ai/office ships.
// Run from the repository root after building @jini-ai/office: node scripts/build-office-sheet-tools.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildSpreadsheetTools, spreadsheetToolDescription } from '../packages/office/dist/spreadsheets/tools.js';

const root = new URL('../packages/agent-plugins/office/', import.meta.url);
// The plugin already lists sheets; Library file analysis belongs to the Spreadsheets plugin; office_export exports.
const elsewhere = new Set(['sheet.list', 'sheet.inspect', 'sheet.query', 'sheet.saveResult', 'sheet.setRange', 'sheet.export']);
const effects = { read: 'read', 'local-reversible': 'write', delete: 'destructive', destructive: 'destructive' };

// Example requests for tool search; each tool must be findable by all of its own.
const queries = {
  'sheet.create': ['Create a new spreadsheet called Budget', 'Make an empty workbook for expenses', 'Start a blank spreadsheet'],
  'sheet.open': ['Open the Budget spreadsheet in the editor', 'Show me the expenses workbook', 'Open that spreadsheet'],
  'sheet.rename': ['Rename the whole spreadsheet to 2027 Budget', 'Retitle this workbook', 'Change the spreadsheet file name'],
  'sheet.duplicate': ['Duplicate the whole spreadsheet file', 'Make a copy of the Budget workbook', 'Copy this entire spreadsheet'],
  'sheet.trash': ['Move the whole spreadsheet to the trash', 'Delete the old Budget workbook', 'Restore the spreadsheet from trash'],
  'sheet.read_range': ['Read cells A1 to D10 in the spreadsheet', 'What formatting and borders do these spreadsheet cells have', 'List the charts in this workbook'],
  'sheet.undo': ['Undo the last spreadsheet edit', 'Revert my latest spreadsheet change', 'Undo that in the spreadsheet'],
  'sheet.set_range': ['Write these values into cells B2 to B5 of the spreadsheet', 'Put a SUM formula in cell C10', 'Update the spreadsheet cell values'],
  'sheet.add_rows': ['Append rows to the worksheet', 'Add these new records at the bottom of the sheet', 'Log another row in the spreadsheet'],
  'sheet.add_sheet': ['Add a new worksheet tab', 'Create a tab named Summary', 'Add another tab to the workbook'],
  'sheet.add_chart': ['Make a bar chart from A1:C8', 'Add a pie chart to the spreadsheet', 'Plot these columns as a donut chart'],
  'sheet.update_chart': ['Turn chart 1 into a line chart', 'Rename the chart title', 'Change which range the chart plots'],
  'sheet.copy_range': ['Copy cells A1:C5 to E1', 'Move this block of cells to the Summary tab', 'Cut and paste the cell range elsewhere'],
  'sheet.fill': ['Fill the formula down to B20', 'Continue the number series down the column', 'Autofill these cells to the right'],
  'sheet.format': ['Put a border around cells A1:D4', 'Format column B as US dollars with two decimals', 'Rotate the header text and make it bold'],
  'sheet.manage_sheet': ['Hide the Notes tab', 'Color the Budget tab red', 'Duplicate the Sheet1 tab and rename it'],
  'sheet.delete_sheet': ['Delete the old worksheet tab', 'Remove the Draft tab', 'Delete Sheet2 from the workbook'],
  'sheet.delete_rows': ['Delete rows 2 to 5 of the spreadsheet', 'Remove these whole rows from the sheet', 'Delete the empty rows'],
  'sheet.delete_columns': ['Delete columns B to D of the spreadsheet', 'Remove the whole column C', 'Delete the extra columns'],
  'sheet.recalc': ['Recalculate the spreadsheet formulas', 'Refresh all formula results', 'Compute the workbook again'],
  'sheet.insert_rows': ['Insert two empty rows above row 3', 'Add a blank row in the middle of the sheet', 'Make room for rows below row 10'],
  'sheet.insert_columns': ['Insert an empty column left of B', 'Add a blank column in the middle of the sheet', 'Insert two columns right of D'],
  'sheet.sort_range': ['Sort A1:C20 by column B largest first', 'Sort the rows by region then by total', 'Order this data A to Z'],
  'sheet.replace': ['Find and replace Acme with Apex in the spreadsheet', 'Change every 2026 cell value to 2027', 'Replace text across all worksheet tabs'],
  'sheet.add_rule': ['Filter column B to show only Paid', 'Highlight cells over 100 in red with conditional formatting', 'Add a drop-down list to these cells'],
  'sheet.annotate': ['Leave a note on cell B2', 'Comment on the total cell', 'Add a hyperlink to a spreadsheet cell'],
  'sheet.add_image': ['Place a picture on the worksheet', 'Insert my logo at cell E1', 'Add an image to the spreadsheet'],
  'sheet.remove_feature': ['Remove the chart from the spreadsheet', 'Delete the note on cell B2', 'Turn off the filter in the sheet'],
  'sheet.find': ['Which cells contain Acme', 'Search the spreadsheet for a value', 'Find the formula that uses VLOOKUP'],
  'sheet.redo': ['Redo the spreadsheet edit I undid', 'Bring back the undone cell change', 'Redo that in the spreadsheet'],
};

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
        search: { keywords: `office spreadsheet workbook worksheet cells rows columns sheet ${tool.id.split('.')[1].replaceAll('_', ' ')}`,
          queries: queries[tool.id] ?? [] } },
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
