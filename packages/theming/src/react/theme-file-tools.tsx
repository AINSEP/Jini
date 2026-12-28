import { useState } from 'react';
import { createGlassBaseTheme } from '../glass-base.js';
import type { ThemeToken } from '../contract.js';
import type { ExportedTheme } from '../package.js';
import { templatePackage } from '../template.js';
import type { ResolvedAppearanceCopy } from './copy.js';
import { downloadTheme, downloadThemeFile } from '../files.js';
import type { AppearanceClient } from './index.js';

type Draft = { source: ExportedTheme; name: string; css: string };

function makeDraft(source: ExportedTheme, name: string): Draft {
  return { source, name, css: source.css };
}

function saveCopy(client: AppearanceClient, { source, name, css }: Draft): Promise<void> {
  const { preview, ...manifest } = source.manifest;
  // Edited tokens may change the palette. Let the theme derive its new preview from the CSS.
  const copy = css === source.css ? source.manifest : manifest;
  return client.importTheme({ package: { ...source, css, manifest: { ...copy, name: name.trim() } } });
}

function downloadTemplate(tokenContract: readonly ThemeToken[] | undefined): void {
  const { css, manifest } = createGlassBaseTheme();
  const name = 'Theme template';
  // A host with its own contract gets every one of its tokens explained.
  const template = tokenContract ? templatePackage([css], { name, tokenContract }) : { css, manifest: { ...manifest, name } };
  downloadTheme({ ...template, fonts: {} });
}

export function ThemeFileTools({ client, copy, busy, run, tokenContract }: {
  tokenContract: readonly ThemeToken[] | undefined;
  client: AppearanceClient; copy: ResolvedAppearanceCopy; busy: boolean;
  run: (work: () => Promise<void>, refusal: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>();
  const load = (source: ExportedTheme) => makeDraft(source, copy.copyOf(source.manifest.name));
  return <>
    <button type="button" disabled={busy} onClick={() => void run(async () => setDraft(load(await client.exportActive())), copy.notExported)}>{copy.editCss}</button>
    <button type="button" disabled={busy} onClick={() => void run(async () => saveCopy(client, load(await client.exportActive())), copy.notImported)}>{copy.duplicateTheme}</button>
    <button type="button" disabled={busy} onClick={() => void run(async () => {
      const { css } = await client.exportActive();
      downloadThemeFile(new Blob([css], { type: 'text/css' }), 'theme.css');
    }, copy.notExported)}>{copy.exportCss}</button>
    <button type="button" disabled={busy} onClick={() => void run(async () => downloadTemplate(tokenContract), copy.notExported)}>{copy.downloadTemplate}</button>
    {draft && <form onSubmit={event => {
      event.preventDefault();
      void run(async () => { await saveCopy(client, draft); setDraft(undefined); }, copy.notImported);
    }}>
      <label>{copy.copyName}<input required disabled={busy} value={draft.name} onChange={event => setDraft({ ...draft, name: event.currentTarget.value })} /></label>
      <label>{copy.cssLabel}<textarea required disabled={busy} value={draft.css} onChange={event => setDraft({ ...draft, css: event.currentTarget.value })} /></label>
      <button type="submit" disabled={busy || !draft.name.trim()}>{copy.saveCopy}</button>
      <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>{copy.close}</button>
    </form>}
  </>;
}
