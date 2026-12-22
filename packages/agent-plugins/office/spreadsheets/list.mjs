import { mountFileList } from '../ui/file-list.mjs';

export function mountSpreadsheetList(context, list) {
  const { invoke, route } = context;
  // The workbook catalog has no create, rename, duplicate or trash commands, so the list only opens files.
  return mountFileList(context, {
    piece: 'spreadsheets', kind: 'sheet', query: route.params?.query ?? {},
    list: (query, signal) => list({ invoke, query, signal }),
  });
}
