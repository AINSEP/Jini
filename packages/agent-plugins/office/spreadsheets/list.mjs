function workbookButton(document, row, open, signal) {
  const item = document.createElement('li');
  item.className = 'jini-office-spreadsheets__file';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = row.title;
  button.addEventListener('click', () => {
    void open('spreadsheets', 'editor', { ref: row.ref ?? row.id });
  }, { signal });
  item.append(button);
  return item;
}

export async function mountSpreadsheetList({ root, invoke, open, route, signal, t }, list) {
  const rows = await list({ invoke, query: route.params?.query ?? {}, signal });
  // The shell may have switched to another tab while the catalog request was in flight.
  if (signal.aborted) return;
  if (rows?.error) throw Object.assign(new Error(rows.error.message), { code: rows.error.code });
  const document = root.ownerDocument;
  const content = document.createElement(rows.length ? 'ul' : 'p');
  content.className = 'jini-office-spreadsheets__files';
  if (rows.length) {
    content.append(...rows.map(row => workbookButton(document, row, open, signal)));
  } else {
    content.setAttribute('role', 'status');
    content.textContent = t('No files found');
  }
  root.replaceChildren(content);
}
