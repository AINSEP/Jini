import { useContext, useEffect, useRef, useState } from 'react';
import { EditorCopy } from './copy.js';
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

export async function embeddedImage(file: Blob, limit?: number) {
  checkDocumentImageSize(file.size, limit);
  return documentImageData(new Uint8Array(await file.arrayBuffer()), limit);
}

const scheme = 'library-image:';
export const imageReference = ({ id }: { id: string }) => scheme + id;

const raster = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;

function imageSource(state: { value: unknown; embedded: boolean; id: string | undefined; asset: { id: string; src: string | undefined } | undefined }) {
  const { value, embedded, id, asset } = state;
  if (embedded && typeof value === 'string' && raster.test(value)) return value;
  return id && asset?.id === id ? asset.src : undefined;
}

/** Drag the corner, or use the arrow keys on it, to resize a picture. */
function ResizeHandle({ width, resize }: { width: () => number; resize: (width: number) => void }) {
  const t = useContext(EditorCopy);
  const drag = useRef<{ from: number; width: number }>(undefined);
  const clamp = (value: number) => resize(Math.round(Math.min(2000, Math.max(40, value))));
  return <button type="button" className="jini-office-docs-image-resize" aria-label={t('Resize picture')} title={t('Resize picture')} contentEditable={false}
    onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); drag.current = { from: event.clientX, width: width() }; }}
    onPointerMove={(event) => { if (drag.current) clamp(drag.current.width + event.clientX - drag.current.from); }}
    onPointerUp={() => { drag.current = undefined; }}
    onKeyDown={(event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      clamp(width() + (event.key === 'ArrowLeft' ? -20 : 20));
    }} />;
}

function ImageView({ node, resolve, embedded, editor, updateAttributes }: NodeViewProps & { resolve: EditorImageSource['resolve']; embedded: boolean }) {
  const t = useContext(EditorCopy);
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
  const picture = useRef<HTMLImageElement>(null);
  const width = Number(node.attrs['width']) || undefined;
  return <NodeViewWrapper className="jini-office-docs-editor-image">
    {src && editor.isEditable && <ResizeHandle width={() => picture.current?.offsetWidth || width || 300} resize={(next) => updateAttributes({ width: next, height: null })} />}
    {src ? <img ref={picture} alt={label} src={src} width={width} draggable={false} />
      : <span>{t(id && asset?.id !== id ? 'Loading {label}…' : '{label} is unavailable in the Library.', { label: label || t('Image') })}</span>}
  </NodeViewWrapper>;
}

export function libraryImage({ resolve, embedded = false }: { resolve: EditorImageSource['resolve']; embedded?: boolean }) {
  return Image.extend({
    parseHTML: () => [{ tag: 'span[data-library-image]', getAttrs: (element) => ({
      src: element.getAttribute('data-library-image'), alt: element.getAttribute('aria-label'), width: element.getAttribute('data-width'),
    }) }, ...(embedded ? [{ tag: 'img[src^="data:image/"]', getAttrs: (element: HTMLElement) => {
      const src = element.getAttribute('src') ?? '';
      return raster.test(src) ? { src, alt: element.getAttribute('alt'), width: element.getAttribute('width'), height: element.getAttribute('height') } : false as const;
    } }] : [])],
    renderHTML: ({ node }) => embedded && raster.test(String(node.attrs['src'])) ? ['img', {
      src: node.attrs['src'], alt: node.attrs['alt'], width: node.attrs['width'], height: node.attrs['height'],
    }] : ['span', { 'data-library-image': node.attrs['src'], 'aria-label': node.attrs['alt'],
      ...(node.attrs['width'] ? { 'data-width': node.attrs['width'] } : {}) }],
    addNodeView: () => ReactNodeViewRenderer((props) => <ImageView {...props} resolve={resolve} embedded={embedded} />),
  });
}
