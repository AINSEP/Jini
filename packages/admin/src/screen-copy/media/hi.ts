
export const MEDIA_ADDONS_I18N = {
    Close: "बंद करें", "Previous asset": "पिछली संपत्ति", "Next asset": "अगली संपत्ति", Media: "मीडिया", "Loading media…": "मीडिया लोड हो रहा है…", "Remote image URL": "दूरस्थ चित्र का URL", "Import from URL": "URL से आयात करें", "Importing…": "आयात हो रहा है…", "Imported image alt text (optional)": "आयातित चित्र का वैकल्पिक टेक्स्ट (वैकल्पिक)", "Could not import media.": "मीडिया आयात नहीं हो सका।",
    "Created by": "निर्माता", Unknown: "अज्ञात", Provider: "प्रदाता", Model: "मॉडल", "Upload image": "छवि अपलोड करें", Import: "आयात करें", "Enter an https:// image URL.": "https:// वाला चित्र URL दर्ज करें।",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "अब ट्रैश में भेजे गए आइटम {days} दिनों के बाद स्थायी रूप से हटा दिए जाते हैं। पहले भेजे गए आइटम की पंक्ति में दिखाई गई तारीख बनी रहती है।", "Kept until deleted": "हटाए जाने तक रखा जाएगा", "{days} days left": "{days} दिन बाकी", "Trash is empty.": "ट्रैश खाली है।", "Media you trash appears here.": "जिस मीडिया को आप ट्रैश में डालते हैं, वह यहाँ दिखता है।", Restore: "पुनर्स्थापित करें", "failed to restore": "पुनर्स्थापित नहीं हो सका", "Long image": "लंबी छवि",
    "That media item wasn't found.": "वह मीडिया आइटम नहीं मिला।", "Extra large": "बहुत बड़ा", "Size": "आकार", "Small": "छोटा", "Medium": "मध्यम", "Large": "बड़ा", "Upload video": "वीडियो अपलोड करें", "Upload image or video": "छवि या वीडियो अपलोड करें",
    "Video captions": "वीडियो कैप्शन", "WebVTT file": "WebVTT फ़ाइल", "No captions": "कोई कैप्शन नहीं", "Could not load caption files.": "कैप्शन फ़ाइलें लोड नहीं हो सकीं।", "Caption language": "कैप्शन की भाषा", "Caption label": "कैप्शन लेबल", "This file is too large to upload here. The limit is {limit} MiB.": "यह फ़ाइल यहाँ अपलोड करने के लिए बहुत बड़ी है। सीमा {limit} MiB है।", "more media could not be loaded": "और मीडिया लोड नहीं हो सका",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "स्थायी रूप से हटाएं?",
    "Delete permanently": "स्थायी रूप से हटाएं",
    "Permanently delete": "स्थायी रूप से हटाएं",
    "This cannot be undone.": "इसे पूर्ववत नहीं किया जा सकता।",
    "Close editing": "संपादन बंद करें",
    "Edit metadata": "मेटाडेटा संपादित करें",
    Trash: "ट्रैश",
    Edit: "संपादित करें",
    Replace: "बदलें",
    Remove: "हटाएँ",
    "Media unavailable": "मीडिया उपलब्ध नहीं है",
    "Broken media reference": "टूटा हुआ मीडिया संदर्भ",
    "Edit this instance": "इस इंस्टेंस को संपादित करें",
    "Actions for \"{title}\"": "\"{title}\" के लिए कार्रवाइयां",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "संपादन",
    Title: "शीर्षक",
    Alt: "ऑल्ट",
    Slug: "स्लग",
    Caption: "कैप्शन",
    Credit: "श्रेय",
    "Width (px)": "चौड़ाई (px)",
    "Height (px)": "ऊंचाई (px)",
    "CSS class (optional)": "CSS क्लास (वैकल्पिक)",
    "File URL": "फ़ाइल URL",
    "Embed code": "एम्बेड कोड",
    sha256: "sha256",
    Copied: "कॉपी हो गया",
    Copy: "कॉपी करें",
    "Saving…": "सहेजा जा रहा है…",
    Save: "सहेजें",
    Cancel: "रद्द करें",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "{title} चुनें",
    "{count} selected": "{count} चुने गए",
    "Move to Trash": "ट्रैश में भेजें",
    "failed to load media": "मीडिया लोड करना विफल रहा",
    "upload failed": "अपलोड विफल रहा",
    "delete failed": "हटाना विफल रहा",
    "failed to save media metadata": "मीडिया मेटाडेटा सहेजना विफल रहा",
    "Drop the file to upload": "अपलोड करने के लिए फ़ाइल छोड़ें",
    "This file type can't be uploaded here.": "इस प्रकार की फ़ाइल यहाँ अपलोड नहीं की जा सकती।",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML विशेषताएँ (वैकल्पिक)",
    "Event handler attributes like '{attribute}' are not allowed.": "'{attribute}' जैसी इवेंट हैंडलर विशेषताओं की अनुमति नहीं है।",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' javascript: मान का उपयोग नहीं कर सकता।",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' असुरक्षित स्टाइल मान का उपयोग नहीं कर सकता।",
    "Could not parse HTML attributes near '{fragment}'.": "'{fragment}' के पास HTML विशेषताओं को पार्स नहीं किया जा सका।",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' एक अनुमत HTML विशेषता नहीं है।",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "सामग्री",
    "Upload and manage image and video assets used across the site.":
      "साइट भर में उपयोग की जाने वाली इमेज और वीडियो एसेट अपलोड और प्रबंधित करें।",
    All: "सभी",
    Images: "इमेज",
    Videos: "वीडियो",
    "External Providers": "बाहरी प्रदाता",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "अभी तक कोई इमेज नहीं है।",
    "No videos yet.": "अभी तक कोई वीडियो नहीं है।",
    "Uploaded images appear here once you add them.": "अपलोड की गई इमेज यहाँ दिखाई देंगी।",
    "Uploaded videos appear here once you add them.": "अपलोड किए गए वीडियो यहाँ दिखाई देंगे।",
    "Some items have no detected type and aren't shown in this tab.": "कुछ आइटम का प्रकार पता नहीं चल सका, इसलिए वे इस टैब में नहीं दिखाए गए हैं।",
    "You can find them on the All tab.": "आप उन्हें सभी टैब में पा सकते हैं।",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "इसके अनुसार क्रमबद्ध करें",
    "Created (newest first)": "बनाया गया (नवीनतम पहले)",
    "Alphabetical (A–Z)": "वर्णानुक्रम (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "“{title}” संपादित करें",
    "View \"{title}\" larger": "“{title}” बड़ा करके देखें",
    "native": "मूल आकार",
    "failed to read file": "फ़ाइल पढ़ी नहीं जा सकी",
    "File to upload": "अपलोड करने के लिए फ़ाइल",
    "Choose file": "फ़ाइल चुनें",
    "No file chosen": "कोई फ़ाइल नहीं चुनी गई",
    "Alt text (optional)": "ऑल्ट टेक्स्ट (वैकल्पिक)",
    "Uploading…": "अपलोड हो रहा है…",
    Upload: "अपलोड करें",
    "No media uploaded yet.": "अभी तक कोई मीडिया अपलोड नहीं हुआ है।",
    "Use Upload image above to add your first file.": "अपनी पहली फ़ाइल जोड़ने के लिए ऊपर छवि अपलोड करें का उपयोग करें।",
    "Preview not available": "पूर्वावलोकन उपलब्ध नहीं है",
    "Untitled asset": "शीर्षक रहित संपत्ति",
    "Download original": "मूल डाउनलोड करें",
  };

export const copy = {
  ...MEDIA_LIBRARY_I18N,
  ...MEDIA_TOOLBAR_BASE_I18N,
  ...MEDIA_EDIT_PANEL_I18N,
  ...MEDIA_HTML_ATTRIBUTES_I18N,
  ...MEDIA_DIALOGS_BASE_I18N,
  ...MEDIA_HOOKS_I18N,
  ...MEDIA_ADDONS_I18N,
};
