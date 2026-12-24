// DOM builders shared by the file list pages. They hold no state and make no tool calls.

const icons = {
  doc: 'M6 3h8l4 4v14H6z M14 3v4h4 M9 12h6 M9 16h6',
  sheet: 'M5 3h14v18H5z M5 9h14 M5 15h14 M11 9v12',
  add: 'M12 5v14 M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M16 16l4 4',
  rename: 'M4 20h4L19 9l-4-4L4 16z M13 7l4 4',
  duplicate: 'M9 9h11v11H9z M15 5H4v11h1',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v5 M14 11v5',
  restore: 'M9 5L4 10l5 5 M4 10h10a6 6 0 0 1 0 12h-2',
};

export function element(root, tag, className, text) {
  const node = root.ownerDocument.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function icon(root, name) {
  const create = tag => root.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag);
  const svg = create('svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.6', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true', focusable: 'false' })) {
    svg.setAttribute(key, value);
  }
  svg.setAttribute('class', 'jini-office-icon');
  const path = create('path');
  path.setAttribute('d', icons[name]);
  svg.append(path);
  return svg;
}

export function button(root, className, text, action) {
  const node = element(root, 'button', className, text);
  node.type = 'button';
  if (action) node.addEventListener('click', action);
  return node;
}

export function iconButton(root, name, label, action, tooltip = label) {
  const node = button(root, 'jini-office-icon-button', undefined, action);
  node.setAttribute('aria-label', label);
  // A long file name can overwhelm a native tooltip. Keep it in the accessible name.
  node.title = tooltip;
  node.append(icon(root, name));
  return node;
}

/** An inline name field. Enter submits, Escape cancels. */
export function nameForm({ root, label, value, submitLabel, cancelLabel, onSubmit, onCancel }) {
  const form = element(root, 'form', 'jini-office-name-form');
  const input = element(root, 'input', 'jini-office-input');
  Object.assign(input, { type: 'text', value, required: true, maxLength: 120, placeholder: label });
  input.setAttribute('aria-label', label);
  const submit = element(root, 'button', 'jini-office-button is-primary', submitLabel);
  submit.type = 'submit';
  form.append(input, submit, button(root, 'jini-office-button', cancelLabel, onCancel));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = input.value.trim();
    if (name) onSubmit(name);
  });
  form.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    onCancel();
  });
  return form;
}
