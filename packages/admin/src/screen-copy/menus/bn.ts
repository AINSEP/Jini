
export const MENUS_LIST_I18N = {
    "Loading menus…": "মেনুগুলি লোড হচ্ছে…",
    "Build navigation menus for your theme's header and footer.":
      "আপনার থিমের হেডার ও ফুটারের জন্য নেভিগেশন মেনু তৈরি করুন।",
    Content: "কন্টেন্ট",
    Menus: "মেনু",
    "Add New": "নতুন যোগ করুন",
    "No menus yet.": "এখনও কোনো মেনু নেই।",
    "Create your first menu to get started.": "শুরু করতে আপনার প্রথম মেনু তৈরি করুন।",
    Title: "শিরোনাম",
    Status: "অবস্থা",
    Actions: "কার্যক্রম",
    "Move to trash?": "ট্র্যাশে সরাবেন?",
    "Move to trash": "ট্র্যাশে সরান",
    'Move "{title}" to trash?': "\"{title}\" কে ট্র্যাশে সরাবেন?",
    "This item changed since you loaded it. Reload and try again.": "এই আইটেমটি লোড করার পর পরিবর্তিত হয়েছে। রিফ্রেশ করে আবার চেষ্টা করুন।",
    Trash: "ট্র্যাশ",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "মেনু লোড হচ্ছে…",
    "Menu slug": "মেনুর স্লাগ",
    Back: "ফিরে যান",
    "New menu": "নতুন মেনু",
    "Edit menu": "মেনু সম্পাদনা করুন",
    "Build this menu's items and where each one links to.":
      "এই মেনুর আইটেম তৈরি করুন এবং প্রতিটি কোথায় লিঙ্ক করবে তা নির্ধারণ করুন।",
    Save: "সংরক্ষণ করুন",
    "Menu title": "মেনুর শিরোনাম",
    Label: "লেবেল",
    URL: "URL",
    Route: "রুট",
    Entry: "এন্ট্রি",
    Term: "টার্ম",
    "+ child": "+ চাইল্ড",
    "+ Add item": "+ আইটেম যোগ করুন",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "আপনি সম্পাদনা করার সময় এই মেনুটি বদলে গেছে। আপনার সম্পাদনাগুলো এখনও এখানে আছে। রিলোড করার আগে সেগুলো কপি করুন।",
    "This menu is no longer available. Copy your edits before leaving.": "এই মেনুটি আর উপলভ্য নেই। বেরিয়ে যাওয়ার আগে আপনার সম্পাদনাগুলো কপি করুন।",
    "failed to load menu": "মেনু লোড করা যায়নি",
    "Remove \"{label}\"? This will also remove {count} nested item.": "\"{label}\" সরাবেন? এতে {count}টি নেস্টেড আইটেমও সরে যাবে।",
    "Remove \"{label}\"? This will also remove {count} nested items.": "\"{label}\" সরাবেন? এতে {count}টি নেস্টেড আইটেমও সরে যাবে।",
    "this item": "এই আইটেমটি",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "রুটের নাম",
    "route name": "রুটের নাম",
    "Entry ID": "এন্ট্রি আইডি",
    "entry id": "এন্ট্রি আইডি",
    "Term ID": "শব্দের আইডি",
    "term id": "শব্দের আইডি",
    "Taxonomy": "শ্রেণিবিন্যাস",
    "taxonomy": "শ্রেণিবিন্যাস",
    "Item label": "আইটেমের লেবেল",
    "Link type": "লিংকের ধরন",
    "Move up": "উপরে সরান",
    "Move item up": "আইটেম উপরে সরান",
    "Move down": "নিচে সরান",
    "Move item down": "আইটেম নিচে সরান",
    "Add child item": "উপ-আইটেম যোগ করুন",
    "Remove item": "আইটেম সরান",
    "Choose a parent": "মূল আইটেম বেছে নিন",
    "Move to parent": "মূল আইটেমের নিচে সরান",
    "Move to top level": "শীর্ষ স্তরে সরান",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML এম্বেড কপি করুন",
    Options: "বিকল্প",
    HTML: "HTML",
    "Menu HTML": "মেনু HTML",
    "Menu editor mode": "মেনু এডিটর মোড",
    "Copied!": "কপি হয়েছে!",
    "Could not copy embed": "এম্বেড কপি করা যায়নি",
    Advanced: "উন্নত",
    "CSS class": "CSS ক্লাস",
    Icon: "আইকন",
    Description: "বিবরণ",
    "Link rel": "লিংক rel অ্যাট্রিবিউট",
    "Open in new tab": "নতুন ট্যাবে খুলুন",
  };

export const PAGE_LINK_COPY = ["পৃষ্ঠা","একটি পৃষ্ঠা বেছে নিন…","পৃষ্ঠা প্রকাশিত হয়নি"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
