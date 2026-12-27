import type { SuggestionProps, SuggestionKeyDownProps } from '@tiptap/suggestion';

export type SuggestItem = { label: string; value: string };

/** A small listbox at the caret, for names and emoji typed in the text. */
export function suggestionList(label: () => string) {
  let box: HTMLDivElement | undefined;
  let current: SuggestionProps<SuggestItem> | undefined;
  let index = 0;
  const close = () => { box?.remove(); box = undefined; };
  const draw = () => {
    if (!box || !current) return;
    const owner = box.ownerDocument;
    box.replaceChildren(...current.items.map((item, at) => {
      const option = owner.createElement('button');
      option.type = 'button';
      option.className = 'jini-office-chrome-item';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(at === index));
      option.textContent = item.label;
      option.addEventListener('mousedown', event => { event.preventDefault(); current?.command(item); });
      return option;
    }));
    box.hidden = !current.items.length;
    const rect = current.clientRect?.();
    if (rect) Object.assign(box.style, { left: `${rect.left}px`, top: `${rect.bottom + 6}px` });
  };
  return () => ({
    onStart(props: SuggestionProps<SuggestItem>) {
      current = props;
      index = 0;
      const host = props.editor.view.dom.closest('.jini-office-docs-word-processor') ?? props.editor.view.dom.ownerDocument.body;
      box = host.ownerDocument.createElement('div');
      box.className = 'jini-office-chrome-panel jini-office-docs-suggestions';
      box.setAttribute('role', 'listbox');
      box.setAttribute('aria-label', label());
      host.append(box);
      draw();
    },
    onUpdate(props: SuggestionProps<SuggestItem>) { current = props; index = 0; draw(); },
    onKeyDown({ event }: SuggestionKeyDownProps) {
      const count = current?.items.length ?? 0;
      if (event.key === 'Escape') { close(); return true; }
      if (!box || !count) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        index = (index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
        draw();
        return true;
      }
      if (event.key !== 'Enter' && event.key !== 'Tab') return false;
      current!.command(current!.items[index]!);
      return true;
    },
    onExit: close,
  });
}
