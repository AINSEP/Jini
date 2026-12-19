/** Pure path grouping, visible rows, keyboard decisions and icon families for a file explorer. */
export interface FileTreeFolder {
  readonly kind: "folder";
  readonly name: string;
  /** Relative folder path, no trailing slash (`docs/guide`). */
  readonly path: string;
  readonly children: readonly FileTreeNode[];
}

export interface FileTreeFile {
  readonly kind: "file";
  readonly name: string;
  /** The file's full path, as the listing gave it. */
  readonly path: string;
}

export type FileTreeNode = FileTreeFolder | FileTreeFile;

/** One rendered row of the tree: a node plus where it sits, for `aria-level`/`-setsize`/`-posinset`
 *  and the indentation guides. */
export interface FileTreeRow {
  /** Kind distinguishes a file from a same-named folder in a virtual listing. */
  readonly key: string;
  readonly node: FileTreeNode;
  /** 0 for the root's own entries. */
  readonly depth: number;
  /** The containing folder's path, `null` at the root. */
  readonly parentPath: string | null;
  readonly setSize: number;
  /** 1-based, as `aria-posinset` wants. */
  readonly posInSet: number;
}

interface MutableFolder {
  readonly folders: Map<string, MutableFolder>;
  /** Name plus the path exactly as listed. */
  readonly files: { readonly name: string; readonly path: string }[];
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Files first, then folders, with numeric sorting within each group. */
function freeze(folder: MutableFolder, prefix: string, sorter: Intl.Collator): FileTreeNode[] {
  // Two same-kind siblings never share a name (folders are keyed by name, files deduped by path),
  // so a collator tie only needs a code-unit tie-break, never an "equal" result.
  const byName = (a: { readonly name: string }, b: { readonly name: string }) => sorter.compare(a.name, b.name) || (a.name < b.name ? -1 : 1);
  const files: FileTreeNode[] = folder.files.map((file) => ({ kind: "file" as const, ...file })).sort(byName);
  const folders: FileTreeNode[] = [...folder.folders].map(([name, child]) => {
    const path = prefix ? `${prefix}/${name}` : name;
    return { kind: "folder" as const, name, path, children: freeze(child, path, sorter) };
  }).sort(byName);
  return [...files, ...folders];
}

/**
 * Groups flat slash-separated paths into a folder tree. Empty segments (a leading, trailing or
 * doubled `/`) are ignored for grouping, so a stray slash can never produce a nameless folder; the
 * file node still carries the path exactly as listed, since that is what selection is keyed by.
 *
 * @complexity O(n·d + n log n) for n paths of depth d.
 */
export function buildFileTree({ paths }: { paths: readonly string[] }, optional: { locale?: string | string[] } = {}): FileTreeNode[] {
  const root: MutableFolder = { folders: new Map(), files: [] };
  const seen = new Set<string>();
  for (const path of paths) {
    const segments = path.split("/").filter(Boolean);
    const fileName = segments.pop();
    // A repeat of an already-listed path (after normalization) adds nothing; its folder exists.
    const normalized = fileName ? [...segments, fileName].join("/") : null;
    if (!fileName || normalized === null || seen.has(normalized)) continue;
    seen.add(normalized);
    folderAt({ root, segments }).files.push({ name: fileName, path });
  }
  return freeze(root, "", optional.locale === undefined ? collator : new Intl.Collator(optional.locale, { numeric: true, sensitivity: "base" }));
}

/** Walks `segments` down from `root`, creating each missing folder on the way. */
function folderAt({ root, segments }: { root: MutableFolder; segments: readonly string[] }, _optional = {}): MutableFolder {
  let folder = root;
  for (const segment of segments) {
    let next = folder.folders.get(segment);
    if (!next) {
      next = { folders: new Map(), files: [] };
      folder.folders.set(segment, next);
    }
    folder = next;
  }
  return folder;
}

/**
 * Every folder path that contains `filePath` — the folders that start expanded so the selected
 * file is visible when the tree opens.
 * @example ancestorFolderPaths("docs/guide/intro.md") // ["docs", "docs/guide"]
 * @complexity O(d).
 */
export function ancestorFolderPaths({ filePath }: { filePath: string }, _optional = {}): string[] {
  const segments = filePath.split("/").filter(Boolean);
  segments.pop();
  return segments.map((_, i) => segments.slice(0, i + 1).join("/"));
}

/**
 * The rows on screen, top to bottom: a collapsed folder's descendants are left out.
 * @complexity O(visible rows).
 */
export function visibleFileRows(
  { nodes, isExpanded }: { nodes: readonly FileTreeNode[]; isExpanded: (required: { path: string }) => boolean },
  _optional = {},
): FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  const walk = (level: readonly FileTreeNode[], depth: number, parentPath: string | null) => {
    level.forEach((node, index) => {
      rows.push({ key: `${node.kind}:${node.path}`, node, depth, parentPath, setSize: level.length, posInSet: index + 1 });
      if (node.kind === "folder" && isExpanded({ path: node.path })) walk(node.children, depth + 1, node.path);
    });
  };
  walk(nodes, 0, null);
  return rows;
}

