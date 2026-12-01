/**
 * @file The browser-agent (WebMCP) settings copy: the opt-out toggle's label and hints
 * in every admin locale. Only the dictionary lives here —
 * the host builds its translator from {@link WEBMCP_DICT} with its own dictionary translator and its
 * own common dictionary as the fallback (same two-step as `../../shell/lib/admin-nav-i18n.ts`), so
 * a host-specific common word never ships inside this package.
 */
import type { LocaleDictionary } from '@jini-ai/core/text';
import type { AdminTranslationLocale, TranslationRow } from "../../core/i18n-types.js";

export const WEBMCP_KEYS = [
  "Browser-agent access (WebMCP)",
  "Enabled by default. This choice applies to the admin in this browser on this site.",
  "Compatible browsers can operate tagged admin controls. Destructive and publish actions require approval.",
] as const;

const translations = {
  en: WEBMCP_KEYS,
  es: ["Acceso del agente del navegador (WebMCP)", "Activado por defecto. Esta opción se aplica al administrador de este sitio en este navegador.", "Los navegadores compatibles pueden operar los controles de administración etiquetados. Las acciones destructivas y de publicación requieren aprobación."],
  id: ["Akses agen browser (WebMCP)", "Aktif secara default. Pilihan ini berlaku untuk admin situs ini di browser ini.", "Browser yang kompatibel dapat mengoperasikan kontrol admin bertanda. Tindakan merusak dan penerbitan memerlukan persetujuan."],
  de: ["Zugriff für Browseragenten (WebMCP)", "Standardmäßig aktiviert. Diese Auswahl gilt für die Verwaltung dieser Website in diesem Browser.", "Kompatible Browser können markierte Admin-Steuerelemente bedienen. Destruktive Aktionen und Veröffentlichungen erfordern eine Genehmigung."],
  "zh-CN": ["浏览器代理访问（WebMCP）", "默认开启。此选项适用于此浏览器中此网站的管理界面。", "兼容的浏览器可以操作带标记的管理控件。更改需要您的确认。"],
  "zh-TW": ["瀏覽器代理存取（WebMCP）", "預設開啟。此選項適用於此瀏覽器中此網站的管理介面。", "相容的瀏覽器可以操作帶標記的管理控制項。變更需要您的確認。"],
  "pt-BR": ["Acesso do agente do navegador (WebMCP)", "Ativado por padrão. Esta escolha se aplica à administração deste site neste navegador.", "Navegadores compatíveis podem operar controles de administração marcados. Alterações exigem sua confirmação."],
  ru: ["Доступ агента браузера (WebMCP)", "Включено по умолчанию. Этот выбор действует для панели управления этим сайтом в этом браузере.", "Совместимые браузеры могут управлять отмеченными элементами администратора. Разрушительные действия и публикация требуют одобрения."],
  fa: ["دسترسی عامل مرورگر (WebMCP)", "به‌طور پیش‌فرض فعال است. این انتخاب برای مدیریت این سایت در این مرورگر اعمال می‌شود.", "مرورگرهای سازگار می‌توانند کنترل‌های علامت‌گذاری‌شده مدیریت را به کار بگیرند. اقدامات مخرب و انتشار به تأیید نیاز دارند."],
  ar: ["وصول وكيل المتصفح (WebMCP)", "مفعّل افتراضيًا. ينطبق هذا الخيار على إدارة هذا الموقع في هذا المتصفح.", "يمكن للمتصفحات المتوافقة تشغيل عناصر الإدارة المعلّمة. تتطلب الإجراءات التخريبية والنشر موافقة."],
  ja: ["ブラウザーエージェントのアクセス（WebMCP）", "既定で有効です。この設定は、このブラウザーでのこのサイトの管理画面に適用されます。", "対応ブラウザーは、タグ付きの管理コントロールを操作できます。破壊的な操作と公開には承認が必要です。"],
  ko: ["브라우저 에이전트 접근 (WebMCP)", "기본적으로 켜져 있습니다. 이 선택은 이 브라우저에서 이 사이트의 관리자 화면에 적용됩니다.", "호환 브라우저는 태그가 지정된 관리자 컨트롤을 조작할 수 있습니다. 파괴적 작업과 게시에는 승인이 필요합니다."],
  pl: ["Dostęp agenta przeglądarki (WebMCP)", "Domyślnie włączony. Ten wybór dotyczy panelu administracyjnego tej witryny w tej przeglądarce.", "Zgodne przeglądarki mogą obsługiwać oznaczone elementy panelu. Działania destrukcyjne i publikacja wymagają zatwierdzenia."],
  hu: ["Böngészőügynök hozzáférése (WebMCP)", "Alapértelmezés szerint engedélyezve. Ez a beállítás e webhely adminisztrációjára vonatkozik ebben a böngészőben.", "A kompatibilis böngészők kezelhetik a megjelölt adminisztrációs vezérlőket. A romboló műveletekhez és a közzétételhez jóváhagyás szükséges."],
  fr: ["Accès de l’agent du navigateur (WebMCP)", "Activé par défaut. Ce choix s’applique à l’administration de ce site dans ce navigateur.", "Les navigateurs compatibles peuvent utiliser les commandes d’administration balisées. Les actions destructives et de publication nécessitent une approbation."],
  uk: ["Доступ агента браузера (WebMCP)", "Увімкнено за замовчуванням. Цей вибір діє для панелі керування цим сайтом у цьому браузері.", "Сумісні браузери можуть керувати позначеними елементами адміністратора. Руйнівні дії та публікація потребують схвалення."],
  tr: ["Tarayıcı aracısı erişimi (WebMCP)", "Varsayılan olarak açık. Bu seçim, bu tarayıcıda bu sitenin yönetim paneli için geçerlidir.", "Uyumlu tarayıcılar etiketli yönetici kontrollerini kullanabilir. Yıkıcı işlemler ve yayınlama onay gerektirir."],
  th: ["การเข้าถึงของเอเจนต์เบราว์เซอร์ (WebMCP)", "เปิดใช้งานโดยค่าเริ่มต้น ตัวเลือกนี้ใช้กับส่วนผู้ดูแลของเว็บไซต์นี้ในเบราว์เซอร์นี้", "เบราว์เซอร์ที่รองรับสามารถใช้ตัวควบคุมผู้ดูแลที่มีแท็กได้ การทำลายข้อมูลและการเผยแพร่ต้องได้รับการอนุมัติ"],
  it: ["Accesso dell’agente del browser (WebMCP)", "Attivo per impostazione predefinita. Questa scelta riguarda l’amministrazione di questo sito in questo browser.", "I browser compatibili possono usare i controlli di amministrazione contrassegnati. Le azioni distruttive e di pubblicazione richiedono approvazione."],
  hi: ["ब्राउज़र एजेंट की पहुँच (WebMCP)", "डिफ़ॉल्ट रूप से चालू है। यह विकल्प इस ब्राउज़र में इस साइट के व्यवस्थापक क्षेत्र पर लागू होता है।", "संगत ब्राउज़र टैग किए गए व्यवस्थापक नियंत्रण चला सकते हैं। विनाशकारी और प्रकाशन कार्रवाइयों के लिए स्वीकृति आवश्यक है।"],
  ur: ["براؤزر ایجنٹ کی رسائی (WebMCP)", "ڈیفالٹ طور پر فعال ہے۔ یہ انتخاب اس براؤزر میں اس سائٹ کی انتظامیہ پر لاگو ہوتا ہے۔", "مطابقت رکھنے والے براؤزر نشان زدہ انتظامی کنٹرول استعمال کر سکتے ہیں۔ تباہ کن اقدامات اور اشاعت کے لیے منظوری ضروری ہے۔"],
  bn: ["ব্রাউজার এজেন্টের প্রবেশাধিকার (WebMCP)", "ডিফল্টভাবে চালু। এই পছন্দ এই ব্রাউজারে এই সাইটের প্রশাসন অংশে প্রযোজ্য।", "সমর্থিত ব্রাউজার ট্যাগযুক্ত প্রশাসনিক নিয়ন্ত্রণ ব্যবহার করতে পারে। ধ্বংসাত্মক কাজ এবং প্রকাশনার জন্য অনুমোদন প্রয়োজন।"],
} satisfies Record<AdminTranslationLocale | "en", TranslationRow<typeof WEBMCP_KEYS>>;

export const WEBMCP_DICT: LocaleDictionary = Object.fromEntries(
  Object.entries(translations).map(([locale, values]) => [locale, {
    [WEBMCP_KEYS[0]]: values[0],
    [WEBMCP_KEYS[1]]: values[1],
    [WEBMCP_KEYS[2]]: values[2],
  }]),
);
