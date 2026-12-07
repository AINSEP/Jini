const visualPrefix = 'https://canvas.invalid/item/';

export function sceneLink({ id }: { id: string }): string {
  // The scene link is an engine marker, never a navigable prototype hotspot.
  return visualPrefix + encodeURIComponent(id);
}

export function sceneId({ link }: { link: string | null | undefined }): string | undefined {
  if (!link?.startsWith(visualPrefix)) return undefined;
  try {
    return decodeURIComponent(link.slice(visualPrefix.length)) || undefined;
  } catch {
    return undefined;
  }
}
