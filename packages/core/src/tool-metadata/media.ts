import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "library_list": {
    title: "Find saved private documents",
    search: {
      keywords: "library documents files list find search saved private uploads earlier chat PDF Markdown document txt docx csv json",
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
      keywords: "library document read open text markdown txt csv JSON saved file PDF extract next page source",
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
      keywords: "library document save attachment generated text markdown notes private PDF keep file attached persist permanent docx content write brand",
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
      keywords: "image video photo attachment attached uploaded chat file save permanent media library images attachments files add promote this the one I sent gallery",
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
      keywords: "image photo video picture media file uploaded library gallery browse search list slug images photos pictures files upload uploads attachment attachments slugs",
      queries: [
        "Show me all the images in our media library.",
        "I need the id of an image before I can edit its alt text.",
        "Can you list every uploaded file, including trashed ones?",
        "What media assets do we have and what are their checksums?",
        "Show me our full media library.",
        "How many images do I have in my media library?",
        "How many photos do I have uploaded?",
        "How many files do I have in the media library?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "media_trash_asset": {
    title: "Trash a media asset",
    summary: "This moves the selected media file to the Trash, where it can be restored.",
    search: {
      keywords: "image media photo delete remove trash file picture clip library restore recover images attachment photos pictures get rid",
      queries: [
        "Can you delete this image from the media library?",
        "How do I remove a file I no longer need?",
        "Move this old photo to the Trash so it can be recovered later.",
        "I want to soft-delete this photo.",
        "What happens if I try to trash an image that's already trashed?",
        "Is there a way to permanently purge a media asset, or just trash it?",
      ],
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "media_update_metadata": {
    title: "Edit media details and display",
    search: {
      keywords: "media image alt text caption description credit rename metadata video autoplay muted CSS HTML attributes slug file photo videos loop playsinline poster controls attribute class classes lazy loading slugs",
      queries: [
        "Can you change the alt text on this image?",
        "How do I update the caption for a media file?",
        "Can I edit the credit line on this photo?",
        "Can you make this video autoplay everywhere it's used?",
        "How do I add a CSS class to an image?",
        "I want to change the title of an uploaded image — can I replace the actual file this way?",
        "How do I fix the metadata on an existing media asset?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "media_upload_asset": {
    title: "Upload media from file data",
    search: {
      keywords: "image photo upload add file picture logo media library base64 bytes SVG images uploads uploading attach files uplaod",
      queries: [
        "Can you upload this image to the media library?",
        "Save these base64 image bytes as a new library asset.",
        "Can I upload an SVG file? What about a file that's too big?",
        "How do I add a new image from a base64 file?",
        "If I upload the same picture twice, does it create two entries?",
        "How do I add a new photo to our site's media?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "media_view_image": {
    title: "Look at a saved image",
    search: {
      keywords: "look see view open inspect describe still image picture photo media alt text caption visual at show display images pictures photos alt-text what does it contain vision",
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
      keywords: "video clip movie watch see view inspect frames stills timestamps contact sheet duration motion interval samples videos clips movies look describe cat content screenshot audio attachment attached media library movement sequence intervals spacing gap gaps every seconds start count sampling sheets grid tiles skim overview zoom",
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
