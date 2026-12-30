import { slideSize, type DeckStyle, type SlideContent } from './schema.js';

const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
const pixel = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const token = /LIB:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/giu;

// Slide exports use decimal entities, including for ampersands and double quotes.
export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);
}

export const libraryRefs = (html: string) => new Set([...html.matchAll(token)].map(([, id]) => `LIB:${id!.toLowerCase()}`));

// The tags and style blocks of serialized HTML. The rest is what the slide says, where a token stays as written.
const markup = /<style\b[^>]*>[\s\S]*?<\/style>|<(?:"[^"]*"|'[^']*'|[^'">])*>/giu;

/** The Library references a slide actually draws, leaving out any that are only words on it. */
export const drawnLibraryRefs = (html: string) => libraryRefs((html.match(markup) ?? []).join(' '));

type Variables = { page: number; total: number; deck: string; title: string; section: string; source: string };

function fillChrome(html: string, vars: Variables) {
  // parse5 serializes attribute values with double quotes and these entity escapes.
  const section = vars.section.trim().toLowerCase().replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('\u00a0', '&nbsp;');
  return html
    .replace(/\sdata-section="([^"]*)"/gu, (match, name: string) =>
      section && name.trim().toLowerCase() === section ? `${match} data-current="true"` : match)
    .replace(/\{\{\s*(page|total|deck|title|section|source)\s*\}\}/gu, (_match, key: keyof Variables) => escapeHtml(String(vars[key])));
}

export function slideDocument({ css, body, content, style, index, total, title, images }: {
  css: string; body: string; content: SlideContent; style: DeckStyle; index: number; total: number;
  title: string; images: Readonly<Record<string, string>>;
}) {
  const { width, height } = slideSize;
  const vars = { page: index + 1, total, deck: title, title: content.title,
    section: content.layout === 'html' ? content.section : '', source: content.layout === 'html' ? content.footnote : '' };
  const chrome = (html: string) => content.layout !== 'html' || content.chrome ? fillChrome(html, vars) : '';
  const frame = [chrome(style.header), body, chrome(style.footer)].join('')
    .replace(markup, (part) => part.replace(token, (_, id: string) => images[`LIB:${id.toLowerCase()}`] ?? pixel));
  const box = `position:relative!important;contain:layout paint!important;display:block!important;width:${width}px!important;height:${height}px!important;overflow:hidden!important;background:${style.colors.background};color:${style.colors.ink}`;
  const reset = `@page{size:${width}px ${height}px;margin:0}html,body{margin:0!important;padding:0!important;overflow:hidden!important;print-color-adjust:exact;-webkit-print-color-adjust:exact}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<meta name="viewport" content="width=${width}"><style>${css.replace(/<\/style/giu, '<\\/style')}${reset}</style></head>` +
    `<body><div class="jini-office-slide font-body" style="${box}">${frame}</div></body></html>`;
}
