import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "বৈশিষ্ট্য", "e.g. Enter your work email": "যেমন, আপনার কর্মস্থলের ইমেল লিখুন", "Existing fields cannot be removed once created": "তৈরি হওয়ার পর বিদ্যমান ফিল্ড সরানো যায় না", "Loading submission…": "জমা লোড হচ্ছে…", "Loading submissions…": "জমাগুলো লোড হচ্ছে…", "Form sections": "ফর্মের বিভাগ", "Loading form…": "ফর্ম লোড হচ্ছে…", "Loading forms…": "ফর্মগুলো লোড হচ্ছে…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "অজানা ফিল্ড",

    "Created / Updated": "তৈরি / হালনাগাদ",
    "Created {created} · Updated {updated}": "তৈরি {created} · হালনাগাদ {updated}",
    "Created {date}": "তৈরি {date}",
    "Updated {date}": "হালনাগাদ {date}",
    "Builder": "ফর্ম নির্মাতা",
    "HTML": "HTML",
    "Form authoring mode": "ফর্ম সম্পাদনার ধরন",
    "Form HTML": "ফর্ম HTML",
    "Copy HTML embed": "HTML এম্বেড কপি করুন",
    "Copied!": "কপি হয়েছে!",
    "Could not copy embed": "এম্বেড কপি করা যায়নি",
    "Send": "পাঠান",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "আপনি খোলার পর এই ফর্মটি পরিবর্তিত হয়েছে। সর্বশেষ সংস্করণ দেখতে এটি আবার লোড করুন।",
    "Reload form": "ফর্ম আবার লোড করুন",
    "Reloading discards your unsaved changes.": "আবার লোড করলে আপনার সংরক্ষণ না করা পরিবর্তন বাতিল হবে।",
    "Create form": "ফর্ম তৈরি করুন",
    Form: "ফর্ম",
    "Configure a new form's fields.": "নতুন ফর্মের ফিল্ড কনফিগার করুন।",
    "Configure this form's fields, or review its submissions.": "এই ফর্মের ফিল্ড কনফিগার করুন, অথবা এর জমাগুলো পর্যালোচনা করুন।",
    Submissions: "জমা",
    "Back to forms": "ফর্মে ফিরে যান",
    "Actions for form \"{name}\"": "ফর্ম \"{name}\" এর জন্য কার্যক্রম",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "ট্র্যাশে সরাবেন?",
    "Move to trash": "ট্র্যাশে সরান",
    Move: "আপনি কি",
    "to trash? It will disappear from the site and from this list.": "কে ট্র্যাশে সরাবেন? এটি সাইট এবং এই তালিকা থেকে অদৃশ্য হয়ে যাবে।",
    "Field attributes —": "ফিল্ড বৈশিষ্ট্য —",
    "CSS classes": "CSS ক্লাস",
    "HTML attributes": "HTML বৈশিষ্ট্য",
    Value: "মান",
    Remove: "সরান",
    "Add attribute": "বৈশিষ্ট্য যোগ করুন",
    ID: "আইডি",
    Type: "ধরন",
    Req: "আবশ্যক",
    "Max length": "সর্বোচ্চ দৈর্ঘ্য",
    "Add field": "ফিল্ড যোগ করুন",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "ছোট টেক্সট", "অনুচ্ছেদ", "ইমেল", "ফোন", "ওয়েবসাইটের ঠিকানা", "সংখ্যা", "স্লাইডার", "তারিখ", "সময়", "তারিখ ও সময়",
    "ড্রপডাউন", "একাধিক নির্বাচনের তালিকা", "রেডিও বোতাম", "চেকবক্স", "চেকবক্স গ্রুপ", "টগল সুইচ", "ফাইল আপলোড", "লুকানো মান",
    "টেক্সট", "পছন্দ", "সংখ্যা ও তারিখ", "অন্যান্য",
    "ফিল্ড সেটিংস —", "\"{name}\" ফিল্ডের সেটিংস", "CSS ক্লাস ও HTML বৈশিষ্ট্য", "আবশ্যক", "সেটিংস", "প্লেসহোল্ডার",
    "সহায়তা টেক্সট", "ফিল্ডের নিচে দেখানো হয় এবং স্ক্রিন রিডার এটি পড়ে।", "বিকল্প",
    "লেবেল হলো যা দর্শকেরা দেখেন। মান হলো যা জমায় সংরক্ষিত হয়; আপনি সম্পাদনা না করা পর্যন্ত এটি লেবেল অনুসরণ করে।",
    "বিকল্প {n}-এর লেবেল", "বিকল্প {n}-এর মান", "বিকল্প {n} ডিফল্টভাবে নির্বাচিত", "বিকল্প {n} উপরে সরান", "বিকল্প {n} নিচে সরান", "বিকল্প {n} সরান", "বিকল্প যোগ করুন",
    "ডিফল্ট", "ডিফল্টভাবে চেক করা", "কোনোটিই নয়", "দৈর্ঘ্য", "ন্যূনতম দৈর্ঘ্য", "ন্যূনতম", "সর্বোচ্চ", "প্যাটার্ন",
    "ঐচ্ছিক। পুরো উত্তর মিলতে হবে, যেমন শুধু অঙ্কের জন্য [0-9]+। গ্রুপ, | এবং একাধিকবার পুনরাবৃত্তি সমর্থিত নয়।",
    "পরিসর", "ধাপ", "ফাইল", "সব নিরাপদ ধরন গ্রহণ করতে কিছুই চেক করবেন না: ছবি, ভিডিও ও PDF।", "ছবি", "ভিডিও", "PDF", "সর্বোচ্চ আকার (MB)",
    "দৈর্ঘ্য অবশ্যই পূর্ণসংখ্যা হতে হবে।", "ন্যূনতম মান সর্বোচ্চের বেশি হতে পারবে না।", "এই প্যাটার্ন সমর্থিত নয়।", "ন্যূনতম, সর্বোচ্চ ও ধাপের জন্য সংখ্যা লিখুন।",
    "ধাপ অবশ্যই 0-এর বেশি হতে হবে।", "অন্তত একটি বিকল্প যোগ করুন।", "প্রতিটি বিকল্পের একটি লেবেল ও অনন্য মান লাগবে।", "ডিফল্ট মান অবশ্যই সংখ্যা হতে হবে।", "সর্বোচ্চ আকার 10 MB।",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["সংরক্ষণ না করা পরিবর্তন বাতিল করবেন?", "এই ফর্মে আপনার পরিবর্তন সংরক্ষিত হয়নি।", "পরিবর্তন বাতিল করুন", "সম্পাদনা চালিয়ে যান",
    "ক্লাসে কোনো সীমা নেই, যেমন Tailwind md:col-span-2। অ্যাট্রিবিউটের নাম aria-*, data-* বা কোনো নিরাপদ লেআউট অ্যাট্রিবিউট হতে হবে; onclick-এর মতো ইভেন্ট হ্যান্ডলার প্রত্যাখ্যাত হয়।"];

