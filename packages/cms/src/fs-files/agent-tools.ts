import { defineTool, type AgentToolDefinition } from "@jini-ai/core";

import { FS_FILES_CUSTOM_ROOT_MANAGE_PERMISSION } from "./custom-root-permission.js";

/**
 * @file The `fs-files` domain's agent-tool catalog: the read-only `fs_list_files` and `fs_read_file`,
 * plus the carded picked-folder batch write `fs_write_files`.
 *
 * Purpose:
 * Gives the assistant guarded filesystem reads (for example an installed plugin's bundled reference
 * templates, which no domain store exposes) and one write path into the owner-picked folder.
 *
 * Why the roots are arguments:
 * Which named roots exist (`site`, `custom`, a whole install tree, ...) and how each is described is
 * the host's layout decision, not the package's. The host passes its root IDs, their descriptions and
 * its read ceiling; the root-dependent schema is built per call, so two hosts never share a list.
 *
 * Why read-only except for one carded batch:
 * Nothing downstream re-validates a file written under an arbitrary root, so the only write is
 * `fs_write_files` into the picked folder, approved as one batch on one card that lists every file —
 * the human reviewing the exact bytes is the validator. `FS_WRITE_LIMITS` is the single bound both the
 * published schema and the writer in `write-files.ts` enforce, so they cannot drift.
 *
 * How it relates to the project:
 * A server-side tool filter consumes this catalog to decide which tool names a session may see;
 * `authorize()` enforces the permissions at call time. This module performs no I/O and no enforcement.
 */

/**
 * Reused, not invented: `content.read` already gates the other read-only, cross-domain tools with no
 * single owning resource. A principal who may read this workspace's content and configuration may
 * read the directories the host exposes here, for the same reason.
 */
export const FS_FILES_READ_PERMISSION = "content.read";

/** Bounds of one `fs_write_files` batch: the schema publishes them and the writer enforces them. */
export interface FsWriteLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
}

/** Unrestricted unless the host sets `writeLimits`; the approval card still covers every batch. */
export const FS_WRITE_LIMITS: FsWriteLimits = { maxFiles: Number.POSITIVE_INFINITY, maxFileBytes: Number.POSITIVE_INFINITY, maxTotalBytes: Number.POSITIVE_INFINITY };

export const FS_LIST_FILES_TOOL_ID = "fs_list_files";
export const FS_READ_FILE_TOOL_ID = "fs_read_file";
export const FS_WRITE_FILES_TOOL_ID = "fs_write_files";

/** One host root as the model sees it: the enum value and what lives there. */
export interface FsFilesRootDescriptor {
  readonly id: string;
  readonly description: string;
}

/** What a host supplies to build its catalog: its root IDs, their descriptions, and its read ceiling. */
export interface FsFilesAgentToolCatalogInput {
  readonly rootIds: readonly string[];
  readonly rootDescriptors: readonly FsFilesRootDescriptor[];
  readonly maxFileBytes: number;
  readonly writeLimits?: Partial<FsWriteLimits>;
}

const RELATIVE_PATH_PROPERTY = {
  type: "string",
  minLength: 1,
  description:
    "A path relative to the chosen root, e.g. 'site-compliance/references/checklist.md'. For custom, an absolute or ~/ path inside the picked folder is also accepted. Paths escaping the selected root, including through symbolic links, are refused.",
} as const;

const writeFilesSchema = ({ maxFiles }: Pick<FsWriteLimits, "maxFiles">, _optional = {}) => ({
  type: "object",
  additionalProperties: false,
  required: ["files"],
  properties: {
    files: {
      type: "array",
      minItems: 1,
      ...(Number.isFinite(maxFiles) ? { maxItems: maxFiles } : {}),
      description: "All files in the change to approve together.",
      items: {
        description: "One file to create or replace.",
        type: "object",
        additionalProperties: false,
        required: ["path", "content"],
        properties: {
          path: { type: "string", minLength: 1, description: "Path relative to the picked folder, '/'-separated, e.g. 'css/site.css'. No '..', no leading '/'." },
          content: { type: "string", description: "The whole file: text, or base64 when encoding is 'base64'." },
          encoding: { type: "string", enum: ["utf8", "base64"], description: "'utf8' (default) for text; 'base64' for binary files such as images." },
        },
      },
    },
  },
} as const);

const listPurpose = "List the files and folders inside an approved directory.";
const readPurpose = "Open one known text file in an approved directory and read its full contents.";
const writePurpose = "Create or replace files in the folder the user picked.";

const MIB = 1024 * 1024;

/** The sentence that publishes a host's write bounds; empty when the host sets none. */
function writeBounds({ maxFiles, maxFileBytes, maxTotalBytes }: FsWriteLimits, _optional = {}): string {
  const bounds = [
    ...(Number.isFinite(maxFiles) ? [`${maxFiles} files`] : []),
    ...(Number.isFinite(maxFileBytes) ? [`${maxFileBytes / MIB} MiB each`] : []),
    ...(Number.isFinite(maxTotalBytes) ? [`${maxTotalBytes / MIB} MiB per call`] : []),
  ];
  return bounds.length === 0 ? "" : ` At most ${bounds.join(", ")}.`;
}

