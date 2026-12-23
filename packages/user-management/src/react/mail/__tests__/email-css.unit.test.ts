import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const folder = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(resolve(folder, 'email.css'), 'utf8');

/** Its look is the shared `.segmented` control's; the class is only a hook for hosts. */
const UNSTYLED_HOOKS = ['email-template-as-sent'];

describe('react/mail/email.css', () => {
  it('has a rule for every email-* class the views render', () => {
    const rendered = readdirSync(folder)
      .filter((name) => name.endsWith('.tsx'))
      .flatMap((name) => readFileSync(resolve(folder, name), 'utf8').match(/className="[^"]*"/g) ?? [])
      .flatMap((attribute) => attribute.slice('className="'.length, -1).split(' '))
      .filter((token) => token.startsWith('email-') && !UNSTYLED_HOOKS.includes(token));
    const unstyled = [...new Set(rendered)].filter((token) => !new RegExp(`\\.${token}(?![a-z-])`).test(css));
    expect(rendered.length).toBeGreaterThan(0);
    expect(unstyled).toEqual([]);
  });
});