export const FORMS_LIST_I18N = {
    Back: "ফিরে যান",
    Content: "কন্টেন্ট",
    Forms: "ফর্ম",
    "Manage the forms embedded across the site and their submissions.":
      "সাইটজুড়ে এমবেড করা ফর্ম এবং সেগুলোর জমা পরিচালনা করুন।",
    "New form": "নতুন ফর্ম",
    "No forms yet.": "এখনও কোনো ফর্ম নেই।",
    "Create your first form to start collecting submissions.":
      "জমা সংগ্রহ শুরু করতে আপনার প্রথম ফর্ম তৈরি করুন।",
    Slug: "স্লাগ",
    Fields: "ফিল্ড",
    Notify: "বিজ্ঞপ্তি দিন",
    off: "বন্ধ",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "উত্তর কোথায় যায়",
    "ফর্ম প্রদানকারী লোড হচ্ছে…",
    "উত্তরগুলো এই সাইটের ইনবক্সে সংরক্ষিত হয়।",
    "উত্তরগুলো আপনার ফর্মের ফিল্ড অনুযায়ী যাচাই করা হয়।",
    "স্প্যাম সুরক্ষা চালু আছে।",
    "বট ও বারবার পাঠানো আটকানো হয়। ডিফল্টভাবে একজন দর্শক একটি ফর্ম মিনিটে সর্বোচ্চ ৫ বার এবং খোলার অন্তত ১ সেকেন্ড পরে পাঠাতে পারেন।",
    "রপ্তানি করা পেজগুলো কম সুরক্ষিত হতে পারে। নিজের এম্বেড কোড লিখলে কপি করা HTML-এর লুকানো ফিল্ডগুলো রাখুন।",
    "এটি বদলালে আপনার ফিল্ড ও আগের উত্তরগুলো থেকে যায়। এরপর এই ফর্ম দেখায় এমন প্রতিটি পেজ আবার প্রকাশ করুন।",
    "এই ফর্মটি উত্তর নিতে পারছে না কারণ এর ফর্ম প্রদানকারী বন্ধ আছে বা ব্যর্থ হচ্ছে। প্লাগইনে এর প্লাগইন চালু করুন বা অন্য ফর্ম প্রদানকারী বেছে নিন। আপনার সংরক্ষিত বাছাই থেকে যায় এবং অন্য পরিবর্তনগুলো এখনও সংরক্ষিত হয়।",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "জমাগুলোতে ফিরে যান",
    "Submitted at": "জমা দেওয়ার সময়",
    "Schema hash": "স্কিমা হ্যাশ",
    "Technical details": "প্রযুক্তিগত বিবরণ",
    "Source IP": "উৎস IP",
    "Delete submission": "জমা মুছুন",
    "Confirm delete": "মুছে ফেলা নিশ্চিত করুন",
    "Delete permanently?": "স্থায়ীভাবে মুছবেন?",
    "This cannot be undone.": "এটি পূর্বাবস্থায় ফেরানো যাবে না।",
    "It will disappear from this list. You can restore it from the Trash.": "এটি এই তালিকা থেকে অদৃশ্য হয়ে যাবে। আপনি এটি ট্র্যাশ থেকে পুনরুদ্ধার করতে পারবেন।",
    View: "দেখুন",
    "Load more": "আরও লোড করুন",
    "Loading…": "লোড হচ্ছে…",
    "No submissions yet.": "এখনও কোনো জমা নেই।",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "bn": FIELD_SETTINGS_TRANSLATIONS } })["bn"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "bn": FORMS_LEAVE_GUARD_TRANSLATIONS } })["bn"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "bn": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["bn"],
};
