import { JSDOM } from 'jsdom';
import { mountOffice } from '../ui/office.mjs';

export const emptyCatalog = { list: async () => [] };

export function mountEmptyOffice({ html, subpages, invoke, options }) {
  const document = new JSDOM(html).window.document;
  const root = document.querySelector('.jini-office');
  const loaders = Object.fromEntries(Object.entries(subpages).map(([piece, { tools }]) => [
    piece, async () => ({
      async mount({ root, t }) {
        const read = tools.find(name => name.endsWith('_list'));
        const rows = read ? await invoke(read, read === 'note_list' ? { query: '' } : {}) : [];
        const status = document.createElement('p');
        status.setAttribute('role', 'status');
        status.textContent = rows.length ? rows.map(row => row.title).join(', ') : t('No files found');
        root.append(status);
      },
    }),
  ]));
  return { root, office: mountOffice({ root, invoke }, { loaders, ...options }) };
}
