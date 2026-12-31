
export const MENUS_LIST_I18N = {
    "Loading menus…": "मेनू लोड हो रहे हैं…",
    "Build navigation menus for your theme's header and footer.":
      "अपने थीम के हेडर और फ़ुटर के लिए नेविगेशन मेनू बनाएं।",
    Content: "सामग्री",
    Menus: "मेनू",
    "Add New": "नया जोड़ें",
    "No menus yet.": "अभी तक कोई मेनू नहीं है।",
    "Create your first menu to get started.": "शुरू करने के लिए अपना पहला मेनू बनाएं।",
    Title: "शीर्षक",
    Status: "स्थिति",
    Actions: "कार्रवाइयां",
    "Move to trash?": "ट्रैश में भेजें?",
    "Move to trash": "ट्रैश में भेजें",
    'Move "{title}" to trash?': "\"{title}\" को ट्रैश में भेजें?",
    "This item changed since you loaded it. Reload and try again.": "इस आइटम को लोड करने के बाद इसमें बदलाव हुआ है। रीफ़्रेश करें और फिर से प्रयास करें।",
    Trash: "ट्रैश",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "मेनू लोड हो रहा है…",
    "Menu slug": "मेनू स्लग",
    Back: "पीछे",
    "New menu": "नया मेनू",
    "Edit menu": "मेनू संपादित करें",
    "Build this menu's items and where each one links to.":
      "इस मेनू के आइटम बनाएं और तय करें कि हर एक कहां लिंक करता है।",
    Save: "सहेजें",
    "Menu title": "मेनू शीर्षक",
    Label: "लेबल",
    URL: "URL",
    Route: "रूट",
    Entry: "एंट्री",
    Term: "टर्म",
    "+ child": "+ चाइल्ड",
    "+ Add item": "+ आइटम जोड़ें",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "आपके संपादन के दौरान यह मेनू बदल गया। आपके संपादन अभी यहीं हैं। दोबारा लोड करने से पहले उन्हें कॉपी कर लें।",
    "This menu is no longer available. Copy your edits before leaving.": "यह मेनू अब उपलब्ध नहीं है। जाने से पहले अपने संपादन कॉपी कर लें।",
    "failed to load menu": "मेनू लोड नहीं हो सका",
    "Remove \"{label}\"? This will also remove {count} nested item.": "\"{label}\" हटाएँ? इससे {count} नेस्टेड आइटम भी हट जाएगा।",
    "Remove \"{label}\"? This will also remove {count} nested items.": "\"{label}\" हटाएँ? इससे {count} नेस्टेड आइटम भी हट जाएँगे।",
    "this item": "यह आइटम",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "रूट का नाम",
    "route name": "रूट का नाम",
    "Entry ID": "प्रविष्टि आईडी",
    "entry id": "प्रविष्टि आईडी",
    "Term ID": "शब्द आईडी",
    "term id": "शब्द आईडी",
    "Taxonomy": "वर्गीकरण",
    "taxonomy": "वर्गीकरण",
    "Item label": "आइटम लेबल",
    "Link type": "लिंक का प्रकार",
    "Move up": "ऊपर ले जाएँ",
    "Move item up": "आइटम ऊपर ले जाएँ",
    "Move down": "नीचे ले जाएँ",
    "Move item down": "आइटम नीचे ले जाएँ",
    "Add child item": "चाइल्ड आइटम जोड़ें",
    "Remove item": "आइटम हटाएँ",
    "Choose a parent": "पैरेंट आइटम चुनें",
    "Move to parent": "पैरेंट के नीचे ले जाएँ",
    "Move to top level": "शीर्ष स्तर पर ले जाएँ",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML एम्बेड कॉपी करें",
    Options: "विकल्प",
    HTML: "HTML",
    "Menu HTML": "मेनू HTML",
    "Menu editor mode": "मेनू संपादक मोड",
    "Copied!": "कॉपी किया गया!",
    "Could not copy embed": "एम्बेड कॉपी नहीं हो सका",
    Advanced: "उन्नत",
    "CSS class": "CSS क्लास",
    Icon: "आइकन",
    Description: "विवरण",
    "Link rel": "लिंक rel एट्रिब्यूट",
    "Open in new tab": "नए टैब में खोलें",
  };

export const PAGE_LINK_COPY = ["पृष्ठ","कोई पृष्ठ चुनें…","पृष्ठ प्रकाशित नहीं है"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
