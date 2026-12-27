import { ToolInputError } from '@jini-ai/core';
import { scanHtmlEmbedReferences, type PageHtmlEmbedRef } from '../core/html-embed-references.js';
import { isPlausibleMediaRefId } from '../widgets/markers/media-reference.js';

/** Resolve each marker in the current workspace, using the same media source and variant lookup as rendering. */
export type PageMediaEmbedLookup = (required: { workspaceId: string; ref: PageHtmlEmbedRef }) => Promise<boolean>;

export interface PageMediaEmbedValidationInput {
  readonly html: string;
  readonly workspaceId: string;
  readonly resolveMediaEmbed?: PageMediaEmbedLookup | undefined;
}

/** Share the renderer's marker projection and reject unavailable assets when the host binds its lookup. */
export async function assertPageMediaReferences(
  { html, workspaceId, resolveMediaEmbed }: PageMediaEmbedValidationInput,
  { scan = scanHtmlEmbedReferences }: { scan?: typeof scanHtmlEmbedReferences } = {},
): Promise<void> {
  for (const ref of scan({ html })) {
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
