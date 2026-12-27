import type { SuggestionProps, SuggestionKeyDownProps } from '@tiptap/suggestion';

export type SuggestItem = { label: string; value: string };

const steps: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };
const choosing: readonly string[] = ['Enter', 'Tab'];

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
      if (event.key === 'Escape') { close(); return true; }
      const count = box ? current?.items.length ?? 0 : 0;
      if (!count) return false;
      const step = steps[event.key];
      if (step) { index = (index + count + step) % count; draw(); return true; }
      if (!choosing.includes(event.key)) return false;
      current!.command(current!.items[index]!);
      return true;
    },
    onExit: close,
  });
}
