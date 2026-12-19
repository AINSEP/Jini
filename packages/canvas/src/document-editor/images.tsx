import { createContext, useContext, useEffect, useState } from 'react';
import { english, type EditorTranslate } from './presentation-types.js';
import { Image } from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';

export type EditorImage = { id: string; label: string };
export type EditorImageSource = {
  images: readonly EditorImage[];
  resolve(input: { id: string }): Promise<string | undefined>;
};

export const EditorTranslation = createContext<EditorTranslate>(english);

const scheme = 'library-image:';
export const imageReference = ({ id }: { id: string }) => scheme + id;

function readReference({ value }: { value: unknown }) {
  const match = typeof value === 'string' && /^library-image:([a-z\d][a-z\d_-]{0,99})$/iu.exec(value);
  return match ? match[1] : undefined;
}

const raster = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;

function useResolvedAsset(id: string | undefined, resolve: EditorImageSource['resolve']) {
  const [asset, setAsset] = useState<{ id: string; src: string | undefined }>();
  useEffect(() => {
    // Reference resolution is opt-in; pasted external URLs must not trigger a request.
    if (!id) return;
    let canceled = false;
    const show = (src: string | undefined) => { if (!canceled) setAsset({ id, src }); };
    void resolve({ id }).then(show, () => show(undefined));
    return () => { canceled = true; };
  }, [id, resolve]);
  return asset;
}

function embeddedSource(value: unknown, embedded: boolean) {
  return embedded && typeof value === 'string' && raster.test(value) ? value : undefined;
}

function assetStatus(id: string | undefined, asset: ReturnType<typeof useResolvedAsset>) {
  // Only a matching receipt settles the current lookup, even when no image is available.
  if (asset?.id === id) return { src: asset?.src, status: '{label} is unavailable.' };
  return { src: undefined, status: id ? 'Loading {label}…' : '{label} is unavailable.' };
}

function ImageView({ node, resolve, embedded, useResolvedAssetHook = useResolvedAsset }: NodeViewProps & {
  resolve: EditorImageSource['resolve'];
  embedded: boolean;
  useResolvedAssetHook?: typeof useResolvedAsset;
}) {
  const t = useContext(EditorTranslation);
  const id = readReference({ value: node.attrs['src'] });
  const alt = String(node.attrs['alt'] ?? '');
  const asset = useResolvedAssetHook(id, resolve);
  const resolved = assetStatus(id, asset);
  const src = embeddedSource(node.attrs['src'], embedded) ?? resolved.src;
  return <NodeViewWrapper className="document-editor-image">
    {src ? <img alt={alt} src={src} draggable={false} /> : <span>{t(resolved.status, { label: alt || t('Image') })}</span>}
  </NodeViewWrapper>;
}

export function assetImage({ resolve, embedded = false }: { resolve: EditorImageSource['resolve']; embedded?: boolean }) {
  return Image.extend({
    parseHTML: () => [{ tag: 'span[data-library-image]', getAttrs: (element) => ({
      src: element.getAttribute('data-library-image'), alt: element.getAttribute('aria-label'),
    }) }, ...(embedded ? [{ tag: 'img[src^="data:image/"]', getAttrs: (element: HTMLElement) => {
      const src = element.getAttribute('src') ?? '';
      return raster.test(src) ? { src, alt: element.getAttribute('alt'), width: element.getAttribute('width'), height: element.getAttribute('height') } : false as const;
    } }] : [])],
    renderHTML: ({ node }) => embedded && raster.test(String(node.attrs['src'])) ? ['img', {
      src: node.attrs['src'], alt: node.attrs['alt'], width: node.attrs['width'], height: node.attrs['height'],
    }] : ['span', { 'data-library-image': node.attrs['src'], 'aria-label': node.attrs['alt'] }],
    addNodeView: () => ReactNodeViewRenderer((props) => <ImageView {...props} resolve={resolve} embedded={embedded} />),
  });
}
