import { useState, type FormEvent } from 'react';
import type { CanvasGuide } from '../contracts.js';
import type { DesignCommandInput } from '../schemas.js';

type SetGuidesInput = DesignCommandInput<'design.screen.setGuides'>;

export interface GuidesPanelProps {
  readonly selection: Omit<SetGuidesInput, 'guides'> & { readonly guides?: readonly CanvasGuide[] };
  readonly showRulers: boolean;
  readonly onShowRulersChange: (visible: boolean) => void;
  readonly setGuides: (input: SetGuidesInput) => Promise<{ readonly revision: number }>;
  readonly labels: Readonly<Record<
    'title' | 'rulers' | 'axis' | 'x' | 'y' | 'position' | 'color' |
    'add' | 'remove' | 'save' | 'pending' | 'failure', string
  >>;
}

function GuideFields({ guide, labels, change, remove }: {
  guide: CanvasGuide;
  labels: GuidesPanelProps['labels'];
  change: (guide: CanvasGuide) => void;
  remove: () => void;
}) {
  const { color, ...withoutColor } = guide;
  return <fieldset>
    <legend>{guide.id}</legend>
    <label>{labels.axis}<select value={guide.axis} onChange={event =>
      change({ ...guide, axis: event.currentTarget.value === 'x' ? 'x' : 'y' })}>
      <option value="x">{labels.x}</option>
      <option value="y">{labels.y}</option>
    </select></label>
    <label>{labels.position}<input type="number" min={-100000} max={100000} step="any" required
      value={Number.isNaN(guide.position) ? '' : guide.position}
      onChange={event => change({ ...guide, position: event.currentTarget.valueAsNumber })} /></label>
    <label>{labels.color}<input pattern="#[0-9a-fA-F]{6}" value={color ?? ''}
      onChange={event => {
        const value = event.currentTarget.value;
        change(value === '' ? withoutColor : { ...guide, color: value });
      }} /></label>
    <button type="button" onClick={remove}>{labels.remove}</button>
  </fieldset>;
}

function GuideEditor({ selection, setGuides, labels }: GuidesPanelProps) {
  const { boardId, screenId, expectedRevision, guides = [] } = selection;
  const [draft, setDraft] = useState<readonly CanvasGuide[] | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const entries = draft ?? guides;

  function add() {
    const ids = new Set(entries.map(guide => guide.id));
    const id = Array.from({ length: 200 }, (_, index) => `guide-${index + 1}`).find(candidate => !ids.has(candidate));
    // A full list is already at the command's capacity.
    if (id !== undefined) setDraft([...entries, { id, axis: 'x', position: 0 }]);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A keyboard submit must also respect a pending write or an untouched form.
    if (pending || !draft) return;
    setPending(true);
    setFailed(false);
    try {
      await setGuides({ boardId, screenId, expectedRevision, guides: draft });
      setDraft(null);
    } catch {
      // Keep the edited array available after a failed or denied command.
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return <form onSubmit={save}>
    <fieldset disabled={pending}>
      {entries.map(guide => <GuideFields key={guide.id} guide={guide} labels={labels}
        change={next => setDraft(entries.map(entry => entry.id === guide.id ? next : entry))}
        remove={() => setDraft(entries.filter(entry => entry.id !== guide.id))} />)}
      <button type="button" onClick={add} disabled={entries.length >= 200}>{labels.add}</button>
      <button type="submit" disabled={!draft}>{labels.save}</button>
    </fieldset>
    {pending && <p role="status">{labels.pending}</p>}
    {failed && <p role="alert">{labels.failure}</p>}
  </form>;
}

/** Toggle local rulers and submit a screen guide replacement through the host. */
export function GuidesPanel(props: GuidesPanelProps) {
  const { labels, selection, showRulers, onShowRulersChange } = props;
  return <section aria-label={labels.title}>
    <h3>{labels.title}</h3>
    <label><input type="checkbox" checked={showRulers}
      onChange={event => onShowRulersChange(event.currentTarget.checked)} />{labels.rulers}</label>
    <GuideEditor key={JSON.stringify([selection.boardId, selection.screenId, selection.expectedRevision])} {...props} />
  </section>;
}
