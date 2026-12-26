import { ToolInputError } from '@jini-ai/core';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { scanHtmlEmbeds, type PageHtmlEmbedRef } from '../widgets/html/html-embeds.js';
import { isPlausibleMediaRefId } from '../widgets/markers/media-reference.js';

/** Inspect rendered markup, leaving widget placement JSON to its existing resolver. */
function hasBareMediaToken({ html }: { html: string }, _options = {}): boolean {
  const nodes: DefaultTreeAdapterMap['childNode'][] = [...parseFragment(html).childNodes];
  const token = /\{\{\s*media:/;
  while (nodes.length) {
    const node = nodes.pop()!;
    if (nodeHasBareMediaToken(node, token)) return true;
    if ('childNodes' in node) nodes.push(...node.childNodes);
    if ('content' in node) nodes.push(...node.content.childNodes);
  }
  return false;
}

function nodeHasBareMediaToken(node: DefaultTreeAdapterMap['childNode'], token: RegExp): boolean {
  if ('value' in node && token.test(node.value)) return true;
  return 'attrs' in node && node.attrs.some(attr => attr.name !== 'data-embed-config' && token.test(attr.value));
}

/** Refuse widget-only tokens before a page write or doc-to-HTML conversion can persist them.
 * @returns The validated HTML unchanged.
 * @throws ToolInputError with a supported media-embed alternative.
 * @complexity O(n) time and space in HTML length; no I/O.
 */
export function requirePageAuthoringHtml({ html }: { html: string }, _options = {}): string {
  if (hasBareMediaToken({ html })) {
    throw new ToolInputError({ message: '{{media:slug}} tokens work in Media widget HTML mode only and would leave a broken photo in page HTML. Use a media embed such as <div data-embed-config=\'{"type":"media","slug":"pastry-counter-3"}\'></div> with the asset\'s actual slug, or use its public URL in src.' });
  }
  return html;
}

/** Resolve each marker in the current workspace, using the same media source and variant lookup as rendering. */
export type PageMediaEmbedLookup = (required: { workspaceId: string; ref: PageHtmlEmbedRef }) => Promise<boolean>;

/** Share the renderer's marker parsing and reject unavailable assets when the host binds its lookup. */
export async function assertPageMediaReferences({ html, workspaceId, resolveMediaEmbed }: {
  html: string; workspaceId: string; resolveMediaEmbed?: PageMediaEmbedLookup | undefined;
}, _options = {}): Promise<void> {
  for (const ref of scanHtmlEmbeds({ html })) {
    if (ref.type !== 'media') continue;
    if (!hasUsableMediaReference(ref)) {
      throw new ToolInputError({ message: 'A media embed needs a valid asset ID or slug and, if supplied, a valid variant. Copy the embed code from the media library.' });
    }
    if (resolveMediaEmbed && !await resolveMediaEmbed({ workspaceId, ref })) {
      throw new ToolInputError({ message: 'A media asset or its selected variant is unavailable in this workspace. Choose a current asset from the media library.' });
    }
  }
}

function hasUsableMediaReference(ref: PageHtmlEmbedRef): boolean {
  return isPlausibleMediaRefId({ value: ref.id ?? ref.slug }) &&
    (ref.config?.variant === undefined || isPlausibleMediaRefId({ value: ref.variant }));
}
