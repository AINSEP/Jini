function append(parent, tag, text) {
  const node = parent.ownerDocument.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

function addPageRow(tbody, { url, byEngine }) {
  const row = append(tbody, 'tr', '');
  append(row, 'th', url).scope = 'row';
  append(row, 'td', byEngine.map(({ engine, count }) => `${engine} (${count})`).join(', '));
}

function renderPages(root, pages) {
  append(root, 'h3', 'Cited pages');
  // An empty observation is still a successful report.
  if (!pages.length) {
    append(root, 'p', 'No pages were cited in this snapshot.');
    return;
  }
  const table = append(root, 'table', '');
  const headings = append(append(table, 'thead', ''), 'tr', '');
  append(headings, 'th', 'Page').scope = 'col';
  append(headings, 'th', 'Observations by engine').scope = 'col';
  const tbody = append(table, 'tbody', '');
  for (const page of pages) addPageRow(tbody, page);
}

function addChanges(parent, change) {
  const group = append(parent, 'li', '');
  append(group, 'p', `${change.engine} · ${change.query}`);
  const list = append(group, 'ul', '');
  for (const url of change.gained) append(list, 'li', `Gained: ${url}`);
  for (const url of change.lost) append(list, 'li', `Lost: ${url}`);
}

function renderChanges(root, report) {
  append(root, 'h3', 'Citation changes');
  // Without matching observations, the absence of alerts cannot imply stability.
  if (!report.comparableQueries) {
    append(root, 'p', 'No matching baseline observations.');
    return;
  }
  append(root, 'p', `Compared ${report.comparableQueries} engine and query pairs with the snapshot from ${report.baselineAt}.`);
  // A stable baseline comparison is distinct from a missing baseline.
  if (!report.changes.length) {
    append(root, 'p', 'No citation changes in the compared observations.');
    return;
  }
  const list = append(root, 'ul', '');
  for (const change of report.changes) addChanges(list, change);
}

/** Render a report_ai_citations result into the host-mounted plugin fragment. */
export function mountCitationDashboard(root, report) {
  root.replaceChildren();
  append(root, 'h2', 'AI citations');
  append(root, 'p', `${report.hostname} · ${report.observedAt} · ${report.observedQueries} observations`);
  renderPages(root, report.pages);
  renderChanges(root, report);
}
