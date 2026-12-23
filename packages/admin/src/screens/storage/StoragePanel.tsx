import type { ButtonHTMLAttributes, ElementType } from 'react';

// Layout only, so no host stylesheet is needed to keep these from rendering as browser-default lists.
const PLAIN_LIST = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.25rem' } as const;
const LINK_ROW = { listStyle: 'none', margin: '1rem 0 0', padding: 0, display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1.25rem' } as const;

export function StoragePanel({ useStorage, kit: { Button }, copy, links }: {
  useStorage: () => {
    phase: 'load' | 'ready' | 'dry-run' | 'outcomes' | 'confirm' | 'live' | 'done';
    classes: Record<'automatic' | 'yours' | 'shown', readonly { id: string; label: string; bytes: string }[]>;
    outcomes: readonly { id: string; label: string; outcome: string }[];
    canConfirm: boolean; lastAutomaticPass?: string; freed?: string; failures?: string; notice?: string;
    dryRun: () => void; confirm: () => void; cleanup: () => void;
  };
  kit: { Button: ElementType<ButtonHTMLAttributes<HTMLButtonElement>> };
  copy: { automatic: string; yours: string; shown: string; dryRun: string; confirm: string; clean: string; lastAutomaticPass: string; freed: string; failures: string };
  links: readonly { label: string; href: string }[];
}, _optional = {}) {
  const storage = useStorage();
  // Measurement comes before offering a destructive choice so the owner can review its scope.
  // No wrapper element: each card must be a direct child of the host's `.jini-page` to get its gap.
  return <>
    {/* `.jini-card`/`.jini-card-title` (the host stylesheet), the section primitive sibling screens use; a bare
        `<h2>` renders at the UA default and reads as unstyled text (live-found on the Storage page, 2026-11-25). */}
    {(['automatic', 'yours', 'shown'] as const).map(kind => <section key={kind} className="jini-card">
      <h2 className="jini-card-title">{copy[kind]}</h2>
      <ul style={PLAIN_LIST}>{storage.classes[kind].map(item => <li key={item.id}>{item.label}: {item.bytes}</li>)}</ul>
    </section>)}
    <section className="jini-card">
      <h2 className="jini-card-title">{copy.clean}</h2>
      {storage.lastAutomaticPass === undefined ? null : <p className="jini-field-hint">{copy.lastAutomaticPass}: {storage.lastAutomaticPass}</p>}
      {storage.notice === undefined ? null : <p role="status">{storage.notice}</p>}
      {storage.outcomes.length === 0 ? null : <ul style={PLAIN_LIST}>{storage.outcomes.map(item => <li key={item.id}>{item.label}: {item.outcome}</li>)}</ul>}
      <StorageAction Button={Button} storage={storage} copy={copy} />
      {storage.freed === undefined ? null : <p>{copy.freed}: {storage.freed}</p>}
      {storage.failures === undefined ? null : <p role="alert">{copy.failures}: {storage.failures}</p>}
      {links.length === 0 ? null : <ul style={LINK_ROW}>{links.map(link => <li key={link.href}><a href={link.href}>{link.label}</a></li>)}</ul>}
    </section>
  </>;
}

/** The one phase-gated action button (dry run, confirm, or clean), or nothing. */
function StorageAction({ Button, storage, copy }: {
  Button: ElementType<ButtonHTMLAttributes<HTMLButtonElement>>;
  storage: Pick<ReturnType<Parameters<typeof StoragePanel>[0]['useStorage']>, 'phase' | 'canConfirm' | 'dryRun' | 'confirm' | 'cleanup'>;
  copy: { dryRun: string; confirm: string; clean: string };
}) {
  if (storage.phase === 'ready') return <Button type="button" onClick={storage.dryRun}>{copy.dryRun}</Button>;
  if (storage.phase === 'outcomes' && storage.canConfirm) return <Button type="button" onClick={storage.confirm}>{copy.confirm}</Button>;
  if (storage.phase === 'confirm' && storage.canConfirm) return <Button type="button" onClick={storage.cleanup}>{copy.clean}</Button>;
  return null;
}
