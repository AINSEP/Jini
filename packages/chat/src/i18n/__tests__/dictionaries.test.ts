import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { CHAT_DICTIONARIES } from '../dictionaries/index.js';

const LOCALES = [
  'en', 'es', 'id', 'de', 'zh-CN', 'zh-TW', 'pt-BR', 'ru', 'fa', 'ar', 'ja', 'ko',
  'pl', 'hu', 'fr', 'uk', 'tr', 'th', 'it', 'hi', 'ur', 'bn',
] as const;

it('ships the UI locale roster', () => {
  expect(Object.keys(CHAT_DICTIONARIES)).toEqual(LOCALES);
});

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

it.each(LOCALES)('covers the chat-owned English catalog and preserves placeholders in %s', (locale) => {
  const dict = CHAT_DICTIONARIES[locale];
  expect(Object.keys(dict).sort()).toEqual(Object.keys(CHAT_DICTIONARIES.en).sort());
  for (const key of Object.keys(dict) as (keyof typeof dict)[]) {
    expect(dict[key].trim(), key).not.toBe('');
    expect(placeholders(dict[key]), key).toEqual(placeholders(CHAT_DICTIONARIES.en[key]));
  }
});

it('includes copy supplied through presentation rules and translated accessibility labels', () => {
  expect(CHAT_DICTIONARIES.en).toEqual(expect.objectContaining({
    'Reasoning': 'Reasoning',
    'Default': 'Default',
    'Choose a reasoning effort to send.': 'Choose a reasoning effort to send.',
    'Still checking the working directory.': 'Still checking the working directory.',
    'Waiting for your answer': 'Waiting for your answer',
    'This turn failed.': 'This turn failed.',
    'Waiting for the result or answer…': 'Waiting for the result or answer…',
    'chat.toolCard.copyDetails': 'Copy details',
    'Open in new tab': 'Open in new tab',
  }));
});

it('loads the public dictionary subpath from an isolated installation without React', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'jini-chat-dictionaries-'));
  const chat = join(fixture, 'node_modules/@jini-ai/chat');
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  try {
    mkdirSync(join(chat, 'dist/i18n'), { recursive: true });
    cpSync(join(root, 'package.json'), join(chat, 'package.json'));
    cpSync(join(root, 'dist/i18n/dictionaries'), join(chat, 'dist/i18n/dictionaries'), { recursive: true });
    const run = join(fixture, 'check.mjs');
    writeFileSync(run, `
      import assert from 'node:assert/strict';
      import { CHAT_DICTIONARIES } from '@jini-ai/chat/i18n/dictionaries';
      assert.throws(() => import.meta.resolve('react'), { code: 'ERR_MODULE_NOT_FOUND' });
      assert.equal(CHAT_DICTIONARIES.es.Reasoning, 'Razonamiento');
      assert.equal(Object.keys(CHAT_DICTIONARIES).length, 22);
    `);
    execFileSync(process.execPath, [run], { cwd: fixture });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
