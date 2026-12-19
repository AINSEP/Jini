import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_PANE_STYLES } from '../styles.js';

/**
 * Hermes's whole `--version` line sat in the runtime picker's status cell, which could not shrink,
 * so it ran over the agent name. The cell must stay one line, give way, and ellipsize.
 */
const reference = readFileSync(path.resolve(__dirname, '../../../styles/reference.css'), 'utf8');

/** Declarations of every rule whose selector list names `.jini-runtime-agent__status` on its own. */
function statusDeclarations({ css }: { css: string }): string {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...withoutComments.matchAll(/([^{}]*)\{([^}]*)\}/g)]
    .filter((match) => match[1]!.split(',').some((selector) => selector.trim() === '.jini-runtime-agent__status'))
    .map((match) => match[2])
    .join(';');
}

describe.each([
  ['CHAT_PANE_STYLES', CHAT_PANE_STYLES],
  ['reference.css', reference],
])('%s — the runtime agent status is one ellipsized line', (_name, css) => {
  it('lets the status shrink and cut off with an ellipsis instead of overlapping the name', () => {
    const declarations = statusDeclarations({ css });
    expect(declarations).toMatch(/min-width:\s*0/);
    expect(declarations).toMatch(/overflow:\s*hidden/);
    expect(declarations).toMatch(/text-overflow:\s*ellipsis/);
    expect(declarations).toMatch(/white-space:\s*nowrap/);
    expect(declarations).not.toMatch(/flex:\s*0 0 auto/);
  });
});
