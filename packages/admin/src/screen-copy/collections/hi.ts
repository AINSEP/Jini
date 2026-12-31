
export const COLLECTIONS_LIST_I18N = {
    // Collections.tsx — list
    Content: "सामग्री",
    Collections: "संग्रह",
    "Content types you define, each with its own set of entries.":
      "आपके द्वारा परिभाषित सामग्री प्रकार, प्रत्येक की अपनी प्रविष्टियों का सेट है।",
    "New content type": "नया सामग्री प्रकार",
    Label: "लेबल",
    Key: "कुंजी",
    Fields: "फ़ील्ड",
    "Queryable fields": "क्वेरी योग्य फ़ील्ड",
    Status: "स्थिति",
    Entries: "प्रविष्टियां",
    More: "अधिक",
    "Manage entries": "प्रविष्टियां प्रबंधित करें",
    "No Collections yet.": "अभी तक कोई संग्रह नहीं है।",
    "Create your first content type to start adding entries.":
      "प्रविष्टियां जोड़ना शुरू करने के लिए अपना पहला सामग्री प्रकार बनाएं।",
    // LifecycleConfirmDialog
    Deprecate: "अप्रचलित के रूप में चिह्नित करें",
    Delete: "स्थायी रूप से हटाएं",
    Reactivate: "पुनः सक्रिय करें",
    "Deprecate content type": "सामग्री प्रकार को अप्रचलित करें",
    "Delete content type": "सामग्री प्रकार को स्थायी रूप से हटाएं",
    "Actions for content type \"{label}\"": "सामग्री प्रकार \"{label}\" के लिए कार्रवाइयां",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    // NewContentTypeDialog / EditFieldsDialog (shared field-row copy)
    Field: "फ़ील्ड",
    Name: "नाम",
    Kind: "प्रकार",
    Required: "आवश्यक",
    "Use for filtering and sorting": "फ़िल्टर और क्रमबद्ध करने के लिए उपयोग करें",
    "Remove field": "फ़ील्ड हटाएं",
    "Add field": "फ़ील्ड जोड़ें",
    "Saving…": "सहेजा जा रहा है…",
    "Create content type": "सामग्री प्रकार बनाएं",
    Cancel: "रद्द करें",
    "Edit fields —": "फ़ील्ड संपादित करें —",
    "Save fields": "फ़ील्ड सहेजें",
    "Edit fields": "फ़ील्ड संपादित करें",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    // CollectionEntries.tsx
    "All \"{label}\" entries in this collection.": "इस संग्रह में सभी \"{label}\" प्रविष्टियां।",
    "New entry": "नई प्रविष्टि",
    "No entries yet in {label}.": "{label} में अभी तक कोई प्रविष्टि नहीं है।",
    Title: "शीर्षक",
    Updated: "अपडेट किया गया",
    // CollectionEntryEditor.tsx
    "Edit {label} entry": "{label} प्रविष्टि संपादित करें",
    "New {label} entry": "नई {label} प्रविष्टि",
    "Update this entry's title, fields, and body.": "इस प्रविष्टि का शीर्षक, फ़ील्ड और मुख्य भाग अपडेट करें।",
    "Entry title": "प्रविष्टि शीर्षक",
    Save: "सहेजें",
    Publish: "प्रकाशित करें",
    Unpublish: "प्रकाशन रद्द करें",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "प्रविष्टियां लोड करने में विफल",
    "failed to load content types": "सामग्री प्रकार लोड करने में विफल",
    "failed to load entry": "प्रविष्टि लोड करने में विफल",
    "save failed": "सहेजना विफल रहा",
    "Fix the invalid JSON before saving.": "सहेजने से पहले अमान्य JSON ठीक करें।",
    "Failed to create content type": "सामग्री प्रकार बनाने में विफल",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "कुंजी छोटे अक्षर से शुरू होनी चाहिए और उसमें केवल छोटे अक्षर, अंक और अंडरस्कोर होने चाहिए (अधिकतम 64 वर्ण)।",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "फ़ील्ड नाम छोटे अक्षर से शुरू होना चाहिए और उसमें केवल छोटे अक्षर, अंक और अंडरस्कोर होने चाहिए।",
    "Label is required.": "लेबल आवश्यक है।",
    "At least one field is required.": "कम से कम एक फ़ील्ड आवश्यक है।",
    "Failed to update fields": "फ़ील्ड अपडेट नहीं किए जा सके",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "एम्बेड", "Copy embed code": "एम्बेड कोड कॉपी करें", Copied: "कॉपी किया गया" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "प्रविष्टियाँ लोड हो रही हैं…", 'Unknown content type "{contentTypeKey}".': 'अज्ञात सामग्री प्रकार "{contentTypeKey}"।', "Entry slug": "प्रविष्टि स्लग", "Loading entry…": "प्रविष्टि लोड हो रही है…", "Entry not found.": "प्रविष्टि नहीं मिली।", Formatting: "स्वरूपण", "Choose only the fields you need to filter or sort by.": "केवल वे फ़ील्ड चुनें जिनसे फ़िल्टर या क्रमबद्ध करना ज़रूरी है।", "e.g. {example}": "जैसे: {example}", "e.g. Recipe": "जैसे, रेसिपी", "Remove this field from the new content type": "इस फ़ील्ड को नए सामग्री प्रकार से हटाएँ", "Remove this field from this content type": "इस फ़ील्ड को इस सामग्री प्रकार से हटाएँ", "Loading content types…": "सामग्री प्रकार लोड हो रहे हैं…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
