/** @file Database tab subtitle for a host without timing reads, when only its queries show. */
const KEY = "A live view of the app’s queries.";

const ROWS: Record<string, string> = {
  es: "Una vista en directo de las consultas de la aplicación.",
  id: "Tampilan langsung kueri aplikasi.",
  de: "Eine Live-Ansicht der Abfragen der App.",
  "zh-CN": "应用查询的实时视图。",
  "zh-TW": "應用程式查詢的即時檢視。",
  "pt-BR": "Uma visão ao vivo das consultas do aplicativo.",
  ru: "Запросы приложения в реальном времени.",
  fa: "نمایی زنده از پرس‌وجوهای برنامه.",
  ar: "عرض مباشر لاستعلامات التطبيق.",
  ja: "アプリのクエリのライブ表示です。",
  ko: "앱 쿼리를 실시간으로 보여 줍니다.",
  pl: "Podgląd zapytań aplikacji na żywo.",
  hu: "Az alkalmazás lekérdezéseinek élő nézete.",
  fr: "Une vue en direct des requêtes de l’application.",
  uk: "Запити застосунку в реальному часі.",
  tr: "Uygulamanın sorgularının canlı görünümü.",
  th: "มุมมองสดของคิวรีในแอป",
  it: "Una vista in tempo reale delle query dell’app.",
  hi: "ऐप की क्वेरी का लाइव दृश्य।",
  ur: "ایپ کی کوئریز کا براہ راست منظر۔",
  bn: "অ্যাপের কোয়েরিগুলোর লাইভ দৃশ্য।",
};

export const OBSERVABILITY_LOCALES_QUERIES: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(ROWS).map(([locale, copy]) => [locale, { [KEY]: copy }]),
);
