import type { DeployFile } from "@jini-ai/devops/deploy";
import { downloadForms, type DownloadHtmlSourceEdits } from "../../../backup/site/static-download-html.js";
import type { StaticPublishFormsWarning } from "./types.js";

/**
 * @file Finds exported forms that will be dead on the published host. Read from the exported pages,
 * not the site's form list, so a host that wires no forms destination at all is warned too.
 */

// Root-relative only, with any base path in front: a form posting to another origin has its own receiver.
const HOST_FORM_ACTION = /action="\/(?!\/)(?:[^"]*\/)?forms\/([A-Za-z0-9_-]+)\/submit"/g;

/**
 * Call only when this publish carries no form receiver.
 * @returns The warning naming the affected pages and forms, or undefined when no exported page posts to the site.
 * @complexity O(total HTML bytes).
 */
export function findFormsWithoutReceiver({ files }: { files: readonly DeployFile[] }, _optional: Record<string, never> = {}): StaticPublishFormsWarning | undefined {
  const pages: string[] = [];
  const forms = new Set<string>();
  for (const file of files) {
    if (!file.file.toLowerCase().endsWith(".html")) continue;
    const text = typeof file.data === "string" ? file.data : new TextDecoder().decode(file.data);
    const slugs = [...text.matchAll(HOST_FORM_ACTION)].map((match) => match[1]!);
    if (slugs.length === 0) continue;
    pages.push(file.file);
    for (const slug of slugs) forms.add(slug);
  }
  if (pages.length === 0) return undefined;
  const names = [...forms].sort();
  return {
    code: "FORMS_WITHOUT_RECEIVER", pages: pages.sort(), forms: names,
    message: `Forms on the published site will not work because no form receiver is set up. Forms: ${names.join(", ")}. Pages: ${pages.join(", ")}.`,
  };
}

/**
 * Turns off forms that would post to a server the published host does not have. A form posting to
 * another origin, such as an external receiver, is left as it is.
 * @returns The same files, with only the changed HTML pages replaced.
 * @complexity O(total HTML bytes).
 */
export function disableFormsWithoutServer({ files, sourceEdits, basePath }: { files: DeployFile[]; sourceEdits: DownloadHtmlSourceEdits; basePath?: string | undefined }, _optional: Record<string, never> = {}): DeployFile[] {
  return files.map((file) => {
    if (!file.file.toLowerCase().endsWith(".html")) return file;
    const html = typeof file.data === "string" ? file.data : new TextDecoder().decode(file.data);
    const result = downloadForms({ html, page: `/${file.file}`, basePath, sourceEdits });
    return result.removed.length > 0 || result.serverLinks.length > 0 ? { ...file, data: result.html } : file;
  });
}
