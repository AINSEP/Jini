import { SaxesParser } from 'saxes';
import type { RoutineMatch } from './handlers.js';

function invalid(): never {
  throw new Error('Invalid RSS or Atom document');
}

function resolveLink(link: string | undefined, base: string) {
  return link ? URL.parse(link, base)?.href : undefined;
}

function validateRoot(stack: string[]) {
  if (stack.length === 1 && !['rss', 'feed', 'RDF'].includes(stack[0]!)) invalid();
}

function match(fields: Record<string, string>, base: string): RoutineMatch | undefined {
  const url = resolveLink(fields.link?.trim(), base);
  const key = fields.id?.trim() || fields.guid?.trim() || url;
  if (!key) return;
  return { key, title: fields.title?.trim() || 'Feed item', ...(url ? { url } : {}) };
}

export function parseXmlFeed(text: string, base: string) {
  const parser = new SaxesParser({ xmlns: true });
  const matches: RoutineMatch[] = [];
  const stack: string[] = [];
  let fields: Record<string, string> = {};
  let entryDepth = 0;

  function content(value: string) {
    const field = stack[entryDepth];
    if (!entryDepth || !field || !['title', 'id', 'guid', 'link'].includes(field)) return;
    fields[field] = (fields[field] ?? '') + value;
  }

  parser.on('doctype', invalid);
  parser.on('opentag', tag => {
    stack.push(tag.local);
    validateRoot(stack);
    if (stack.length > 64) invalid();
    const path = stack.join('/');
    if (['rss/channel/item', 'feed/entry', 'RDF/item'].includes(path)) {
      fields = {};
      entryDepth = stack.length;
    }
    if (path === 'feed/entry/link' && (tag.attributes.rel?.value ?? 'alternate') === 'alternate') {
      fields.link = tag.attributes.href?.value ?? '';
    }
  });
  parser.on('text', content);
  parser.on('cdata', content);
  parser.on('closetag', () => {
    if (stack.length === entryDepth) {
      const item = match(fields, base);
      if (item) matches.push(item);
      entryDepth = 0;
    }
    stack.pop();
  });
  parser.write(text).close();
  return matches;
}
