import { defineTool, type AgentToolDefinition } from "@jini-ai/core";

/**
 * @file The Pages domain's agent-tool catalog — how the assistant authors a bespoke HTML Page.
 *
 * **Why this is not part of the `post` domain's catalog.** `content_post_*` reads and writes
 * `bodyJson`, a Tiptap document. A Page's real content is `body_html`, which `content_post_update`
 * cannot write and now explicitly ignores. Handing the model one tool family whose behavior silently
 * changes depending on the row's format is exactly how it would spend turns writing Tiptap documents
 * into pages that discard them. Two content types, two tool families.
 *
 * `content_post_create` (kind: "page") is still how a Page is CREATED — that part is genuinely
 * shared, since a Page's title/slug/status are ordinary entry metadata. Everything about its body
 * lives here.
 */

const PAGE_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "The page's id, as returned by content_post_create (kind:'page') or the host's content read tool (kind:'page').",
} as const;

/**
 * The optimistic-concurrency basis, stated once for both writers.
 *
 * Deliberately the SAME vocabulary `content_post_update` already publishes (`VERSION_CONFLICT`,
 * "nothing is written", "re-read and reapply") rather than a second, page-flavored one. A model that
 * has learned what a version conflict means on one content tool must not have to learn it again on
 * the other; two spellings of one protocol is how one arm gets handled and its sibling does not.
 */
const EXPECTED_VERSION_SCHEMA = {
  type: "integer",
  minimum: 0,
  description:
    "Required optimistic-concurrency basis — the 'version' pages_read_html returned for this page. " +
    "Read the page first and send its version. The write is rejected with " +
    "VERSION_CONFLICT (nothing written) if anyone saved in the meantime.",
} as const;

export function createPagesAgentToolCatalog({ editHtmlPermission, authoringContract, editGuidance }: {
  editHtmlPermission: string; authoringContract: string; editGuidance: string;
}, _optional = {}): AgentToolDefinition[] {
  const writeCopy = { editHtmlPermission, authoringContract: authoringContract.replace(/\s+/g, " ").trim(), editGuidance: editGuidance.replace(/\s+/g, " ").trim() };
  return [
    readPageHtmlDefinition(),
    writePageHtmlDefinition(writeCopy),
    writePageRegionDefinition(writeCopy),
    movePageRegionDefinition(writeCopy),
  ];
}

type PageHtmlWriteCopy = { editHtmlPermission: string; authoringContract: string; editGuidance: string };

function readPageHtmlDefinition(): AgentToolDefinition {
  return defineTool({
    name: "pages_read_html",
    inputExample: { slug: "about" },
    purpose: "Read a page’s HTML, editable sections, and version.",
    description: `Read a page’s HTML, editable sections, and version.
Use when: You need to inspect the current source or get the page version, section handles, and theme settings before writing. Read before editing even an empty page.
Don't use when: You want the rich-text body of a post. Use the content read tool.
Arguments: Send the page id or slug. Use a section handle for just that element and its contents.
Returns: Read html, regions, version, and theme. The theme contains the styling values when available. An empty HTML result may mean this is a rich-text page. Check the page’s format before writing.
Side effects: Reads the page without changing it.
Fails when: The target cannot be found or the requested section is absent, duplicated, or unclosed.`,
    sideEffects: "none",
    authorization: { permission: "content.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      // The shared batch wrapper retains root oneOf constraints; enforce the alternative in the handler.
      properties: {
        id: PAGE_ID_SCHEMA,
        slug: { type: "string", minLength: 1, description: "The page's slug, including '/' for the home page. Send id OR slug, never both." },
        regionId: { type: "string", minLength: 1, description: "Optional data-agent-element handle. Returns this region's outer HTML; version, theme and regions still describe the page." },
      },
    },
  });
}

function writePageHtmlDefinition({ editHtmlPermission, authoringContract, editGuidance }: PageHtmlWriteCopy): AgentToolDefinition {
  return defineTool({
    name: "pages_write_html",
    inputExample: { id: "example-page", expectedVersion: 1, html: '<section data-agent-element="intro"><h1>About us</h1></section>' },
    purpose: "Replace a page’s entire HTML body.",
    description: `Replace a page’s entire HTML body.
Use when: You want to build a landing page from scratch, redesign the whole page, or add or remove sections.
Don't use when: Only one existing section needs new contents. Read it with pages_read_html, then use pages_write_region.
Arguments: Read the current version with pages_read_html. Give each top-level content element a unique data-agent-element handle. Style and other metadata elements can be untagged. ${authoringContract} ${editGuidance}
Returns: Read the new version and section list. A changeSetId can be undone with change_sets_revert.
Side effects: Replaces all existing body HTML and switches the page to HTML format when needed.
Fails when: Invalid markup, missing top-level handles, or insufficient permission prevent saving. On VERSION_CONFLICT, read again and retry only if the affected content is unchanged. If it changed, show the overlap and ask which edit to keep.`,
    sideEffects: "mutates-durable-state",
    // Declaration only — `buildDomainRegistrations` sets every registration's `policy.authorize` to a
    // pass-through so each permission is evaluated exactly once, by the handler's own
    // `requireToolPermission` call. Kept in lockstep with that call anyway: this is the entry an
    // audit of "what does this tool require" reads, and a stale value here would be a false answer.
    authorization: { permission: editHtmlPermission },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "html", "expectedVersion"],
      properties: {
        id: PAGE_ID_SCHEMA,
        html: {
          type: "string",
          description:
            "The complete inner HTML for this page, following the contract in this tool's description.",
        },
        expectedVersion: EXPECTED_VERSION_SCHEMA,
      },
    },
  });
}

