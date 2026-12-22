/** Host-DOM mounts have no iframe boundary. Admit only inert markup from an
 * active bundled verdict and serve executable assets from that same verdict. */
import { init, parse } from 'es-module-lexer';
import type { TrustedPluginPackage } from './lifecycle/trusted-plugin-files.js';
import { PLUGIN_UI_LOOK_ATTRIBUTE, PLUGIN_UI_ROOT_ATTRIBUTE, assertPluginUiId } from './core/plugin-ui/layers.js';
import { scopePluginCss } from './core/plugin-ui/scope-css.js';

const limit = 256 * 1024;
const encoder = new TextEncoder();
const headers = Object.freeze({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
type Entries = Map<string, ReadonlyMap<string, string>>;
const admitted = new WeakMap<TrustedPluginPackage, Entries>();

function admittedFile(entries: Entries | undefined, path: string) {
  if (!entries) return;
  for (const files of entries.values()) {
    const file = files.get(path);
    if (file) return file;
  }
}

function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw new Error('Plugin page refused');
}

async function read(plugin: TrustedPluginPackage, filename: string, maxBytes: number) {
  try {
    requireSafe(plugin.readPageText && maxBytes > 0 && Number.isInteger(maxBytes));
    const text = await plugin.readPageText({ filename });
    requireSafe(encoder.encode(text).length <= Math.min(limit, maxBytes));
    return text;
  } catch {
    throw new Error('Plugin page refused');
  }
}

// The loader owns the root and look attributes. A fragment that set them could claim another
// plugin's stylesheets for its own markup.
function requireUnreserved(name: string) {
  if (name !== PLUGIN_UI_ROOT_ATTRIBUTE && name !== PLUGIN_UI_LOOK_ATTRIBUTE) return;
  throw new Error(`Plugin page refused: ${name} is set by the plugin UI loader, not by the fragment`);
}

function safePath(path: string) {
  return path.split('/').every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part));
}

// This grammar is deliberately smaller than HTML. No URL attributes, raw text
// elements, foreign content, comments, unquoted values or parser recovery.
function attributes(source: string, files: Map<string, string>) {
  const names = new Set<string>();
  const attribute = /\s+(class|role|aria-[a-z-]+|data-[a-z-]+)="([^"<>&]*)"/y;
  while (attribute.lastIndex < source.length) {
    const match = attribute.exec(source);
    requireSafe(match && !names.has(match[1]!));
    requireUnreserved(match[1]!);
    names.add(match[1]!);
    if (match[1] !== 'data-assets') continue;
    for (const file of match[2]!.split(/\s+/)) {
      requireSafe(safePath(file) && /\.(m?js|css)$/.test(file));
      const url = file.replace(/\.mjs$/, '.js');
      requireSafe(!files.has(url));
      files.set(url, file);
    }
  }
}

function inspect(html: string) {
  requireSafe(!/javascript\s*:/i.test(html));
  const files = new Map<string, string>();
  const stack: string[] = [];
  const token = /([^<]+)|<(\/?)(section|div|span|h[1-6]|p|ul|li|main|header|footer)([^<>]*)>/y;
  while (token.lastIndex < html.length) {
    const match = token.exec(html);
    requireSafe(match);
    if (match[1]) continue;
    const name = match[3]!;
    if (match[2]) requireSafe(!match[4] && stack.pop() === name);
    else {
      attributes(match[4]!, files);
      stack.push(name);
    }
  }
  requireSafe(!stack.length);
  return files;
}

/** Pass the original trusted verdict from findTrustedPluginPackages with requireActive.
 * The returned html is wrapped in a `<div data-jini-plugin="<pluginId>">` mount root, which the
 * plugin's served stylesheets are scoped to.
 * @complexity O(n) in bounded fragment bytes. */
export async function readAgentPluginHtmlFragment(
  input: { plugin: TrustedPluginPackage; entryPath: string; maxBytes?: number },
  _optional: Record<string, never> = {}
) {
  const { plugin, entryPath, maxBytes = limit } = input;
  requireSafe(safePath(entryPath) && entryPath.endsWith('.html'));
  assertPluginUiId(plugin.pluginId);
  const entries = admitted.get(plugin) ?? new Map<string, ReadonlyMap<string, string>>();
  admitted.set(plugin, entries);
  // Revoke only this entry. A slower read cannot restore an admission after a newer refusal.
  const pending = new Map<string, string>();
  entries.set(entryPath, pending);
  try {
    const html = await read(plugin, entryPath, maxBytes);
    const files = inspect(html);
    requireSafe(entries.get(entryPath) === pending);
    for (const [url, path] of files) {
      const prior = admittedFile(entries, url);
      requireSafe(!prior || prior === path);
    }
    entries.set(entryPath, files);
    const root = `<div ${PLUGIN_UI_ROOT_ATTRIBUTE}="${plugin.pluginId}">${html}</div>`;
    return { html: root, assets: [...files.keys()] as readonly string[] };
  } finally {
    if (entries.get(entryPath) === pending) entries.delete(entryPath);
  }
}

// A lexer finds the specifiers: regex literals and nested template strings can hold quotes, which
// would hide a later import from a pattern match and leave the browser asking for a missing file.
async function rewriteModulePaths(text: string, filename: string) {
  await init;
  let imports: ReturnType<typeof parse>[0];
  try {
    [imports] = parse(text, filename);
  } catch (cause) {
    throw new Error(`Plugin page refused: cannot parse module ${filename}`, { cause });
  }
  let result = '';
  let copied = 0;
  // `n` is set for static imports, re-exports and dynamic imports of a string literal. A dynamic
  // import's range includes the quotes.
  for (const { n, s, e } of imports) {
    if (!n || !/^\.{1,2}\//.test(n)) continue;
    result += text.slice(copied, s) + text.slice(s, e).replace(/\.mjs(?=[?#'"]|$)/, '.js');
    copied = e;
  }
  return result + text.slice(copied);
}

/** Serve only URLs declared by the validated fragment. Shipped ESM uses .mjs
 * on disk and relative static imports, while the public route allows .js and .css.
 * Stylesheets are served wrapped in `@layer jini-plugin` and `@scope` to the plugin's mount roots.
 * @param optional.selectorPrefix Serve stylesheets with prefixed selectors instead of `@scope`,
 * for browsers without CSSScopeRule; a nested plugin mount then shares the outer styles.
 * @complexity O(n) in bounded asset bytes. */
export async function readAgentPluginAsset(
  input: { plugin: TrustedPluginPackage; assetPath: string },
  optional: { selectorPrefix?: boolean } = {}
) {
  const { plugin, assetPath } = input;
  const file = admittedFile(admitted.get(plugin), assetPath);
  requireSafe(file);
  const text = await read(plugin, file, limit);
  const css = file.endsWith('.css');
  const body = encoder.encode(css ? scopePluginCss({ css: text, pluginId: plugin.pluginId }, { source: file, selectorPrefix: optional.selectorPrefix === true }) : await rewriteModulePaths(text, file));
  const contentType = css
    ? ('text/css; charset=utf-8' as const)
    : ('text/javascript; charset=utf-8' as const);
  return { body, contentType, headers };
}
