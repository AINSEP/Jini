import { readFileSync } from 'node:fs';
import { createMemoryCatalog } from '../../packages/core/src/tool-catalog-memory.ts';

const manifest = new URL('../../packages/agent-plugins/office/jini-agent-tools.json', import.meta.url);
const { tools } = JSON.parse(readFileSync(manifest, 'utf8'));
const catalog = createMemoryCatalog(tools.map(({ name, description, purpose, metadata }) => ({
  id: name,
  description,
  purpose,
  searchPhrases: metadata?.search?.queries,
  keywords: metadata?.search?.keywords,
  source: 'first-party',
})));

const requests = [
  ['Find the writing drafts whose titles mention onboarding.', 'doc_list'],
  ['What workbooks are available in this workspace?', 'sheet_list'],
  ['Start a blank brief titled Spring Workshop.', 'doc_create'],
  ['Bring up the saved workshop brief so I can edit it.', 'doc_open'],
  ['Change the title of the open brief to Workshop Agenda.', 'doc_rename'],
  ['Make a separate copy of this brief for next quarter.', 'doc_duplicate'],
  ['Move the obsolete brief to the recycle bin.', 'doc_trash'],
  ['Show me the current text of the proposal.', 'doc_read'],
  ['Revert the last edit in this document.', 'doc_undo'],
  ['Add this disclaimer after the current paragraph.', 'doc_insert'],
  ['Replace the entire Methods section with the draft below.', 'doc_replace_section'],
  ['Make the highlighted paragraph sound more conversational.', 'doc_rewrite_selection'],
  ['Change every occurrence of FY25 to FY26 in this draft.', 'doc_replace_text'],
  ['Make the selected words bold.', 'doc_format'],
  ['Keep my edits to this brief as a saved revision.', 'doc_save'],
  ['Download the open brief as a Word file.', 'doc_export'],
  ['Bring these uploaded Word documents into my workspace.', 'doc_import_files'],
  ['Show all my notebook entries.', 'note_list'],
  ['Read the note titled Packing List.', 'note_get'],
  ['Which other entries does my packing note point to?', 'note_links'],
  ['Find the entries that reference the packing note.', 'note_backlinks'],
  ['Replace the body of my packing note with this checklist.', 'note_update'],
  ['Add a final line to my packing note while keeping the old text.', 'note_append'],
  ['Capture this recipe as a new notebook entry.', 'note_create'],
  ['Remove the duplicate packing note.', 'note_remove'],
  ['Which entries mention the hotel confirmation number?', 'note_search'],
  ['Retitle the packing entry Weekend Checklist.', 'note_rename'],
  ['Show me the sticky reminders on my board.', 'stickies_list'],
  ['Put a new reminder on the board to call the venue.', 'stickies_create'],
  ['Change the reminder about the venue to say call on Wednesday.', 'stickies_update'],
  ['Drag the reminder tile into the upper right of the board.', 'stickies_move'],
  ['Keep this reminder fixed on the desktop.', 'stickies_pin'],
  ['Release the reminder from its fixed spot.', 'stickies_unpin'],
  ['Throw away the reminder about the venue.', 'stickies_delete'],
  ['Turn the reminder about the venue into a task.', 'stickies_to_todo'],
  ['Download the current workbook as an Excel file.', 'office_export'],
  ['List incoming references to the trip itinerary entry.', 'note_backlinks'],
  ['Duplicate my proposal before I try a different introduction.', 'doc_duplicate'],
  ['Where is the notebook entry that mentions the train station?', 'note_search'],
  ['Keep the current note and tack on the new flight number.', 'note_append'],
];

const results = requests.map(([request, expected]) => {
  if (!tools.some(({ name }) => name === expected)) throw new Error(`Unknown tool: ${expected}`);
  const ranked = catalog.search({ query: request }, { limit: tools.length }).map(({ id }) => id);
  return { request, expected, first: ranked[0], rank: ranked.indexOf(expected) + 1 };
});
console.log(JSON.stringify({
  top1: results.filter(({ rank }) => rank === 1).length,
  top3: results.filter(({ rank }) => rank > 0 && rank <= 3).length,
  total: results.length,
  misses: results.filter(({ rank }) => rank !== 1),
}, null, 2));
