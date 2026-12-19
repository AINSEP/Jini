import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "library_list": {
    title: "Find saved private documents",
    search: {
      keywords: "library documents files list find search saved private uploads earlier chat PDF Markdown",
      queries: [
        "Find the brand guidelines in the private Library.",
        "What private documents did we save from earlier conversations?",
        "List the PDFs in this site’s Library.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "library_read": {
    title: "Read a saved document",
    search: {
      keywords: "library document read open text markdown txt csv JSON saved file PDF extract next page",
      queries: [
        "Read the private brand guidelines we saved in the Library.",
        "What does the saved Library PDF say about approval?",
        "Read the next part of this saved Markdown document.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "library_save_attachment": {
    search: { keywords: "library document save attachment attached file persist keep permanent markdown pdf docx generated text content write brand notes private",
      queries: ["Save this generated Markdown document to the private Library.", "Save the BRAND.md text you wrote to the Library."] },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "chat_list_pending_attachments": {
    approval: { class: 'read', confirmation: 'direct' },
  },
  "media_promote_chat_attachment": {
    search: {
      keywords: "image images photo attachment attachments attached uploaded chat file files add save promote this the one I sent library gallery",
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // --- media -------------------------------------------------------------------------------
  "media_list_assets": {
    title: "Find media library assets",
    search: {
      keywords: "image photo video picture media file uploaded library gallery browse search list slug",
      queries: [
        "Show me all the images in our media library.",
        "I need the id of an image before I can edit its alt text.",
        "Can you list every uploaded file, including trashed ones?",
        "What media assets do we have and what are their checksums?",
        "Show me our full media library.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "media_trash_asset": {
    title: "Trash a media asset",
    search: {
      keywords: "image media photo delete remove trash file picture clip library restore recover",
      queries: [
        "Can you delete this image from the media library?",
        "How do I remove a file I no longer need?",
        "Move this old photo to the Trash so it can be recovered later.",
        "I want to soft-delete this photo.",
        "What happens if I try to trash an image that's already trashed?",
      ],
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "media_update_metadata": {
    title: "Edit media details and display",
    search: {
      keywords: "media image alt text caption description credit rename metadata video autoplay muted CSS HTML attributes slug",
      queries: [
        "Can you change the alt text on this image?",
        "How do I update the caption for a media file?",
        "Can I edit the credit line on this photo?",
        "Can you make this video autoplay everywhere it's used?",
        "How do I add a CSS class to an image?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "media_upload_asset": {
    title: "Upload media from file data",
    search: {
      keywords: "image photo upload add file picture logo media library base64 bytes SVG",
      queries: [
        "Can you upload this image to the media library?",
        "Save these base64 image bytes as a new library asset.",
        "Can I upload an SVG file? What about a file that's too big?",
        "How do I add a new image from a base64 file?",
        "If I upload the same picture twice, does it create two entries?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "media_view_image": {
    search: {
      keywords: "look at see view open show display inspect describe image images picture pictures photo photos media alt text alt-text caption what does it show contain vision visual",
      queries: [
        "Write alt text for this image.",
        "Can you look at this picture and tell me what it shows?",
        "Describe the photo in the media library.",
        "What is in this image? Suggest a caption.",
        "Open the image and check it before I use it.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "media_view_video": {
    search: {
      keywords: "video videos clip clips movie movies watch see view look describe cat content frames stills screenshot timestamps duration audio attachment attached media library motion movement sequence interval intervals spacing gap gaps every seconds start count sampling sheet sheets grid tiles contact skim overview zoom",
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
