import type { SyntheticEvent } from 'react';
import { slideSize, type SlideContent } from '../../slides.js';
import type { DocumentsUi } from './ports.js';
import type { TypingRun, TypingTarget } from './slide-typing.js';
import { TypingField } from './TypingField.js';

export type Frame = { html: string; content: SlideContent; load: number };
export type OpenRun = { run: TypingRun; value: string; scale: number; width: number; opening: number };
type Translate = ReturnType<DocumentsUi['useT']>;

/** The slide's frame, or why there is none yet. */
export function TypingFrame({ t, frame, width, label, overlaid, error, onLoad }: {
  t: Translate; frame: Frame | undefined; width: number; label: string; overlaid: boolean; error: string;
  onLoad(event: SyntheticEvent<HTMLIFrameElement>, loaded: Frame): void;
}) {
  // Kept as "greater than", so a width that is not a number draws nothing either.
  const drawable = width > 0;
  if (!frame || !drawable) return <span className="jini-office-slide-html-status" role={error ? 'alert' : 'status'}>{error ? t(error) : t('Rendering slide…')}</span>;
  return <iframe key={`frame:${frame.load}`} sandbox="allow-same-origin" title={label} srcDoc={frame.html} onLoad={(event) => onLoad(event, frame)}
    inert={overlaid} style={{ width: slideSize.width, height: slideSize.height,
      ...(overlaid ? { transform: `scale(${width / slideSize.width})` } : { zoom: width / slideSize.width }) }} />;
}

export function TypingPlaces({ t, places, scale, disabled, onOpen, onPick }: {
  t: Translate; places: TypingTarget[]; scale: number; disabled: boolean; onOpen(run: TypingRun, scale: number): void; onPick(element: Element): void;
}) {
  return places.map(({ key, element, rect, run }) => <button key={key} type="button" className="jini-office-slide-typing-target" aria-label={`${t('Edit')} ${t('Slide text')}`}
    disabled={disabled} onClick={() => { onPick(element); onOpen(run(), scale); }}
    style={{ left: rect.x * scale, top: rect.y * scale, width: Math.max(24, rect.width * scale), height: Math.max(16, rect.height * scale) }} />);
}

export function OpenTypingField({ t, field, onType, onClose }: {
  t: Translate; field: OpenRun | undefined; onType(field: OpenRun, value: string): void; onClose(): void;
}) {
  if (!field) return null;
  return <TypingField key={`field:${field.opening}`} label={t('Slide text')} value={field.value} multiline={field.run.multiline} wraps={field.run.wraps}
    style={{
      left: field.run.rect.x * field.scale, top: field.run.rect.y * field.scale,
      width: Math.max(160, field.run.rect.width * field.scale + 32),
      // At least one line of the input's own line height, or a large heading would scroll inside it.
      height: Math.max(28, field.run.rect.height * field.scale + 8, field.run.fontSize * field.scale * 1.23 + 8),
      fontSize: Math.max(12, field.run.fontSize * field.scale), ...field.run.font,
    }}
    onChange={(value) => onType(field, value)}
    onClose={onClose} />;
}
