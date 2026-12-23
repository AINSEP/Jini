import { createContext, useContext, useEffect, useState } from 'react';
import type { EditorTranslate } from './presentation-types.js';
import { checkDocumentImageSize, documentImageData, documentImageId } from '../asset-ref.js';
import { Image } from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';

export type EditorImage = { id: string; label: string };
export type EditorImageSource = {
  images: readonly EditorImage[];
  fetch?: typeof globalThis.fetch;
  /**
   * Reads an image the person names by address. A host that has this decides which addresses are allowed.
   * Without it the page fetches the address itself with `fetch`, checking only for HTTPS, the type and the size.
   */
  readLink?(url: string): Promise<Blob>;
  resolve(input: { id: string }): Promise<string | undefined>;
};

export async function embeddedImage(file: Blob) {
  checkDocumentImageSize(file.size);
  return documentImageData(new Uint8Array(await file.arrayBuffer()));
}

export const EditorTranslation = createContext<EditorTranslate>((key) => key);

const scheme = 'library-image:';
export const imageReference = ({ id }: { id: string }) => scheme + id;

const raster = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;

function imageSource(state: { value: unknown; embedded: boolean; id: string | undefined; asset: { id: string; src: string | undefined } | undefined }) {
  const { value, embedded, id, asset } = state;
  if (embedded && typeof value === 'string' && raster.test(value)) return value;
  return id && asset?.id === id ? asset.src : undefined;
}

function ImageView({ node, resolve, embedded }: NodeViewProps & { resolve: EditorImageSource['resolve']; embedded: boolean }) {
  const t = useContext(EditorTranslation);
  const id = documentImageId(node.attrs['src']);
  const label = String(node.attrs['alt'] ?? '');
  const [asset, setAsset] = useState<{ id: string; src: string | undefined }>();
  useEffect(() => {
    if (!id) return;
    let canceled = false;
    const show = (src: string | undefined) => { if (!canceled) setAsset({ id, src }); };
    void resolve({ id }).then(show, () => show(undefined));
    return () => { canceled = true; };
  }, [id, resolve]);
  const src = imageSource({ value: node.attrs['src'], embedded, id, asset });
  return <NodeViewWrapper className="jini-office-docs-editor-image">
    {src ? <img alt={label} src={src} draggable={false} />
      : <span>{t(id && asset?.id !== id ? 'Loading {label}…' : '{label} is unavailable in the Library.', { label: label || t('Image') })}</span>}
  </NodeViewWrapper>;
}

export function libraryImage({ resolve, embedded = false }: { resolve: EditorImageSource['resolve']; embedded?: boolean }) {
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