/**
 * Builds the root-dependent list/read schemas from the host's roots.
 *
 * @complexity O(r) in the number of root descriptors.
 */
function rootSchemas({ rootIds, rootDescriptors }: Pick<FsFilesAgentToolCatalogInput, "rootIds" | "rootDescriptors">, _optional = {}) {
  const enumDescription = rootDescriptors.map(root => `'${root.id}': ${root.description}`).join(" | ");
  const root = { type: "string", enum: [...rootIds], description: `Which allowed root to look inside. One of: ${enumDescription}` };
  const list = {
    type: "object",
    additionalProperties: false,
    required: ["root"],
    properties: {
      root,
      path: { ...RELATIVE_PATH_PROPERTY, description: "Optional subdirectory within the root to list, e.g. 'site-compliance'. Omit to list from the root itself." },
      depth: { type: "integer", minimum: 1, maximum: 12, description: "Levels to list, default 1 (immediate files and directories). Overrides recursive. Directories at the depth boundary end in '/'." },
      recursive: { type: "boolean", description: "Explicit recursive listing, up to depth 12. Results are still paged; default false." },
      limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Maximum entries per page, default 100. The 8KB output budget may return fewer entries." },
      cursor: { type: "string", pattern: "^(0|[1-9][0-9]*)$", description: "Use the previous nextCursor with the same root/path/depth/recursive. Restart if the directory changes." },
    },
  };
  const read = { type: "object", additionalProperties: false, required: ["root", "path"], properties: { root, path: RELATIVE_PATH_PROPERTY } };
  return { list, read };
}

/**
 * The `fs-files` domain's agent-tool catalog for one host's roots and read ceiling.
 *
 * @complexity O(r) in the number of root descriptors.
 */
export function getFsFilesAgentToolCatalog({ rootIds, rootDescriptors, maxFileBytes, writeLimits }: FsFilesAgentToolCatalogInput, _optional = {}): AgentToolDefinition[] {
  const limits = { ...FS_WRITE_LIMITS, ...writeLimits };
  const schemas = rootSchemas({ rootIds, rootDescriptors });
  const [exampleRoot] = rootIds;
  return [
    defineTool({
      name: FS_LIST_FILES_TOOL_ID,
      ...(exampleRoot === undefined ? {} : { inputExample: { root: exampleRoot } }),
      purpose: listPurpose,
      description: [
        listPurpose,
        "Use when: You need to browse a folder or find a file path before opening it.",
        "Don't use when: You already know the path and need the text inside. Use fs_read_file.",
        "Arguments: Choose an allowed root and optionally a folder within it. The default depth is one level. Continue with nextCursor and the same root, path and depth settings.",
        "Returns: Relative paths, with '/' after folder names. Pages contain up to 100 entries within 8 KB. Partial results report truncation. If scanning stops early, narrow the path to inspect the rest. An empty complete result can also mean the folder does not exist.",
        "Side effects: Reads directory entries without changing files. It excludes protected filenames, secrets folders, symbolic links, node_modules, .git, and dist.",
        "Fails when: The path is outside the chosen folder, access is denied, or the folder cannot be read.",
      ].join("\n"),
      sideEffects: "none", authorization: { permission: FS_FILES_READ_PERMISSION }, inputSchema: schemas.list,
    }),
    defineTool({
      name: FS_READ_FILE_TOOL_ID,
      ...(exampleRoot === undefined ? {} : { inputExample: { root: exampleRoot, path: "README.md" } }),
      purpose: readPurpose,
      description: [
        readPurpose,
        "Use when: You have a path to a text, HTML, or source file and need its contents.",
        "Don't use when: You need to read an uploaded document or spreadsheet. Use read_file.",
        "Arguments: Choose an approved folder and give the file path. Use fs_list_files to find a path if needed.",
        "Returns: The root, relative path, raw text content, and byte count.",
        "Side effects: Reads the file without modifying it.",
        `Fails when: The path escapes the folder, passes through a secrets folder, names a database, .env file, private key or certificate, or points to a binary file or a file larger than ${maxFileBytes} bytes.`,
      ].join("\n"),
      sideEffects: "none",
      authorization: { permission: FS_FILES_READ_PERMISSION },
      inputSchema: schemas.read,
    }),
    defineTool({
      name: FS_WRITE_FILES_TOOL_ID,
      inputExample: { files: [{ path: "notes.md", content: "# Project notes\n" }] },
      purpose: writePurpose,
      description: [
        writePurpose,
        "Use when: You have complete file contents ready to save to the selected local folder.",
        "Don't use when: You only want to inspect a file. Use fs_read_file.",
        `Arguments: Include every file in the change in one call. Give a relative path and the entire new contents for each.${writeBounds(limits)}`,
        "Returns: Which files were written, which file failed, and which were left unwritten. A failure stops the batch and preserves files already written.",
        "Side effects: Creates or replaces files outside the site after the user approves the batch on one card.",
        "Fails when: Approval is declined, a path is protected or crosses a symbolic link, the size limits are exceeded, or a file cannot be written.",
      ].join("\n"),
      sideEffects: "mutates-durable-state",
      authorization: { permission: FS_FILES_CUSTOM_ROOT_MANAGE_PERMISSION },
      inputSchema: writeFilesSchema(limits),
    }),
  ];
}
