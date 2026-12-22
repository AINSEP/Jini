import { posix } from 'node:path';
import type JSZip from 'jszip';
import type { FileOperationOptions } from '../base/contracts.js';
import { childAt, parseOfficeXml, relationId, type XmlElement } from './office-xml.js';

/** An XML part of the presentation and the parts it points to. */
export interface PptxPart {
  readonly path: string;
  readonly root: XmlElement;
  /** Target paths by relationship id. */
  readonly links: ReadonlyMap<string, string>;
  /** The first target path of each relationship type. */
  readonly firstOfType: ReadonlyMap<string, string>;
}

export type LoadPart = (required: { path: string }) => Promise<PptxPart | undefined>;

function linkTarget({ path, target }: { path: string; target: string }): string {
  return target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(path), target);
}

function readLinks({ path, xml }: { path: string; xml: string | undefined }): Pick<PptxPart, 'links' | 'firstOfType'> {
  const found = xml === undefined ? [] : parseOfficeXml({ xml }).children
    // An external target is a web address, never a part to read.
    .filter(({ attributes }) => attributes.TargetMode !== 'External' && attributes.Target)
    .map(({ attributes }) => ({ id: attributes.Id ?? '', type: posix.basename(attributes.Type ?? ''), target: linkTarget({ path, target: attributes.Target! }) }));
  // A map keeps the last entry of a key, so reverse to keep the first.
  return { links: new Map(found.map(({ id, target }) => [id, target])), firstOfType: new Map(found.toReversed().map(({ type, target }) => [type, target])) };
}

/** Read parts once. Every slide of a deck usually shares the same few layouts and one theme. */
export function createPartLoader({ zip }: { zip: JSZip }, { signal }: FileOperationOptions = {}): LoadPart {
  const loaded = new Map<string, Promise<PptxPart | undefined>>();
  async function read(path: string): Promise<PptxPart | undefined> {
    const xml = await zip.file(path)?.async('string');
    if (xml === undefined) return undefined;
    const links = await zip.file(posix.join(posix.dirname(path), '_rels', `${posix.basename(path)}.rels`))?.async('string');
    return { path, root: parseOfficeXml({ xml }), ...readLinks({ path, xml: links }) };
  }
  return async ({ path }) => {
    signal?.throwIfAborted();
    const part = loaded.get(path) ?? read(path);
    loaded.set(path, part);
    return part;
  };
}

/** The first linked part of a type, such as the layout of a slide. */
export async function linkedPart({ part, type, load }: { part: PptxPart | undefined; type: string; load: LoadPart }): Promise<PptxPart | undefined> {
  const path = part?.firstOfType.get(type);
  return path === undefined ? undefined : load({ path });
}

/**
 * Parts named by an ordered id list, such as the slides of a presentation.
 * Each part belongs to one list, once. `claimed` skips repeats, so a small file cannot ask for endless work.
 */
export async function listedParts({ part, list, load, claimed }: { part: PptxPart; list: string; load: LoadPart; claimed: Set<string> }): Promise<PptxPart[]> {
  const ids = childAt({ element: part.root, path: [list] })?.children.map(relationId) ?? [];
  const parts: PptxPart[] = [];
  for (const id of ids) {
    const path = id === undefined ? undefined : part.links.get(id);
    if (path === undefined || claimed.has(path)) continue;
    claimed.add(path);
    const listed = await load({ path });
    if (listed) parts.push(listed);
  }
  return parts;
}
