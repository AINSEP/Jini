import { parseHTML } from 'linkedom/worker';
import { allowedAudio, allowedEmbed } from './embeds.js';

/** `page` is a standalone web page, `writer` a Word or PDF writer, `markdown` the Markdown source projection. */
export type FallbackTarget = 'page' | 'writer' | 'markdown';

function parse(html: string) {
  const { document } = parseHTML('<html><body></body></html>');
  document.body.innerHTML = html;
  return document;
}

const newContent = /data-latex|<iframe|<audio|<details|data-type="(?:mention|emoji)"/iu;

function linkParagraph(document: Document, href: string, label: string) {
  const paragraph = document.createElement('p');
  const link = document.createElement('a');
  link.setAttribute('href', href);
  link.textContent = label;
  paragraph.append(link);
  return paragraph;
}

function videos(document: Document) {
  for (const frame of Array.from(document.body.querySelectorAll('iframe'))) {
    const embed = allowedEmbed(frame.getAttribute('src'));
    const wrapper = frame.parentElement?.matches('[data-youtube-video],[data-twitch-video]') ? frame.parentElement : frame;
    if (embed) wrapper.replaceWith(linkParagraph(document, embed.href, embed.href));
    else wrapper.remove();
  }
  for (const audio of Array.from(document.body.querySelectorAll('audio'))) {
    const src = allowedAudio(audio.getAttribute('src'));
    if (src) audio.replaceWith(linkParagraph(document, src, src));
    else audio.remove();
  }
}

function collapsibles(document: Document) {
  // Innermost first, so a section inside a section is already plain when its parent is opened up.
  for (const details of Array.from(document.body.querySelectorAll('details')).reverse()) {
    const blocks: Node[] = [];
    for (const child of Array.from(details.children)) {
      if (child.tagName === 'SUMMARY') {
        const title = document.createElement('p');
        const strong = document.createElement('strong');
        strong.append(...Array.from(child.childNodes));
        title.append(strong);
        blocks.push(title);
      } else blocks.push(...Array.from(child.childNodes));
    }
    details.replaceWith(...blocks);
  }
}

function codeFor(document: Document, latex: string, block: boolean) {
  const code = document.createElement('code');
  code.textContent = latex;
  if (!block) return code;
  const pre = document.createElement('pre');
  pre.append(code);
  return pre;
}

/** Stands a marker in for an equation, so the Markdown converter cannot escape its backslashes. */
function markerFor(document: Document, block: boolean, index: number) {
  const text = `JINIMATH${index}END`;
  if (!block) return document.createTextNode(text);
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  return paragraph;
}

function equationFallbacks(document: Document, target: FallbackTarget) {
  const equations: string[] = [];
  for (const node of Array.from(document.body.querySelectorAll('[data-latex]'))) {
    const latex = node.getAttribute('data-latex') ?? '';
    const block = node.getAttribute('data-type') === 'block-math';
    if (target === 'page') node.textContent = latex;
    else if (target === 'writer') node.replaceWith(codeFor(document, latex, block));
    else {
      node.replaceWith(markerFor(document, block, equations.length));
      equations.push(block ? `$$${latex}$$` : `$${latex}$`);
    }
  }
  return equations;
}

/**
 * Turns content a format cannot hold into something it can: a link for a video or sound, the source for an
 * equation, a bold title and its text for a collapsible section. Nothing is dropped silently.
 * Markdown equations are returned apart, because the converter would escape their backslashes.
 */
export function fallbackHtml(html: string, target: FallbackTarget) {
  if (!newContent.test(html)) return { html, equations: [] as string[] };
  const document = parse(html);
  const equations = equationFallbacks(document, target);
  if (target !== 'page') {
    videos(document);
    collapsibles(document);
    for (const span of Array.from(document.body.querySelectorAll('span[data-type="mention"],span[data-type="emoji"]'))) {
      span.replaceWith(...Array.from(span.childNodes));
    }
  }
  return { html: document.body.innerHTML, equations };
}

/** Equations, videos and sounds have no text of their own. A reader of the document still needs to see them. */
export function describeMedia(root: Element) {
  for (const node of Array.from(root.querySelectorAll('[data-latex]'))) node.textContent = node.getAttribute('data-latex');
  for (const node of Array.from(root.querySelectorAll('iframe,audio'))) {
    const src = node.getAttribute('src') ?? '';
    // An element, so a player at the top of the document is still one of its blocks.
    const stand = node.ownerDocument.createElement('p');
    stand.textContent = allowedEmbed(src)?.href ?? src;
    node.replaceWith(stand);
  }
}
