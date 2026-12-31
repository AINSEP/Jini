import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "विशेषता", "e.g. Enter your work email": "जैसे, अपना कार्य ईमेल दर्ज करें", "Existing fields cannot be removed once created": "मौजूदा फ़ील्ड बनाए जाने के बाद हटाए नहीं जा सकते", "Loading submission…": "सबमिशन लोड हो रहा है…", "Loading submissions…": "सबमिशन लोड हो रहे हैं…", "Form sections": "फ़ॉर्म अनुभाग", "Loading form…": "फ़ॉर्म लोड हो रहा है…", "Loading forms…": "फ़ॉर्म लोड हो रहे हैं…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "अज्ञात फ़ील्ड",

    "Created / Updated": "बनाया गया / अपडेट किया गया",
    "Created {created} · Updated {updated}": "बनाया गया {created} · अपडेट किया गया {updated}",
    "Created {date}": "बनाया गया {date}",
    "Updated {date}": "अपडेट किया गया {date}",
    "Builder": "फ़ॉर्म निर्माता",
    "HTML": "HTML",
    "Form authoring mode": "फ़ॉर्म संपादन मोड",
    "Form HTML": "फ़ॉर्म HTML",
    "Copy HTML embed": "HTML एम्बेड कॉपी करें",
    "Copied!": "कॉपी किया गया!",
    "Could not copy embed": "एम्बेड कॉपी नहीं हो सका",
    "Send": "भेजें",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "आपके खोलने के बाद यह फ़ॉर्म बदल गया है। नवीनतम संस्करण देखने के लिए इसे फिर से लोड करें।",
    "Reload form": "फ़ॉर्म फिर से लोड करें",
    "Reloading discards your unsaved changes.": "फिर से लोड करने पर आपके सहेजे न गए बदलाव हट जाएंगे।",
    "Create form": "फ़ॉर्म बनाएं",
    Form: "फ़ॉर्म",
    "Configure a new form's fields.": "नए फ़ॉर्म के फ़ील्ड कॉन्फ़िगर करें।",
    "Configure this form's fields, or review its submissions.": "इस फ़ॉर्म के फ़ील्ड कॉन्फ़िगर करें, या इसके सबमिशन देखें।",
    Submissions: "सबमिशन",
    "Back to forms": "फ़ॉर्म पर वापस जाएं",
    "Actions for form \"{name}\"": "फ़ॉर्म \"{name}\" के लिए कार्रवाइयां",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "ट्रैश में भेजें?",
    "Move to trash": "ट्रैश में भेजें",
    Move: "क्या",
    "to trash? It will disappear from the site and from this list.": "को ट्रैश में भेजें? यह साइट और इस सूची से हट जाएगा।",
    "Field attributes —": "फ़ील्ड विशेषताएं —",
    "CSS classes": "CSS क्लास",
    "HTML attributes": "HTML विशेषताएं",
    Value: "मान",
    Remove: "हटाएं",
    "Add attribute": "विशेषता जोड़ें",
    ID: "आईडी",
    Type: "प्रकार",
    Req: "आवश्यक",
    "Max length": "अधिकतम लंबाई",
    "Add field": "फ़ील्ड जोड़ें",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "छोटा टेक्स्ट", "अनुच्छेद", "ईमेल", "फ़ोन", "वेबसाइट पता", "संख्या", "स्लाइडर", "तारीख", "समय", "तारीख और समय",
    "ड्रॉपडाउन", "बहु-चयन सूची", "रेडियो बटन", "चेकबॉक्स", "चेकबॉक्स समूह", "टॉगल स्विच", "फ़ाइल अपलोड", "छिपा हुआ मान",
    "टेक्स्ट", "विकल्प प्रकार", "संख्याएँ और तारीखें", "अन्य",
    "फ़ील्ड सेटिंग्स —", "फ़ील्ड \"{name}\" की सेटिंग्स", "CSS क्लास और HTML विशेषताएँ", "आवश्यक", "सेटिंग्स", "प्लेसहोल्डर",
    "सहायता टेक्स्ट", "फ़ील्ड के नीचे दिखता है और स्क्रीन रीडर इसे पढ़ते हैं।", "विकल्प",
    "लेबल वह है जो आगंतुक देखते हैं। मान वह है जो सबमिशन में सहेजा जाता है; जब तक आप इसे न बदलें, यह लेबल के साथ बदलता है।",
    "विकल्प {n} का लेबल", "विकल्प {n} का मान", "विकल्प {n} डिफ़ॉल्ट रूप से चयनित", "विकल्प {n} ऊपर ले जाएँ", "विकल्प {n} नीचे ले जाएँ", "विकल्प {n} हटाएँ", "विकल्प जोड़ें",
    "डिफ़ॉल्ट", "डिफ़ॉल्ट रूप से चेक किया हुआ", "कोई नहीं", "लंबाई", "न्यूनतम लंबाई", "न्यूनतम", "अधिकतम", "पैटर्न",
    "वैकल्पिक। पूरा उत्तर मेल खाना चाहिए, जैसे केवल अंकों के लिए [0-9]+। समूह, | और एक से अधिक दोहराव समर्थित नहीं हैं।",
    "सीमा", "चरण", "फ़ाइलें", "सभी सुरक्षित प्रकार स्वीकार करने के लिए कुछ भी न चुनें: छवियाँ, वीडियो और PDF।", "छवियाँ", "वीडियो", "PDF", "अधिकतम आकार (MB)",
    "लंबाई पूर्ण संख्या होनी चाहिए।", "न्यूनतम, अधिकतम से अधिक नहीं हो सकता।", "यह पैटर्न समर्थित नहीं है।", "न्यूनतम, अधिकतम और चरण के लिए संख्याएँ दर्ज करें।",
    "चरण 0 से बड़ा होना चाहिए।", "कम से कम एक विकल्प जोड़ें।", "हर विकल्प के लिए एक लेबल और अद्वितीय मान चाहिए।", "डिफ़ॉल्ट मान एक संख्या होना चाहिए।", "अधिकतम आकार 10 MB है।",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["सहेजे न गए बदलाव छोड़ दें?", "इस फ़ॉर्म में किए गए बदलाव सहेजे नहीं गए हैं।", "बदलाव छोड़ें", "संपादन जारी रखें",
    "क्लास पर कोई रोक नहीं है, जैसे Tailwind md:col-span-2। एट्रिब्यूट नाम aria-*, data-* या कोई सुरक्षित लेआउट एट्रिब्यूट होने चाहिए; onclick जैसे इवेंट हैंडलर अस्वीकार किए जाते हैं।"];

