/** What typing on a slide writes back. Shared by the editable preview and the editor. */
import type { SlideContent } from './schema.js';

/** Where an element's own text sits in the slide's HTML source, as `start:end` entries. Only editable previews carry it. */
export const textStampAttribute = 'data-jini-text';
/** Where an element's start tag sits in the slide's HTML source, as `start:end`. Only editable previews with boxes carry it. */
export const boxStampAttribute = 'data-jini-box';

/** Which structured field an element shows. Only editable previews carry it. */
export const fieldStampAttribute = 'data-jini-field';

export type TextField = 'title' | 'subtitle' | `bullets.${number}` | `${'left' | 'right'}.${'heading' | 'text'}`;

/** Escapes text the way stored slide HTML is serialized, so unchanged characters stay as they were. */
export function encodeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\u00a0', '&nbsp;');
}

const columnField = /^(left|right)\.(heading|text)$/u;
const bulletField = /^bullets\.(\d+)$/u;

export function readField(content: SlideContent, field: string): string | undefined {
  if (field === 'title') return content.title;
  if (content.layout === 'title') return field === 'subtitle' ? content.subtitle : undefined;
  if (content.layout === 'bullets') {
    const bullet = bulletField.exec(field);
    return bullet ? content.bullets[Number(bullet[1])] : undefined;
  }
  if (content.layout !== 'two-column') return undefined;
  const column = columnField.exec(field);
  return column ? content[column[1] as 'left' | 'right'][column[2] as 'heading' | 'text'] : undefined;
}

/** A field this slide does not have leaves the content unchanged. */
export function writeField(content: SlideContent, field: string, value: string): SlideContent {
  if (readField(content, field) === undefined) return content;
  if (field === 'title') return { ...content, title: value };
  if (content.layout === 'title') return { ...content, subtitle: value };
  if (content.layout === 'bullets') {
    const at = Number(bulletField.exec(field)![1]);
    return { ...content, bullets: content.bullets.map((bullet, index) => index === at ? value : bullet) };
  }
  if (content.layout !== 'two-column') return content;
  const [, side, key] = columnField.exec(field) as unknown as [string, 'left' | 'right', 'heading' | 'text'];
  return { ...content, [side]: { ...content[side], [key]: value } };
}
