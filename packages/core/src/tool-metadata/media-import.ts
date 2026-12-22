import type { ToolMetadataById } from '../tool-metadata-types.js';
import type { ToolApprovalPolicy } from '../contracts/site/tool-metadata-approval-policy.js';

export const toolMetadata = {
  "media_replace_file": {
    title: "Replace an existing media file",
    search: {
      keywords: "replace swap change existing media file image clip in place same id slug references URL local photo picture bytes version",
      queries: ["Replace this image in place.", "Change the file but keep the media id and references.", "Replace a media file from a local file or https URL."],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "media_import_from_url": {
    title: "Import media from a link",
    search: {
      keywords: "URL link HTTPS web remote CDN import download fetch save image photo video media library urls links address addresses href http internet online external elsewhere bucket imports importing downloads downloading fetching grab pull get saving store storing copy add attach images photos picture pictures file files asset assets gallery",
      queries: [
        "I have a URL for an image, put it in the media library.",
        "Can you save the image at this link into our media library?",
        "Download this image from the web and add it to our media files.",
        "Another tool gave me a link to an image it made. Can you import it?",
        "How do I add a photo that lives on someone else's site or CDN?",
        "Put the image from this URL in my media library, saving the remote image link.",
        "I have a URL for a picture — how do I get it into the CMS?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Include URL/link vocabulary, import/download/save verbs and remote-source names so an
  // operator can discover import-by-URL. FTS unicode61 does not stem; include singulars/plurals.
  "media_import_local_file": {
    title: "Import media from a folder",
    search: {
      keywords: "local file folder disk import upload image video photo computer site downloads desktop library add files folders videos images photos to media my mac hero mp4 logo theme",
      queries: [
        "Add the video in my Downloads folder to the media library.",
        "Upload this photo from my desktop to the site.",
        "Import the logo file from the theme folder into media.",
        "Put hero.mp4 from my computer on the site.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
