import { posix } from 'node:path';
import type JSZip from 'jszip';
import { childAt, parseOfficeXml, relationId, type XmlElement } from './office-xml.js';

/** An XML part of the presentation and the parts it points to. */
export interface PptxPart {
  readonly path: string;
  readonly root: XmlElement;
  readonly links: readonly { readonly id: string; readonly type: string; readonly target: string }[];
}

export type LoadPart = (required: { path: string }) => Promise<PptxPart | undefined>;

function linkTarget({ path, target }: { path: string; target: string }): string {
  return target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(path), target);
}

function readLinks({ path, xml }: { path: string; xml: string }): PptxPart['links'] {
  return parseOfficeXml({ xml }).children
    // An external target is a web address, never a part to read.
    .filter(({ attributes }) => attributes.TargetMode !== 'External' && attributes.Target)
    .map(({ attributes }) => ({ id: attributes.Id ?? '', type: posix.basename(attributes.Type ?? ''), target: linkTarget({ path, target: attributes.Target! }) }));
}

/** Read parts once. Every slide of a deck usually shares the same few layouts and one theme. */
export function createPartLoader({ zip }: { zip: JSZip }): LoadPart {
  const loaded = new Map<string, Promise<PptxPart | undefined>>();
  async function read(path: string): Promise<PptxPart | undefined> {
    const xml = await zip.file(path)?.async('string');
    if (xml === undefined) return undefined;
    const links = await zip.file(posix.join(posix.dirname(path), '_rels', `${posix.basename(path)}.rels`))?.async('string');
    return { path, root: parseOfficeXml({ xml }), links: links === undefined ? [] : readLinks({ path, xml: links }) };
  }
  return ({ path }) => {
    const part = loaded.get(path) ?? read(path);
    loaded.set(path, part);
    return part;
  };
}

/** The first linked part of a type, such as the layout of a slide. */
export async function linkedPart({ part, type, load }: { part: PptxPart | undefined; type: string; load: LoadPart }): Promise<PptxPart | undefined> {
  const link = part?.links.find(candidate => candidate.type === type);
  return link && load({ path: link.target });
}

/** Parts named by an ordered id list, such as the slides of a presentation. */
export async function listedParts({ part, list, load }: { part: PptxPart; list: string; load: LoadPart }): Promise<PptxPart[]> {
  const ids = childAt({ element: part.root, path: [list] })?.children.map(relationId) ?? [];
  const parts: PptxPart[] = [];
  for (const id of ids) {
    const link = part.links.find(candidate => candidate.id === id);
    const listed = link && await load({ path: link.target });
    if (listed) parts.push(listed);
  }
  return parts;
}
