import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const css = readFileSync(path.resolve(__dirname, '../../styles/variables.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
// This token stylesheet has flat rules; inspect each alias's own selector, not an ancestor.
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];

const chatAliases = (body: string) =>
  [...body.matchAll(/(--jini-chat-[\w-]+)\s*:/g)].map(([, token]) => token);
const scopes = (selector: string) => selector.split(',').map((scope) => scope.trim());
const aliasesAt = (scope: string) => new Set(rules
  .filter(([, selector = '']) => scopes(selector).includes(scope))
  .flatMap(([, , body = '']) => chatAliases(body)));

it('keeps chat aliases at root so nested scheme scopes inherit component-local tokens', () => {
  for (const [, selector = '', body = ''] of rules) {
    // Check every selector in a list because one unscoped selector would shadow nested chat defaults.
    if (chatAliases(body).length === 0) continue;
    for (const scope of scopes(selector)) {
      expect(scope).toMatch(/^(?::root|:where\(:root\)(?:\[data-(?:color-scheme|theme)="dark"\])?)$/);
    }
  }

  expect(aliasesAt(':root').size).toBeGreaterThanOrEqual(20);
});

it.each(['data-color-scheme', 'data-theme'])('defines every root chat alias for dark %s', (attribute) => {
  expect(aliasesAt(`:where(:root)[${attribute}="dark"]`)).toEqual(aliasesAt(':root'));
});

it('prefers inherited host material inputs over scoped admin defaults', () => {
  for (const role of [
    'app-bg',
    'panel-bg',
    'panel-border',
    'panel-shadow',
    'overlay-bg',
    'overlay-shadow',
    'control-bg',
    'control-border',
  ]) {
    const roleRules = rules.filter(([, , body = '']) => new RegExp(`--jini-${role}\\s*:`).test(body));
    expect(roleRules, role).toHaveLength(1);
    const [, selector = '', body = ''] = roleRules[0] ?? [];
    expect(body, role).toContain(`--jini-${role}: var(--jini-theme-${role}, var(--jini-default-${role}));`);
    expect(selector.split(',').map((scope) => scope.trim()), role).toEqual(
      expect.arrayContaining([':root', '[data-admin-theme]', '[data-color-scheme]']),
    );
  }
});
