import { useContext, useEffect, useState, type RefObject } from 'react';
import type { Editor } from '@tiptap/react';
import type { TableOfContentData } from '@tiptap/extension-table-of-contents';
import { EditorCopy } from './copy.js';

type Margins = { width: number; height: number; top: number; right: number; bottom: number; left: number };

/** The page's size and padding as drawn, which is what the rulers show. */
function useMargins(page: HTMLElement | null, zoom: number, setup: string) {
  const [margins, setMargins] = useState<Margins>();
  useEffect(() => {
    const view = page?.ownerDocument.defaultView;
    const Resize = view?.ResizeObserver;
    if (!page || !view || !Resize) return;
    const read = () => {
      const style = view.getComputedStyle(page);
      const side = (value: string) => Number.parseFloat(value) || 0;
      setMargins({ width: page.offsetWidth, height: page.offsetHeight, top: side(style.paddingTop), right: side(style.paddingRight),
        bottom: side(style.paddingBottom), left: side(style.paddingLeft) });
    };
    const observer = new Resize(read);
    observer.observe(page);
    read();
    return () => observer.disconnect();
  }, [page, zoom, setup]);
  return margins;
}

/** Display only: the margins come from page setup. */
export function Rulers({ page, zoom, setup, useMarginsHook = useMargins }: {
  page: HTMLElement | null; zoom: number; setup: string; useMarginsHook?: typeof useMargins;
}) {
  const margins = useMarginsHook(page, zoom, setup);
  if (!margins?.width) return null;
  const { width, height, top, right, bottom, left } = margins;
  const scale = zoom / 100;
  const size = (value: number) => `${value * scale}px`;
  return <>
    <div className="jini-office-docs-ruler" data-axis="x" aria-hidden="true" style={{ width: size(width) }}>
      <span style={{ width: size(left) }} /><span style={{ width: size(right) }} />
    </div>
    <div className="jini-office-docs-ruler" data-axis="y" aria-hidden="true" style={{ height: size(height), left: `max(0px, calc(50% - ${size(width / 2)} - 20px))` }}>
      <span style={{ height: size(top) }} /><span style={{ height: size(bottom) }} />
    </div>
  </>;
}

/** The headings beside the page. Choosing one moves the cursor there. */
export function Outline({ editor, items }: { editor: Editor; items: TableOfContentData }) {
  const t = useContext(EditorCopy);
  return <nav className="jini-office-docs-outline" aria-label={t('Document outline')}>
    {items.length ? items.map(item => <button key={item.id} type="button" data-level={item.originalLevel}
      onClick={() => editor.chain().focus(item.pos + 1).scrollIntoView().run()}>{item.textContent}</button>)
      : <p>{t('Add headings to see them here.')}</p>}
  </nav>;
}

export type PageRef = RefObject<HTMLDivElement | null>;
