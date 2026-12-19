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
    title: "Save a private document",
    search: {
      keywords: "library document save attachment generated text markdown notes private PDF keep file",
      queries: [
        "Save this generated Markdown document to the private Library.",
        "Save the BRAND.md text you wrote to the Library.",
        "Keep the PDF I just attached as a private Library document.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "chat_list_pending_attachments": {
    title: "List current chat attachments",
    search: {
      keywords: "chat conversation message list attached attachments uploads current file names ids references",
      queries: [
        "Which files did I attach to this message?",
        "Get the reference for the photo I just uploaded in chat.",
        "List the attachments on my current message.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "media_promote_chat_attachment": {
    title: "Save attached media to library",
    search: {
      keywords: "image video photo attachment attached uploaded chat file save permanent media library",
      queries: [
        "Save the photo I attached in this chat to my media library.",
        "Keep my attached video in the media library so we can embed it later.",
        "Add the picture I just sent to the site’s media assets.",
      ],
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
    title: "Look at a saved image",
    search: {
      keywords: "look see view open inspect describe still image picture photo media alt text caption visual",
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
    title: "Inspect sampled video frames",
    search: {
      keywords: "video clip movie watch see view inspect frames stills timestamps contact sheet duration motion interval samples",
      queries: [
        "Look at the video I attached and tell me what happens in it.",
        "Show sampled frames from this clip every half second.",
        "Make a contact sheet so I can skim this long video.",
        "Inspect this video at 12 and 24 seconds.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
