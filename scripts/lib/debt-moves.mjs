/** Code that moved, unchanged, to a new name keeps the debt it had: at the trusted base, the old name
 * counts as the new one. Exact pairs only, never a pattern, so a higher value or a further entry still
 * fails. A pair can go once main holds the new entry.
 */
const OLD = 'packages/diagnostics/src';
const NEW = 'packages/observability/src';

/** Old file to new file, for the size ratchet. */
const SIZE_MOVES = new Map([
  // The approved Canvas extraction moves this exact hook and its file ceiling as a unit.
  ['packages/ui/src/renderers/annotation-canvas/react/hooks/useAnnotationCanvas.ts',
    'packages/canvas/src/annotation-canvas/react/hooks/useAnnotationCanvas.ts'],
  [`${OLD}/web-evidence/page-structure-script.ts`, `${NEW}/web-evidence/page-structure-script.ts`],
]);

/** Old file to new file, for the query-builder ratchet. */
const KYSELY_MOVES = new Map(['tool-audit/repo.rows.ts', 'tool-audit/repo.ts', 'tool-audit/tool-gaps.repo.ts']
  .map(file => [`${OLD}/${file}`, `${NEW}/${file}`]));

/** The imported name changed, the importing file did not: `[file, old specifier, new specifier]`. */
const INJECTION_MOVES = [
  ['packages/chat/package.json', '@jini-ai/diagnostics', '@jini-ai/observability'],
  ['packages/chat/src/core/user-text-redaction.ts',
    '@jini-ai/diagnostics/redaction/secrets-only', '@jini-ai/observability/redaction/secrets-only'],
];

export function moveSizeDebt(base) {
  return base.map(item => SIZE_MOVES.has(item.file) ? { ...item, file: SIZE_MOVES.get(item.file) } : item);
}

export function moveKyselyDebt(base) {
  return Object.fromEntries(Object.entries(base).map(([file, count]) => [KYSELY_MOVES.get(file) ?? file, count]));
}

export function moveInjectionDebt(base) {
  return base.map(entry => {
    // The same compatibility factory now loads its single kernel dependency on first use.
    if (entry.rule === 'L5-injected-edge' && entry.file === 'packages/chat/src/store/sqlite/index.ts'
      && entry.spec === '@jini-ai/db/kernel/sqlite' && entry.kind === 'import') {
      return { ...entry, kind: 'dynamic' };
    }
    const move = INJECTION_MOVES.find(([file, from]) => entry.file === file && entry.spec === from);
    return move ? { ...entry, spec: move[2] } : entry;
  });
}
