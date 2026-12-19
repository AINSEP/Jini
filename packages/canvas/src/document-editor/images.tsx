import { createContext, useContext, useEffect, useState } from 'react';
import type { EditorTranslate } from './presentation-types.js';
import { Image } from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';

export type EditorImage = { id: string; label: string };
export type EditorImageSource = {
  images: readonly EditorImage[];
  resolve(input: { id: string }): Promise<string | undefined>;
};

export const EditorTranslation = createContext<EditorTranslate>((key) => key);

const scheme = 'library-image:';
export const imageReference = ({ id }: { id: string }) => scheme + id;

function readReference({ value }: { value: unknown }) {
  const match = typeof value === 'string' && /^library-image:([a-z\d][a-z\d_-]{0,99})$/iu.exec(value);
  return match ? match[1] : undefined;
}

const raster = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;

function ImageView({ node, resolve, embedded }: NodeViewProps & { resolve: EditorImageSource['resolve']; embedded: boolean }) {
  const t = useContext(EditorTranslation);
  const id = readReference({ value: node.attrs['src'] });
  const label = String(node.attrs['alt'] ?? '');
  const [asset, setAsset] = useState<{ id: string; src: string | undefined }>();
  useEffect(() => {
    if (!id) return;
    let canceled = false;
    const show = (src: string | undefined) => { if (!canceled) setAsset({ id, src }); };
    void resolve({ id }).then(show, () => show(undefined));
    return () => { canceled = true; };
  }, [id, resolve]);
  const inline = embedded && typeof node.attrs['src'] === 'string' && raster.test(node.attrs['src']) ? node.attrs['src'] : undefined;
  return <NodeViewWrapper className="document-editor-image">
    {inline ? <img alt={label} src={inline} draggable={false} /> : id && asset?.id === id && asset.src ? <img alt={label} src={asset.src} draggable={false} />
      : <span>{t(id && asset?.id !== id ? 'Loading {label}…' : '{label} is unavailable.', { label: label || t('Image') })}</span>}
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
