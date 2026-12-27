/**
 * The user-visible screens and editors, each declared by a `screen.json` beside it. Screens ship from
 * the folders listed here; a new folder under a root must declare itself.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StaticReader } from './static-values.js';
import { UNKNOWN } from './static-values.js';
import type { Violation } from '../check-engine-boundaries.js';

export const DECLARATION = 'screen.json';

/** Every child folder of these is a screen. `*` stands for one folder name. */
export const SCREEN_ROOTS = ['packages/admin/src/screens', 'packages/agent-plugins/*/ui'] as const;

/** Single folders that are themselves a screen or editor surface. */
export const SCREEN_FOLDERS: readonly string[] = [
  ...['agent-plugins', 'pages', 'playground', 'posts', 'roles', 'security', 'source-control'].map(name => `packages/admin/src/${name}`),
  ...['annotation-canvas', 'board', 'document-editor', 'html-editor', 'prototype', 'settings-form', 'sketch-editor', 'views']
    .map(name => `packages/canvas/src/${name}`),
  ...['about', 'appearance', 'connectors', 'execution', 'external-mcp', 'instructions', 'integrations', 'language',
    'media-providers', 'memory', 'notifications', 'privacy', 'project-locations', 'settings', 'skills']
    .map(name => `packages/ui/src/features/${name}`),
  ...['chat-cleanup', 'features/chat-pane', 'features/conversation-chat-pane'].map(name => `packages/chat/src/react/${name}`),
  ...['collections', 'media', 'pages', 'posts', 'publish-content', 'widgets'].map(name => `packages/cms/src/react/${name}`),
  ...['admin-credentials', 'credentials', 'site-key', 'webhooks'].map(name => `packages/integrations/src/react/${name}`),
  ...['docs/editor', 'notes/react', 'slides/react', 'stickies/react'].map(name => `packages/office/src/${name}`),
  ...['react/auth', 'react/users', 'react/members', 'react/mail', 'admin/react'].map(name => `packages/user-management/src/${name}`),
  'packages/agent-plugins/agent-memory/src',
  'packages/agent-plugins/office/pdf/src/pdf',
  'packages/agent-plugins/office/pdf/src/pdfs',
  'packages/agent-plugins/src/react',
  'packages/commerce/src/react',
  'packages/connectors/src/react',
  'packages/cookie-consent/src/react',
  'packages/db/src/react/recovery',
  'packages/devops/src/deploy/react',
  'packages/devops/src/source-control/react',
  'packages/mcp/src/react/external-mcp',
  'packages/observability/src/react',
  'packages/plugins/src/react',
  'packages/theming/src/react',
  'packages/vibecoding/src/react',
];

const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
const childFolders = (path: string): string[] => !isFolder(path) ? [] : readdirSync(path, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && !entry.name.startsWith('__') && entry.name !== 'node_modules')
  .map(entry => entry.name).sort();

/** Repo-relative screen folders that exist, sorted. */
export function screenFolders(repoRoot: string): string[] {
  const rooted = SCREEN_ROOTS.flatMap(root => {
    const [before, after] = root.split('/*/');
    // A pattern names one folder per plugin; a plain root holds the screens as its children.
    return after === undefined
      ? childFolders(join(repoRoot, root)).map(name => `${root}/${name}`)
      : childFolders(join(repoRoot, before!)).map(name => `${before}/${name}/${after}`).filter(path => isFolder(join(repoRoot, path)));
  });
  return [...new Set([...rooted, ...SCREEN_FOLDERS.filter(path => isFolder(join(repoRoot, path)))])].sort();
}

export interface ScreenDeclaration {
  name: string;
  summary: string;
  /** An exported constant listing the screen's views, read from source so the list cannot drift. */
  viewsFrom?: { file: string; export: string };
}

function problem(repoRoot: string, folder: string): string | undefined {
  const path = join(repoRoot, folder, DECLARATION);
  if (!existsSync(path)) return `add ${DECLARATION} with a "name" and a one-sentence "summary"`;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<ScreenDeclaration>;
    return value.name?.trim() && value.summary?.trim() ? undefined : '"name" and "summary" must not be empty';
  } catch {
    return 'not valid JSON';
  }
}

/** Every screen folder without a usable declaration, all at once. */
export function checkScreenDeclarations(repoRoot: string): Violation[] {
  return screenFolders(repoRoot).flatMap(folder => {
    const reason = problem(repoRoot, folder);
    return reason ? [{ rule: 'screen-declaration', file: `${folder}/${DECLARATION}`, reason }] : [];
  });
}

export function screenDeclaration(repoRoot: string, folder: string): ScreenDeclaration {
  return JSON.parse(readFileSync(join(repoRoot, folder, DECLARATION), 'utf8')) as ScreenDeclaration;
}

/** The view ids or labels of `viewsFrom`. A constant that cannot be read is an error, never an empty list. */
export function screenViews(repoRoot: string, folder: string, declaration: ScreenDeclaration, reader: StaticReader): string[] {
  const source = declaration.viewsFrom;
  if (!source) return [];
  const specifier = `./${source.file}`.replace(/^\.\/\.\.\//, '../').replace(/\.tsx?$/, '.js');
  const value = reader.exported(resolve(repoRoot, folder, DECLARATION), specifier, source.export);
  const views = Array.isArray(value) ? value.flatMap(item => {
    if (typeof item === 'string') return [item];
    const { id, key, label } = (item === UNKNOWN || !item ? {} : item) as { id?: unknown; key?: unknown; label?: unknown };
    const name = typeof label === 'string' ? label : typeof id === 'string' ? id : key;
    return typeof name === 'string' ? [name] : [];
  }) : [];
  if (!views.length) throw new Error(`${folder}/${DECLARATION}: cannot read views from ${source.export} in ${source.file}`);
  return views;
}
