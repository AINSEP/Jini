import { mountFileList } from '../ui/file-list.mjs';

export function mountSpreadsheetList(context, list, actions) {
  const { invoke, route } = context;
  // The workbook catalog has no create, rename, duplicate or trash commands, so those come from the host.
  return mountFileList(context, {
    piece: 'spreadsheets', kind: 'sheet', actions, query: route.params?.query ?? {},
    list: (query, signal) => list({ invoke, query, signal }),
  });
}
