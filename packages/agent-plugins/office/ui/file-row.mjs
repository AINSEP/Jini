import { button, element, icon, iconButton, nameForm } from './file-controls.mjs';

/** Catalog rows are host-defined, so the last-changed time is read from the common field names. */
export function changedAt(row) {
  const value = row.updatedAt ?? row.updated ?? row.modifiedAt;
  const time = new Date(value ?? Number.NaN).getTime();
  return time > 0 ? time : undefined;
}

export function fileRef(row) {
  return row?.ref ?? row?.id ?? row?.officeId;
}

function formatDate(time, locale) {
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const options = { month: 'short', day: 'numeric', ...(!sameYear && { year: 'numeric' }) };
  try {
    return date.toLocaleDateString(locale, options);
  } catch {
    // A host can supply a locale tag that Intl rejects. The browser default still reads correctly.
    return date.toLocaleDateString(undefined, options);
  }
}

function dateNode(view, row) {
  const time = changedAt(row);
  if (time === undefined) return element(view.root, 'span', 'jini-office-file-date');
  const node = element(view.root, 'time', 'jini-office-file-date', formatDate(time, view.locale));
  node.dateTime = new Date(time).toISOString();
  return node;
}

function titleNode(view, row) {
  // A trashed file cannot be read until it is restored, so it is not a link into the editor.
  if (view.trash) return element(view.root, 'span', 'jini-office-file-title', row.title);
  return button(view.root, 'jini-office-file-title', row.title, () => view.openFile(row));
}

function actionButtons(view, row) {
  // Every row command is revision-checked. A row without a revision cannot be changed safely.
  if (!Number.isInteger(row.revision)) return [];
  const { actions, t } = view;
  const choices = view.trash
    ? [['restore', 'restore', 'Restore {title}', () => view.run(signal => actions.restore(row, signal))]]
    : [['rename', 'rename', 'Rename {title}', () => view.startRename(row)],
      ['duplicate', 'duplicate', 'Duplicate {title}', () => view.run(signal => actions.duplicate(row, signal))],
      ['trash', 'trash', 'Move {title} to Trash', () => view.run(signal => actions.trash(row, signal))]];
  return choices.filter(([name]) => actions[name]).map(([name, glyph, label, action]) => {
    const node = iconButton(view.root, glyph, t(label).replace('{title}', () => row.title), action);
    node.dataset.action = name;
    node.disabled = view.busy;
    return node;
  });
}

function renameRow(view, item, row) {
  item.append(icon(view.root, view.kind), nameForm({
    root: view.root, value: row.title, label: view.t('New name for {title}').replace('{title}', () => row.title),
    submitLabel: view.t('Rename'), cancelLabel: view.t('Cancel'),
    onSubmit: title => view.run(signal => view.actions.rename(row, title, signal)),
    onCancel: () => view.stopRename(row),
  }));
  return item;
}

export function fileRow(view, row) {
  const item = element(view.root, 'li', 'jini-office-file');
  item.dataset.ref = String(fileRef(row));
  if (view.renaming !== undefined && view.renaming === fileRef(row)) return renameRow(view, item, row);
  const tools = element(view.root, 'span', 'jini-office-file-actions');
  tools.append(...actionButtons(view, row));
  item.append(icon(view.root, view.kind), titleNode(view, row), dateNode(view, row), tools);
  return item;
}