export const FORMS_LIST_I18N = {
    Back: "पीछे",
    Content: "सामग्री",
    Forms: "फ़ॉर्म",
    "Manage the forms embedded across the site and their submissions.":
      "साइट भर में एम्बेड किए गए फ़ॉर्म और उनकी सबमिशन प्रबंधित करें।",
    "New form": "नया फ़ॉर्म",
    "No forms yet.": "अभी तक कोई फ़ॉर्म नहीं है।",
    "Create your first form to start collecting submissions.":
      "सबमिशन प्राप्त करना शुरू करने के लिए अपना पहला फ़ॉर्म बनाएं।",
    Slug: "स्लग",
    Fields: "फ़ील्ड",
    Notify: "सूचित करें",
    off: "बंद",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "जवाब कहाँ जाते हैं",
    "फ़ॉर्म प्रदाता लोड हो रहे हैं…",
    "जवाब इस साइट के इनबॉक्स में सहेजे जाते हैं।",
    "जवाबों को आपके फ़ॉर्म के फ़ील्ड के अनुसार जाँचा जाता है।",
    "स्पैम सुरक्षा चालू है।",
    "बॉट और बार-बार भेजना रोका जाता है। डिफ़ॉल्ट रूप से कोई विज़िटर एक फ़ॉर्म को एक मिनट में अधिकतम 5 बार और खोलने के कम से कम 1 सेकंड बाद भेज सकता है।",
    "निर्यात किए गए पेज कम सुरक्षित हो सकते हैं। यदि आप अपना एम्बेड कोड लिखते हैं, तो कॉपी किए गए HTML के छिपे हुए फ़ील्ड बनाए रखें।",
    "इसे बदलने पर आपके फ़ील्ड और पिछले जवाब बने रहते हैं। फिर इस फ़ॉर्म को दिखाने वाले हर पेज को दोबारा प्रकाशित करें।",
    "यह फ़ॉर्म जवाब नहीं ले सकता क्योंकि इसका फ़ॉर्म प्रदाता बंद है या विफल हो रहा है। प्लगइन में इसका प्लगइन चालू करें या कोई दूसरा फ़ॉर्म प्रदाता चुनें। आपका सहेजा गया चयन बना रहता है और बाकी बदलाव अब भी सहेजे जाते हैं।",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "सबमिशन पर वापस जाएं",
    "Submitted at": "सबमिट करने का समय",
    "Schema hash": "स्कीमा हैश",
    "Technical details": "तकनीकी विवरण",
    "Source IP": "स्रोत IP",
    "Delete submission": "सबमिशन हटाएं",
    "Confirm delete": "हटाने की पुष्टि करें",
    "Delete permanently?": "स्थायी रूप से हटाएं?",
    "This cannot be undone.": "इसे पूर्ववत नहीं किया जा सकता।",
    "It will disappear from this list. You can restore it from the Trash.": "यह इस सूची से हट जाएगा। आप इसे ट्रैश से पुनर्स्थापित कर सकते हैं।",
    View: "देखें",
    "Load more": "और लोड करें",
    "Loading…": "लोड हो रहा है…",
    "No submissions yet.": "अभी तक कोई सबमिशन नहीं है।",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "hi": FIELD_SETTINGS_TRANSLATIONS } })["hi"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "hi": FORMS_LEAVE_GUARD_TRANSLATIONS } })["hi"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "hi": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["hi"],
};