function writePageRegionDefinition({ editHtmlPermission, authoringContract, editGuidance }: PageHtmlWriteCopy): AgentToolDefinition {
  return defineTool({
    name: "pages_write_region",
    inputExample: { id: "example-page", expectedVersion: 1, regionId: "intro", html: "<h1>Meet the team</h1>" },
    purpose: "Change the contents of one editable page section.",
    description: `Change the contents of one editable page section.
Use when: You want to revise a hero headline, pricing block, or other existing section while keeping the rest of the page.
Don't use when: You need to move a section or add a new one. Use pages_move_region or pages_write_html.
Arguments: Read the current version and the handle from pages_read_html. Send only the inside of the section, such as <h1>New headline</h1>. Do not send its outer element. ${authoringContract} ${editGuidance}
Returns: Read the new version and remaining section handles. A changeSetId can be undone with change_sets_revert.
Side effects: Keeps the section’s own tag and attributes. Replaces its contents, including any sections nested inside it.
Fails when: A missing, duplicate, or unclosed section is refused. On VERSION_CONFLICT, read again and retry only if the affected content is unchanged. If it changed, ask which edit to keep.`,
    sideEffects: "mutates-durable-state",
    // Same declaration-only note as `pages_write_html` above: writing part of a page stores exactly
    // the same unsanitized markup into exactly the same public surface as writing all of it, so it
    // is gated on the identical permission. A narrower gate here would be a gap, not a refinement.
    authorization: { permission: editHtmlPermission },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "regionId", "html", "expectedVersion"],
      properties: {
        id: PAGE_ID_SCHEMA,
        regionId: {
          type: "string",
          minLength: 1,
          description:
            "The region's data-agent-element handle, exactly as pages_read_html reported it in 'regions'. " +
            "Do not invent one — a handle you did not read back is an address that does not exist.",
        },
        html: {
          type: "string",
          description:
            "The new INNER content for that region — what goes between its open and close tags. Do not " +
            "include the region element itself. Follows the same contract as this tool's description.",
        },
        expectedVersion: EXPECTED_VERSION_SCHEMA,
      },
    },
  });
}

function movePageRegionDefinition({ editHtmlPermission, editGuidance }: Omit<PageHtmlWriteCopy, "authoringContract">): AgentToolDefinition {
  return defineTool({
    name: "pages_move_region",
    inputExample: { id: "example-page", expectedVersion: 1, regionId: "contact", after: "intro" },
    purpose: "Move an existing page section before or after another section.",
    description: `Move an existing page section before or after another section.
Use when: You want to rearrange the order of sections on a page.
Don't use when: You want to change what a section says. Use pages_write_region.
Arguments: Read the current version and both handles from pages_read_html. Give exactly one destination, before or after. ${editGuidance}
Returns: Read regions for the new order. A changeSetId can be undone with change_sets_revert.
Side effects: Moves the whole section, including its attributes and nested sections. Other page content stays as it was.
Fails when: An invalid section, invalid destination, or stale version prevents the move. For a version conflict, read again and ask which edit to keep if the affected section changed.`,
    sideEffects: "mutates-durable-state",
    // Same gate as the other two writers: it rewrites the same `body_html` of the same public page.
    authorization: { permission: editHtmlPermission },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "regionId", "expectedVersion"],
      properties: {
        id: PAGE_ID_SCHEMA,
        regionId: {
          type: "string",
          minLength: 1,
          description: "The handle of the section to move, exactly as pages_read_html reported it in 'regions'.",
        },
        before: {
          type: "string",
          minLength: 1,
          description: "Place the moved section immediately BEFORE the section with this handle. Send this or 'after', not both.",
        },
        after: {
          type: "string",
          minLength: 1,
          description: "Place the moved section immediately AFTER the section with this handle. Send this or 'before', not both.",
        },
        expectedVersion: EXPECTED_VERSION_SCHEMA,
      },
    },
  });
}

