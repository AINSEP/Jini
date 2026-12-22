import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  // Movers use order/position vocabulary only; edit verbs belong to section writers.
  "pages_move_region": {
    guidanceCapabilities: ["theme-authoring", "ui-design"],
    title: "Reorder existing page sections",
    search: {
      keywords: "move reorder rearrange reposition page blocks sections sequence swap before after above below moving reordering rearranging order ordering position places higher lower up down earlier later top bottom first last",
      queries: [
        "Swap the order of two sections on our landing page.",
        "Move the testimonials above the pricing on this page.",
        "Move the FAQ after the hero or before the footer.",
        "Rearrange the blocks on this page into a different order.",
        "Move the contact block up to first position.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Opposed whole/entire/rewrite vs one/section vocabulary distinguishes full-body writes
  // from section edits. Questions keep those contracts apart as well.
  "pages_read_html": {
    title: "Read a page’s HTML",
    search: {
      // Index the read result, not a later edit: prerequisite wording otherwise competes with writers.
      keywords: "page HTML source code view read existing current markup body editable sections version theme content regions region handles what is on the show",
      queries: [
        "What HTML is on this page right now?",
        "Show the current markup and body content for the page.",
        "List this page's editable regions.",
        "Read the section handles available in the page HTML.",
        "Return the current page version number.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "pages_write_html": {
    guidanceCapabilities: ["theme-authoring", "ui-design"],
    title: "Replace the entire page",
    search: {
      keywords: "custom page HTML build design landing entire whole body rewrite replace restructure add remove sections code write create new a full complete rewriting redo start over from scratch the section",
      queries: [
        "Build me a landing page for our new product.",
        "Replace this page's whole body with a completely new design.",
        "Start this page over from scratch — throw away what's there.",
        "I want to restructure the page and add two new sections.",
        "Create the full HTML for a bespoke page on our site.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "pages_write_region": {
    guidanceCapabilities: ["theme-authoring", "ui-design"],
    title: "Edit one page section",
    search: {
      keywords: "section region block hero headline banner call to action pricing footer copy edit update revise focused replace sections regions part parts piece chunk area one single just the only heading title cta faq testimonial text editing change changing updating tweak adjust reword swap fix amend without rewriting not whole page leave rest keep surgical targeted in place handle data-agent-element",
      queries: [
        "Just change the headline on our landing page, leave the rest alone.",
        "Update the pricing section of this page without touching anything else.",
        "Can you reword the call to action but keep the page as it is?",
        "Edit one section of a page without rewriting it.",
        "I want to edit just the hero copy on this page and nothing more.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
