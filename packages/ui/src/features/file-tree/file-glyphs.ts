import { fileIconKind, type FileIconKind } from './rules.js';

type TileKind = 'pdf' | 'document' | 'spreadsheet' | 'slides' | 'archive' | 'audio' | 'video';

export const fileGlyphs: Readonly<Record<FileIconKind | TileKind, string>> = {
  json: 'braces-line', markdown: 'markdown-line', javascript: 'javascript-line', typescript: 'code-s-slash-line',
  config: 'settings-3-line', html: 'html5-line', css: 'css3-line', image: 'image-line', shell: 'terminal-box-line',
  text: 'file-text-line', file: 'file-line', pdf: 'file-pdf-line', document: 'file-word-line',
  spreadsheet: 'file-excel-line', slides: 'file-ppt-line', archive: 'file-zip-line', audio: 'music-line', video: 'video-line',
};

const gridKinds: Readonly<Partial<Record<string, TileKind>>> = {
  pdf: 'pdf', doc: 'document', docx: 'document', odt: 'document',
  csv: 'spreadsheet', tsv: 'spreadsheet', xls: 'spreadsheet', xlsx: 'spreadsheet', ods: 'spreadsheet',
  ppt: 'slides', pptx: 'slides', odp: 'slides', zip: 'archive', gz: 'archive', tar: 'archive',
  mp3: 'audio', wav: 'audio', mp4: 'video', webm: 'video',
};

export function fileTileKind(name: string): FileIconKind | TileKind {
  const extension = name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
  return (Object.hasOwn(gridKinds, extension) ? gridKinds[extension] : undefined) ?? fileIconKind({ fileName: name });
}
