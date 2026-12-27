import { parseHTML } from 'linkedom/worker';
import { Marked, type Tokens } from 'marked';
import sanitizeHtml from 'sanitize-html';
import Turndown from 'turndown';
import { allowedAudio, allowedEmbed } from './embeds.js';
import { fallbackHtml } from './fallbacks.js';

const raster = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;
export const legalStyle = {
  'font-family': [/^[\p{L}\d ,'"-]{1,100}$/u],
  'font-size': [/^\d{1,2}(?:\.\d+)?(?:px|pt)$/u],
  'text-align': [/^(?:left|right|center|justify)$/u],
  color: [/^#[0-9a-f]{3,8}$/iu, /^rgba?\([0-9 .,]+\)$/u, /^[a-z]{3,20}$/iu],
  'background-color': [/^#[0-9a-f]{3,8}$/iu, /^rgba?\([0-9 .,]+\)$/u],
  'line-height': [/^(1|1\.15|1\.5|2)$/u],
  'margin-inline-start': [/^(24|48|72|96|120|144|168|192)px$/u],
};

/** Cleaning drops the `caption` tag, which would leave a table in it loose inside the outer table. The writers cannot read that. */
function tablesOutOfCaptions(html: string) {
  if (!/<caption\b/iu.test(html)) return html;
  const { document } = parseHTML('<html><body></body></html>');
  document.body.innerHTML = html;
  for (const caption of document.body.querySelectorAll('caption')) {
    const table = caption.parentElement;
    if (table?.tagName !== 'TABLE' || !caption.querySelector('table')) continue;
    const block = document.createElement('div');
    block.append(...caption.childNodes);
    table.before(block);
    caption.remove();
  }
  return document.body.innerHTML;
}

export function cleanDocument(html: string) {
  return sanitizeHtml(tablesOutOfCaptions(html), {
    allowedTags: ['p', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 's', 'strike', 'del', 'u',
      'code', 'pre', 'blockquote', 'sub', 'sup', 'mark', 'section', 'nav', 'ul', 'ol', 'li', 'br', 'hr', 'a', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
      'details', 'summary', 'iframe', 'audio'],
    allowedAttributes: { '*': ['style'], a: ['href'],
      p: ['data-paragraph-style'], span: ['data-library-image', 'aria-label', 'data-document-comment', 'title', 'data-width',
        'data-type', 'data-latex', 'data-id', 'data-label', 'data-mention-suggestion-char', 'data-name'],
      details: ['open'], iframe: ['src', 'width', 'height', 'allowfullscreen'], audio: ['src', 'controls'], code: ['class'],
      div: ['data-page-break', 'data-page-size', 'data-page-margin', 'data-orientation', 'data-page-region', 'hidden', 'aria-label',
        'data-type', 'data-latex', 'data-youtube-video', 'data-twitch-video'],
      section: ['data-columns'], nav: ['data-document-contents'], sup: ['data-footnote', 'title'],
      ol: ['start'], ul: ['data-type'], li: ['data-type', 'data-checked'], img: ['src', 'alt', 'width', 'height'],
      td: ['colspan', 'rowspan', 'colwidth'], th: ['colspan', 'rowspan', 'colwidth'] },
    allowedStyles: { '*': legalStyle },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    // Only a code block's language is a class worth keeping.
    allowedClasses: { code: [/^language-[\w+#-]{1,30}$/u] },
    // A video address is rewritten to the one player address allowed for it, so no other frame survives.
    transformTags: {
      iframe: (tagName, attribs) => ({ tagName, attribs: { ...attribs, src: allowedEmbed(attribs['src'])?.src ?? '' } }),
      audio: (tagName, attribs) => ({ tagName, attribs: { ...attribs, src: allowedAudio(attribs['src']) ?? '' } }),
    },
    exclusiveFilter: ({ tag, attribs }) => (tag === 'img' && !raster.test(attribs['src'] ?? ''))
      || ((tag === 'iframe' || tag === 'audio') && !attribs['src']),
  });
}

const box = (checked: boolean | undefined) => checked ? '☒ ' : '☐ ';

// The editor keeps a tick on the list item, and cleaning removes checkbox inputs. A checkbox left in a
// mixed or numbered list stays as a box character, because those lists cannot hold editor tasks.
const markdownReader = new Marked({ gfm: true, renderer: {
  checkbox: ({ checked }) => box(checked),
  list(token: Tokens.List) {
    if (token.ordered || !token.items.every((item) => item.task)) return false;
    const items = token.items.map((item) => this.listitem(item).replace(/[☒☐] */u, '')
      .replace(/^<li>/u, `<li data-type="taskItem" data-checked="${Boolean(item.checked)}">`));
    return `<ul data-type="taskList">${items.join('')}</ul>`;
  },
} });

export function fromMarkdown(markdown: string) {
  return cleanDocument(markdownReader.parse(markdown, { async: false }));
}

/** Word and PDF writers ignore checklist attributes, so the tick has to be part of the text. */
export function showTasks(html: string) {
  return html
    .replace(/<label\b[^>]*>\s*<input\b[^>]*type="checkbox"[^>]*>(?:\s*<span><\/span>)?\s*<\/label>/gu, '')
    .replace(/<li\b[^>]*\bdata-checked="(true|false)"[^>]*>(?:\s|<span><\/span>|<div>|<p\b[^>]*>)*/gu,
      (opening, checked: string) => opening + box(checked === 'true'));
}

export function toMarkdown(html: string) {
  const converter = new Turndown({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });
  converter.keep(['table', 'u', 'span', 's', 'sub', 'sup', 'mark', 'section']);
  converter.remove((node) => node.nodeName === 'DIV' && node.hasAttribute('data-page-size'));
  converter.addRule('task', {
    filter: (node) => node.nodeName === 'LI' && node.hasAttribute('data-checked'),
    replacement: (content, node) => {
      const tick = (node as HTMLElement).getAttribute('data-checked') === 'true' ? 'x' : ' ';
      // Nested items follow their parent directly and are indented under it.
      const text = content.trim().replace(/\n\s*\n(?=\s*- )/gu, '\n').replace(/\n/gu, '\n  ');
      return `- [${tick}] ${text}\n`;
    },
  });
  const plain = fallbackHtml(html, 'markdown');
  return converter.turndown(plain.html).replace(/JINIMATH(\d+)END/gu, (token, index: string) => plain.equations[Number(index)] ?? token);
}
