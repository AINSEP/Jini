import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "page.find_elements": {
    search: { keywords: "read this screen read admin UI page controls inspect current state show me discover buttons find elements open bring up go to navigate" },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "page.query": { approval: { class: 'read', confirmation: 'direct' } },
  "page.highlight": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  "page.scroll_to": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  // A click's effect is opaque. Reviewed ordinary install controls are direct; all other
    // clicks retain explicit consent, including every destructive final-dialog button.
  "page.click": {
    search: { keywords: "click activate open bring up show me inspect published handle admin UI" },
    title: 'Activate the selected control',
    summary: 'This activates the selected control in the admin interface and may make a permanent change.',
    // A click can do anything the control does, not only delete.
    approval: { class: 'delete', confirmation: 'policy', rule: 'page-control', asksAlways: true },
  },
  "page.fill": {
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "page.select_option": {
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "page.hover": { approval: { class: 'read', confirmation: 'direct' } },
  "page.drag": {
    title: 'Move the selected control',
    summary: 'This moves an item or reorders a list through the app’s controls.',
    approval: { class: 'edit', confirmation: 'policy', rule: 'page-control' },
  },
  "page.set_checked": { approval: { class: 'edit', confirmation: 'direct' } },
  "page.clear": { approval: { class: 'edit', confirmation: 'direct' } },
  "page.read_text": { approval: { class: 'read', confirmation: 'direct' } },
  "page.screenshot": { approval: { class: 'read', confirmation: 'direct' } },
  "page.navigate": {
    search: {
      keywords: "open page navigate to page by name go to screen bring up panel show me a page show editor take me to page plugin screen",
      queries: ["Open this page.", "Open a page by name.", "Open the settings page.", "Open the home page."],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "page.scroll": { approval: { class: 'read', confirmation: 'direct' } },
  "page.press_key": { approval: { class: 'edit', confirmation: 'direct' } },
  "page.go_back": { approval: { class: 'read', confirmation: 'direct' } },
  "page.wait_for": { approval: { class: 'read', confirmation: 'direct' } },
  "page.upload_file": { approval: { class: 'edit', confirmation: 'direct' } },
  "chat.send_message": {
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "chat.set_draft": {
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "chat.select_agent": {
    title: 'Change chat agent or model',
    actionVerb: 'Change selection',
    summary: 'The next message will use the requested chat selection.',
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "chat.cancel_run": {
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Local view reset keeps stored conversations/messages; it is not a delete.
  "chat.reset_conversation": {
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "chat.set_working_directory": {
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "chat.get_state": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  // Opens the Publish dialog; final submission remains a human control (plan §4 S3).
  "admin.publish_content": {
    search: {
      keywords: "publish publishing go live push to live deploy deployment content site update the live site overwrite " +
        "overwrite live replace what's on live make changes live send to production release ship pages posts " +
        "media menus redirects navigation " +
        // It is also the only way to see what is waiting to be published: it answers with the dialog's
        // plan and publishes nothing until the person confirms there.
        "pending unpublished changes changed not yet published what would be published preview " +
        "review before publishing without publishing dry run " +
        // Questions distinguish unpublished changes from previewing a draft.
        "hasn't haven't been published yet",
      queries: ["What changes are waiting to be published?", "Show the unpublished changes."],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "admin.capture_screenshot": {
    search: {
      keywords: "screenshot screenshots screen capture picture image photo see view look looks looking visual visually appearance " +
        "layout broken cramped misaligned overlapping clipped cut off ugly render rendering rendered how does this look " +
        "what does this look like show me the screen check the ui verify visually",
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
