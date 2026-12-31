
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "अभी कोई वर्गीकरण नहीं है",
    "Copy HTML embed": "HTML एम्बेड कॉपी करें",
    "Copied!": "कॉपी किया गया!",
    "Could not copy embed": "एम्बेड कॉपी नहीं हो सका",
    Content: "कंटेंट",
    "Categories & Tags": "श्रेणियां और टैग",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "टैक्सोनॉमी और टर्म के साथ कंटेंट व्यवस्थित करें — श्रेणियां, टैग, और आपके द्वारा परिभाषित कोई भी कस्टम पदानुक्रम।",
    "New taxonomy": "नई टैक्सोनॉमी",
    "+ Add term": "+ टर्म जोड़ें",
    "New term in {name}": "{name} में नया टर्म",
    "Term name": "टर्म का नाम",
    "(top level)": "(शीर्ष स्तर)",
    "Add term": "टर्म जोड़ें",
    Hierarchical: "पदानुक्रमित",
    "Create taxonomy": "टैक्सोनॉमी बनाएं",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "किसी अन्य टर्म में मर्ज करें",
    "Choose a term…": "एक टर्म चुनें…",
    "Planning…": "योजना बनाई जा रही है…",
    "Plan merge": "मर्ज की योजना बनाएं",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "इससे {count} अतिव्यापी कंटेंट असाइनमेंट लक्ष्य टर्म पर ले जाए जाएंगे और",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "के साथ मर्ज कर दिए जाएंगे। पुष्टि करने पर एक बार इस्तेमाल होने वाला एक्ज़ीक्यूशन टोकन जारी होता है — अभी तक कुछ भी मर्ज नहीं हुआ है।",
    "Confirming…": "पुष्टि की जा रही है…",
    "Confirm merge": "मर्ज की पुष्टि करें",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "पुष्टि हो गई। एक्ज़ीक्यूट करने पर टर्म अभी मर्ज हो जाएंगे — इसे पूर्ववत नहीं किया जा सकता।",
    "Merging…": "मर्ज हो रहा है…",
    "Execute merge": "मर्ज एक्ज़ीक्यूट करें",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "पैरेंट",
    Version: "संस्करण",
    Rename: "नाम बदलें",
    "Delete term": "टर्म हटाएं",
    "Delete taxonomy": "टैक्सोनॉमी हटाएं",
    "Move to trash?": "ट्रैश में भेजें?",
    "Move to trash": "ट्रैश में भेजें",
    'Move "{name}" to trash?': "\"{name}\" को ट्रैश में भेजें?",
    'Move "{name}" and its terms to trash?': "\"{name}\" और उसके टर्म को ट्रैश में भेजें?",
    "No terms yet.": "अभी तक कोई टर्म नहीं है।",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "नाम आवश्यक है।",
    "Failed to create taxonomy": "टैक्सोनॉमी नहीं बन सकी",
    "Failed to create term": "टर्म नहीं बन सका",
    "Renamed.": "नाम बदल दिया गया।",
    "Failed to rename term": "टर्म का नाम नहीं बदला जा सका",
    "failed to load taxonomies": "टैक्सोनॉमी लोड नहीं हो सकीं",
    "Failed to delete term": "टर्म हटाया नहीं जा सका",
    "Failed to delete taxonomy": "टैक्सोनॉमी हटाई नहीं जा सकी",
    "Failed to plan the merge": "मर्ज की योजना नहीं बन सकी",
    "Failed to confirm the merge": "मर्ज की पुष्टि नहीं हो सकी",
    "Failed to execute the merge": "मर्ज एक्ज़ीक्यूट नहीं हो सका",
    "Actions for taxonomy \"{name}\"": "टैक्सोनॉमी \"{name}\" के लिए कार्रवाइयां",
    "Actions for term \"{name}\"": "टर्म \"{name}\" के लिए कार्रवाइयां",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "और देखें", "Show less": "कम दिखाएँ", "Search terms": "टर्म खोजें" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "नाम लिखें, फिर Enter दबाएँ" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "लागू होने वाली श्रेणियाँ और टैग चुनें, फिर सहेजें।", "Save categories & tags": "श्रेणियाँ और टैग सहेजें", "Categories & tags saved.": "श्रेणियाँ और टैग सहेजे गए।", "Failed to save categories & tags": "श्रेणियाँ और टैग सहेजे नहीं जा सके", "Loading categories & tags…": "श्रेणियाँ और टैग लोड हो रहे हैं…", "Failed to load categories & tags": "श्रेणियाँ और टैग लोड नहीं हो सके" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
