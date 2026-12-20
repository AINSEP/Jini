function labeled(document, form, label, tag) {
  const wrapper = document.createElement('label');
  const field = document.createElement(tag);
  wrapper.append(label, field);
  form.append(wrapper);
  return field;
}

function addButton(document, form, text, type) {
  const button = document.createElement('button');
  button.textContent = text;
  button.type = type;
  form.append(button);
  return button;
}

function drawRows(document, grid, { columns, rows }) {
  const table = document.createElement('table');
  const heading = table.createTHead().insertRow();
  for (const name of columns) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = name;
    heading.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    // Cells can contain user data from an attachment. Text rendering keeps it inert.
    for (const name of columns) line.insertCell().textContent = String(row[name] ?? '');
  }
  grid.replaceChildren(table);
}

async function call(invoke, name, input) {
  const result = await invoke(name, input);
  // Bridges may deliver plain values or the stdio tool's MCP text block.
  const encoded = result?.content?.[0]?.text;
  const value = typeof encoded === 'string' ? JSON.parse(encoded) : result;
  if (value?.error) throw new Error(value.error.message);
  return value;
}

function watchForm({ form, save, reload, signal, preview, download, refresh }) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    void preview();
  }, { signal });
  save.addEventListener('click', () => void download(), { signal });
  reload.addEventListener('click', () => void refresh(), { signal });
}

async function readDownload(invoke, file, signal) {
  const chunks = [file.data];
  let page = file;
  while (page.nextOffset !== undefined) {
    signal.throwIfAborted();
    page = await call(invoke, 'spreadsheet_export', { exportId: page.exportId, offset: page.nextOffset });
    chunks.push(page.data);
  }
  return chunks;
}

function download(document, file, chunks) {
  const url = URL.createObjectURL(new Blob(chunks, { type: file.mediaType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Attach the workspace's plugin tool bridge to the approved page fragment. */
export function mountSpreadsheets({ root, invoke }) {
  const document = root.ownerDocument;
  const controller = new document.defaultView.AbortController();
  const { signal } = controller;
  const status = root.querySelector('[data-status]');
  const grid = root.querySelector('[data-grid]');
  const form = document.createElement('form');
  const table = labeled(document, form, 'Loaded table', 'select');
  const recipe = labeled(document, form, 'Query steps (JSON)', 'textarea');
  recipe.value = '[]';
  const preview = addButton(document, form, 'Preview rows', 'submit');
  const save = addButton(document, form, 'Download CSV', 'button');
  const reload = addButton(document, form, 'Refresh tables', 'button');
  root.querySelector('[data-controls]').replaceChildren(form);

  async function run(action) {
    form.inert = true;
    try {
      await action();
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      form.inert = false;
    }
  }

  async function refresh() {
    const result = await call(invoke, 'spreadsheet_tables', {});
    if (signal.aborted) return;
    const selected = table.value;
    table.replaceChildren(...result.tables.map(({ name }) => {
      const option = document.createElement('option');
      option.value = option.textContent = name;
      option.selected = name === selected;
      return option;
    }));
    preview.disabled = save.disabled = result.tables.length === 0;
    status.textContent = result.tables.length ? '' : 'Load a spreadsheet attachment in chat, then refresh.';
  }

  function queryInput() {
    return { table: table.value, steps: JSON.parse(recipe.value) };
  }

  watchForm({
    form, save, reload, signal,
    preview: () => run(async () => {
      const value = await call(invoke, 'spreadsheet_query', queryInput());
      // A late tool result must not write into a destroyed page.
      if (signal.aborted) return;
      drawRows(document, grid, value);
      status.textContent = value.truncated ? `Showing ${value.rows.length} of ${value.rowCount} rows` : `${value.rowCount} rows`;
    }),
    download: () => run(async () => {
      const file = await call(invoke, 'spreadsheet_export', { ...queryInput(), format: 'csv' });
      const chunks = await readDownload(invoke, file, signal);
      if (!signal.aborted) download(document, file, chunks);
    }),
    refresh: () => run(refresh),
  });
  void run(refresh);
  return { destroy: () => controller.abort() };
}
