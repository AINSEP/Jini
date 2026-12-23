import { useMediaLibraryQuery } from './MediaQuery.hooks.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMediaController } from './MediaPorts.hooks.js';
import { createEditMediaController } from '../../controllers/edit-media.controller.js';
import type { MediaApiPort } from '../../ports.js';
import type { MediaAsset, MediaMetadataPatch, UploadInput } from '../../models.js';
import { canReplaceMedia, mediaEmbedSnippet, parseOptionalPixelSize, safeMediaUrl } from '../../rules.js';
import { parseMediaHtmlAttributes, describeMediaHtmlAttributeError } from '../../html-attributes.js';
import { VERSION_CONFLICT_MESSAGE } from '../../../shell/lib/version-conflict.js';
import { useOptionalAdminKit } from '../../../react/kit.js';
import { useMediaPorts } from './MediaPorts.hooks.js';
export interface EditMediaPanelProps {
  readonly api: MediaApiPort;
  readonly item: MediaAsset;
  readonly onSaved: (required?: { message?: string }) => void | Promise<void>;
  readonly onClose: () => void;
  /** Opens with focus on the replace control rather than the title. */
  readonly startAtReplace?: boolean;
  /** Offered only by hosts with no trash; the caller owns the confirmation. */
  readonly onDelete?: () => void;
}
/** Draft value for an edited field: pixel sizes parse, optional text clears to null when blank. */
function draftFieldValue(key: string, value: string) {
  if (key === 'width' || key === 'height') return parseOptionalPixelSize({ value });
  if (key === 'cssClass' || key === 'htmlAttributes') return value.trim() === '' ? null : value;
  return value;
}
type EditController = ReturnType<typeof createEditMediaController>;
type EditSnapshot = ReturnType<EditController['getSnapshot']> | null | undefined;
const FIELD_DEFS = [
  { key: 'title', label: 'Title', handle: 'title' },
  { key: 'alt', label: 'Alt', handle: 'alt' },
  { key: 'slug', label: 'Slug', handle: 'slug' },
  { key: 'caption', label: 'Caption', handle: 'caption' },
  { key: 'credit', label: 'Credit', handle: 'credit' },
  { key: 'width', label: 'Width (px)', handle: 'width' },
  { key: 'height', label: 'Height (px)', handle: 'height' },
  { key: 'cssClass', label: 'CSS class (optional)', handle: 'css-class' },
  { key: 'htmlAttributes', label: 'HTML attributes (optional)', handle: 'html-attributes' },
];
function buildEditFields(
  { snapshot, controller, titleRef, hint }: {
    snapshot: EditSnapshot; controller: Pick<EditController, 'setDraft'> | null | undefined;
    titleRef: React.RefObject<HTMLInputElement | null>; hint: string | null;
  },
) {
  return FIELD_DEFS.map(({ key, label, handle }) => ({
    fieldId: key, label, ...(key === 'title' ? { ref: titleRef } : {}), type: key === 'width' || key === 'height' ? 'number' as const : 'text' as const,
    ...(key === 'width' || key === 'height' ? { placeholder: 'native' } : {}),
    value: String(snapshot?.draft[key as keyof MediaMetadataPatch] ?? ''),
    attrs: { 'data-jini-part': `media.editor.${key}`, 'data-agent-element': `media-edit-${handle}`,
      ...(key === 'title' ? { 'data-jini-autofocus': true } : {}),
      ...(key === 'htmlAttributes' ? { 'aria-invalid': !!hint } : {}) },
    onValueChange: ({ value }: { value: string }, _optional: Record<string, never> = {}) => {
      controller?.setDraft({ patch: { [key]: draftFieldValue(key, value) } });
    },
  }));
}
function useAutofocus({ ready, startAtReplace }: { ready: boolean; startAtReplace: boolean }) {
  const titleRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The controller attaches after the first render. Title is initially disabled;
    // focus it once the draft is ready, rather than letting a later copy button win.
    if (!ready) return;
    // Not preventScroll: the replace control sits last, so focusing it must scroll to it.
    const replaceButton = startAtReplace ? replaceRef.current?.querySelector('button') : null;
    if (replaceButton) { replaceButton.focus(); return; }
    titleRef.current?.focus({ preventScroll: true });
    const dialog = titleRef.current?.closest('dialog');
    if (dialog) dialog.scrollTop = 0;
  }, [ready]);
  return { titleRef, replaceRef };
}
function useCopyRows({ item }: { item: MediaAsset }) {
  const [copied, setCopied] = useState<Record<string, boolean>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear(); };
  }, []);
  // Server-computed public URL, never the authenticated original route. Trashed assets
  // and hosts without a public transform expose no link or copy action at all.
  const publicUrl = item.status === 'active' && item.publicUrl
    ? safeMediaUrl({ url: item.publicUrl }) : undefined;
  const embed = mediaEmbedSnippet({ slug: item.slug });
  // Visible text is the legacy "Copy"/"Copied" on every row; the accessible name keeps
  // the value's noun so three identical buttons stay distinguishable, even mid-feedback.
  const markCopied = (id: string, value: boolean) => setCopied(current => ({ ...current, [id]: value }));
  return [
    { id: 'url', label: 'File URL', value: publicUrl, noun: 'URL' },
    { id: 'embed', label: 'Embed code', value: embed, noun: 'embed code' },
    { id: 'hash', label: 'sha256', value: item.sha256, noun: 'hash' },
  ].filter((row): row is { id: string; label: string; value: string; noun: string } => !!row.value)
    .map(row => ({ ...row, isLink: row.id === 'url', buttonLabel: copied[row.id] ? 'Copied' : 'Copy',
      attrs: { 'data-agent-element': `media-edit-copy-${row.id}`,
        'aria-label': `${copied[row.id] ? 'Copied' : 'Copy'} ${row.noun}` },
      async copy() {
        try {
          await navigator.clipboard.writeText(row.value);
          if (!mounted.current) return;
          markCopied(row.id, true);
          clearTimeout(timers.current.get(row.id));
          timers.current.set(row.id, setTimeout(() => {
            timers.current.delete(row.id);
            markCopied(row.id, false);
          }, 1500));
        } catch {
          // Clipboard may be denied/insecure. The full value stays selectable for manual copy.
        }
      },
    }));
}
export function useEditMediaPanel(props: EditMediaPanelProps, { usePorts = useMediaPorts }: { usePorts?: typeof useMediaPorts } = {}) {
  const { embedPolicy } = usePorts();
  const t = (useOptionalAdminKit()?.hooks.useT ?? (() => (key: string) => key))();
  const cached = useMediaLibraryQuery({ api: props.api }, { enabled: false });
  const { controller, snapshot } = useMediaController({
    create: () => createEditMediaController({ api: cached.api, item: props.item }),
    dependencies: [cached.api, props.item.id],
  });
  const copies = useCopyRows({ item: props.item });
  const saving = !snapshot || snapshot.saving;
  const { titleRef, replaceRef } = useAutofocus({ ready: !!snapshot, startAtReplace: props.startAtReplace === true });
  // Live hint ONLY: invalid attributes must never gate saving unrelated dirty metadata.
  // The server revalidates atomically and reports errors through the usual save banner.
  const parsed = parseMediaHtmlAttributes({ text: snapshot?.draft.htmlAttributes ?? '', policy: embedPolicy });
  const hint = parsed.error ? describeMediaHtmlAttributeError({ error: parsed.error }) : null;
  const fields = buildEditFields({ snapshot, controller, titleRef, hint });
  const fieldRows = [[0, 1], [2], [3, 4], [5, 6], [7], [8]].map((indexes, index) => ({ id: index, className: indexes.length > 1 ? 'jini-field-row' : 'jini-field-group-row', fields: indexes.map(i => fields[i]!) }));
  const view = snapshot?.error === VERSION_CONFLICT_MESSAGE ? { ...snapshot, error: t(VERSION_CONFLICT_MESSAGE) } : snapshot;
  return { ...props, replaceRef, snapshot: view, fields, fieldRows, copies, hint, saving, title: `Editing "${props.item.title}"`,
    canReplace: canReplaceMedia({ api: props.api }),
    async onSave() { if (await controller?.save()) await props.onSaved(); },
    async replace({ input }: { input: UploadInput }, _optional: Record<string, never> = {}) {
      const result = (await controller?.replace({ upload: input })) ?? false;
      if (result) await props.onSaved({ message: `Replaced ${props.item.title}` });
      return result;
    },
    close() { if (!saving) props.onClose(); },
  };
}
