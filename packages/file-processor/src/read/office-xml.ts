import { SaxesParser } from 'saxes';
import { FileProcessingError } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';

/** One element of an Office part. Names have no namespace prefix, because files may choose their own. */
export interface XmlElement {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: XmlElement[];
  text: string;
}

const maxElements = 500_000;
const maxDepth = 200;

const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

/** Parse one part into elements. Saxes never loads external entities. */
export function parseOfficeXml({ xml }: { xml: string }): XmlElement {
  const root: XmlElement = { name: '', attributes: {}, children: [], text: '' };
  const open = [root];
  let count = 0;
  const parser = new SaxesParser();
  parser.on('error', cause => {
    throw new FileProcessingError({ code: 'denied', message: 'An Office part contains invalid XML.', cause });
  });
  parser.on('opentag', tag => {
    count += 1;
    requireWithin({ count, max: maxElements, message: 'An Office part has too many elements.' });
    // The tree is walked recursively, so nesting must stay well below the call stack limit.
    requireWithin({ count: open.length, max: maxDepth, message: 'An Office part is nested too deeply.' });
    const element: XmlElement = { name: localName(tag.name), attributes: tag.attributes as Record<string, string>, children: [], text: '' };
    open.at(-1)!.children.push(element);
    open.push(element);
  });
  const addText = (text: string) => { open.at(-1)!.text += text; };
  parser.on('text', addText);
  parser.on('cdata', addText);
  parser.on('closetag', () => { open.pop(); });
  parser.write(xml).close();
  return root.children[0] ?? root;
}

/** Follow a path of child names, such as `['cSld', 'spTree']`. */
export function childAt({ element, path }: { element: XmlElement | undefined; path: readonly string[] }): XmlElement | undefined {
  let current = element;
  for (const name of path) current = current?.children.find(child => child.name === name);
  return current;
}

/** Every descendant with this name, in document order. */
export function descendants({ element, name }: { element: XmlElement; name: string }): XmlElement[] {
  const found: XmlElement[] = [];
  const visit = (parent: XmlElement): void => parent.children.forEach(child => {
    if (child.name === name) found.push(child);
    visit(child);
  });
  visit(element);
  return found;
}

/** Text on one line, so that it cannot pass for a heading or an entry of its own. */
export const oneLine = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();

/** An XML boolean can be a digit or a word. */
export const isTrue = (value: string | undefined): boolean => value === '1' || value === 'true';
export const isFalse = (value: string | undefined): boolean => value === '0' || value === 'false';

/** The part a prefixed attribute points to, such as `r:id` or `r:embed`. A slide also has its own plain `id`. */
export function relationId(element: XmlElement): string | undefined {
  return Object.entries(element.attributes).find(([name]) => /:(?:id|embed)$/.test(name))?.[1];
}
