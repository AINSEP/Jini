import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import Turndown from 'turndown';

const raster = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;
const legalStyle = {
  'font-family': [/^[\p{L}\d ,'"-]{1,100}$/u],
  'font-size': [/^\d{1,2}(?:\.\d+)?(?:px|pt)$/u],
  'text-align': [/^(?:left|right|center|justify)$/u],
  color: [/^#[0-9a-f]{3,8}$/iu, /^rgba?\([0-9 .,]+\)$/u, /^[a-z]{3,20}$/iu],
  'background-color': [/^#[0-9a-f]{3,8}$/iu, /^rgba?\([0-9 .,]+\)$/u],
  'line-height': [/^(1|1\.15|1\.5|2)$/u],
  'margin-inline-start': [/^(24|48|72|96|120|144|168|192)px$/u],
};

export function cleanDocument(html: string) {
  return sanitizeHtml(html, {
    allowedTags: ['p', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 's', 'strike', 'del', 'u',
      'code', 'pre', 'blockquote', 'sub', 'sup', 'mark', 'section', 'nav', 'ul', 'ol', 'li', 'br', 'hr', 'a', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'],
    allowedAttributes: { '*': ['style'], a: ['href'],
      p: ['data-paragraph-style'], span: ['data-library-image', 'aria-label', 'data-document-comment', 'title'],
      div: ['data-page-break', 'data-page-size', 'data-page-margin', 'data-orientation', 'data-page-region', 'hidden', 'aria-label'],
      section: ['data-columns'], nav: ['data-document-contents'], sup: ['data-footnote', 'title'],
      ol: ['start'], ul: ['data-type'], li: ['data-type', 'data-checked'], img: ['src', 'alt', 'width', 'height'],
      td: ['colspan', 'rowspan', 'colwidth'], th: ['colspan', 'rowspan', 'colwidth'] },
    allowedStyles: { '*': legalStyle },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    exclusiveFilter: ({ tag, attribs }) => tag === 'img' && !raster.test(attribs['src'] ?? ''),
  });
}

export function fromMarkdown(markdown: string) {
  return cleanDocument(marked.parse(markdown, { async: false, gfm: true }));
}

export function toMarkdown(html: string) {
  const converter = new Turndown({ headingStyle: 'atx', bulletListMarker: '-' });
  converter.keep(['table', 'u', 'span', 's', 'sub', 'sup', 'mark', 'section']);
  converter.remove((node) => node.nodeName === 'DIV' && node.hasAttribute('data-page-size'));
  return converter.turndown(html);
}