/** What one key press in the tree does. Every field is optional; an empty object means "not ours". */
export interface FileTreeKeyAction {
  /** Row key to move keyboard focus to. */
  readonly focus?: string;
  /** Folder to expand (`true`) or collapse (`false`). */
  readonly setExpanded?: { readonly path: string; readonly expanded: boolean };
  /** File to open in the content pane. */
  readonly open?: string;
}

/**
 * The WAI-ARIA tree keyboard pattern, as VS Code's explorer does it: Up/Down move, Home/End jump,
 * Right expands a closed folder or steps into an open one, Left collapses an open folder or steps
 * out to the parent, Enter/Space opens a file or toggles a folder.
 *
 * @param rows The visible rows, from {@link visibleFileRows}.
 * @param currentKey The focused row’s key.
 * @complexity O(rows).
 */
export function fileTreeKeyAction(
  { rows, currentKey, key, isExpanded }: { rows: readonly FileTreeRow[]; currentKey: string; key: string; isExpanded: (required: { path: string }) => boolean },
  _optional = {},
): FileTreeKeyAction {
  if (rows.length === 0) return {};
  const index = Math.max(
    0,
    rows.findIndex((row) => row.key === currentKey),
  );
  const row = rows[index]!;
  const open = row.node.kind === "folder" && isExpanded({ path: row.node.path });
  // A Map, not an object literal, so a key like "constructor" can never resolve to a prototype member.
  return KEY_HANDLERS.get(key)?.({ rows, index, row, open }) ?? {};
}

interface KeyContext {
  readonly rows: readonly FileTreeRow[];
  readonly index: number;
  readonly row: FileTreeRow;
  /** The focused row is a folder that is currently expanded. */
  readonly open: boolean;
}

const focusAt = (rows: readonly FileTreeRow[], index: number): FileTreeKeyAction => ({ focus: rows[index]!.key });

function arrowRight({ rows, index, row: { node, key }, open }: KeyContext, _optional = {}): FileTreeKeyAction {
  if (node.kind !== "folder") return { focus: key };
  if (!open) return { focus: key, setExpanded: { path: node.path, expanded: true } };
  return { focus: rows[index + 1]?.parentPath === node.path ? rows[index + 1]!.key : key };
}

function arrowLeft({ row, open }: KeyContext, _optional = {}): FileTreeKeyAction {
  if (open) return { focus: row.key, setExpanded: { path: row.node.path, expanded: false } };
  return { focus: row.parentPath === null ? row.key : `folder:${row.parentPath}` };
}

function activate({ row: { node, key }, open }: KeyContext, _optional = {}): FileTreeKeyAction {
  if (node.kind === "file") return { focus: key, open: node.path };
  return { focus: key, setExpanded: { path: node.path, expanded: !open } };
}

const KEY_HANDLERS: ReadonlyMap<string, (context: KeyContext) => FileTreeKeyAction> = new Map<string, (context: KeyContext) => FileTreeKeyAction>([
  ["ArrowDown", ({ rows, index }) => focusAt(rows, Math.min(index + 1, rows.length - 1))],
  ["ArrowUp", ({ rows, index }) => focusAt(rows, Math.max(index - 1, 0))],
  ["Home", ({ rows }) => focusAt(rows, 0)],
  ["End", ({ rows }) => focusAt(rows, rows.length - 1)],
  ["ArrowRight", arrowRight],
  ["ArrowLeft", arrowLeft],
  ["Enter", activate],
  [" ", activate],
]);

/** Icon family for a file row; the component maps it to a RemixIcon glyph and a tint. */
export type FileIconKind =
  | "json"
  | "markdown"
  | "javascript"
  | "typescript"
  | "config"
  | "html"
  | "css"
  | "image"
  | "shell"
  | "text"
  | "file";

const ICON_KIND_BY_EXTENSION: Readonly<Record<string, FileIconKind>> = {
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  yml: "config",
  yaml: "config",
  toml: "config",
  ini: "config",
  env: "config",
  html: "html",
  htm: "html",
  css: "css",
  scss: "css",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  svg: "image",
  webp: "image",
  ico: "image",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  txt: "text",
  log: "text",
};

/**
 * Picks a file's icon family from its extension (the text after the last `.`, case-insensitive).
 * A dotfile with no other dot (`.env`) counts its whole name as the extension.
 * @complexity O(name length).
 */
export function fileIconKind({ fileName }: { fileName: string }, _optional = {}): FileIconKind {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return "file";
  const extension = fileName.slice(dot + 1).toLowerCase();
  return Object.hasOwn(ICON_KIND_BY_EXTENSION, extension) ? ICON_KIND_BY_EXTENSION[extension]! : "file";
}
