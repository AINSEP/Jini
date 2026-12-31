import * as copyes from "../../screen-copy/authentication/es.js";
import * as copyid from "../../screen-copy/authentication/id.js";
import * as copyde from "../../screen-copy/authentication/de.js";
import * as copyzhCN from "../../screen-copy/authentication/zh-CN.js";
import * as copyzhTW from "../../screen-copy/authentication/zh-TW.js";
import * as copyptBR from "../../screen-copy/authentication/pt-BR.js";
import * as copyru from "../../screen-copy/authentication/ru.js";
import * as copyfa from "../../screen-copy/authentication/fa.js";
import * as copyar from "../../screen-copy/authentication/ar.js";
import * as copyja from "../../screen-copy/authentication/ja.js";
import * as copyko from "../../screen-copy/authentication/ko.js";
import * as copypl from "../../screen-copy/authentication/pl.js";
import * as copyhu from "../../screen-copy/authentication/hu.js";
import * as copyfr from "../../screen-copy/authentication/fr.js";
import * as copyuk from "../../screen-copy/authentication/uk.js";
import * as copytr from "../../screen-copy/authentication/tr.js";
import * as copyth from "../../screen-copy/authentication/th.js";
import * as copyit from "../../screen-copy/authentication/it.js";
import * as copyhi from "../../screen-copy/authentication/hi.js";
import * as copyur from "../../screen-copy/authentication/ur.js";
import * as copybn from "../../screen-copy/authentication/bn.js";
import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";

import { createDictionaryTranslator, interpolate, localeEntry } from '@jini-ai/core/text';
const AUTHENTICATION_TRANSLATIONS: Record<string, Record<string, string>> = {
  "es": copyes.AUTHENTICATION_TRANSLATIONS,
  "id": copyid.AUTHENTICATION_TRANSLATIONS,
  "de": copyde.AUTHENTICATION_TRANSLATIONS,
  "zh-CN": copyzhCN.AUTHENTICATION_TRANSLATIONS,
  "zh-TW": copyzhTW.AUTHENTICATION_TRANSLATIONS,
  "pt-BR": copyptBR.AUTHENTICATION_TRANSLATIONS,
  "ru": copyru.AUTHENTICATION_TRANSLATIONS,
  "fa": copyfa.AUTHENTICATION_TRANSLATIONS,
  "ar": copyar.AUTHENTICATION_TRANSLATIONS,
  "ja": copyja.AUTHENTICATION_TRANSLATIONS,
  "ko": copyko.AUTHENTICATION_TRANSLATIONS,
  "pl": copypl.AUTHENTICATION_TRANSLATIONS,
  "hu": copyhu.AUTHENTICATION_TRANSLATIONS,
  "fr": copyfr.AUTHENTICATION_TRANSLATIONS,
  "uk": copyuk.AUTHENTICATION_TRANSLATIONS,
  "tr": copytr.AUTHENTICATION_TRANSLATIONS,
  "th": copyth.AUTHENTICATION_TRANSLATIONS,
  "it": copyit.AUTHENTICATION_TRANSLATIONS,
  "hi": copyhi.AUTHENTICATION_TRANSLATIONS,
  "ur": copyur.AUTHENTICATION_TRANSLATIONS,
  "bn": copybn.AUTHENTICATION_TRANSLATIONS,
};

const PROVIDER_BACKEND_NOTE_TEMPLATE: Record<string, string> = {
  en: "{provider} sign-in is not available yet. These fields show what you will need; {product} does not save them.",
  es: "El inicio de sesión con {provider} aún no está disponible. Estos campos muestran lo que necesitarás; {product} no los guarda.",
  id: "Masuk dengan {provider} belum tersedia. Kolom ini menunjukkan apa yang akan Anda perlukan; {product} tidak menyimpannya.",
  de: "Die Anmeldung mit {provider} ist noch nicht verfügbar. Diese Felder zeigen, was Sie brauchen werden; {product} speichert sie nicht.",
  "zh-CN": "尚不支持使用 {provider} 登录。这些字段展示了届时需要的信息;{product} 不会保存它们。",
  "zh-TW": "尚不支援使用 {provider} 登入。這些欄位顯示屆時需要的資料;{product} 不會儲存它們。",
  "pt-BR": "O login com {provider} ainda não está disponível. Estes campos mostram o que você precisará; o {product} não os salva.",
  ru: "Вход через {provider} пока недоступен. Эти поля показывают, что понадобится; {product} их не сохраняет.",
  fa: "ورود با {provider} هنوز در دسترس نیست. این فیلدها نشان می‌دهند به چه چیزی نیاز خواهید داشت؛ {product} آن‌ها را ذخیره نمی‌کند.",
  ar: "تسجيل الدخول عبر {provider} غير متاح بعد. تعرض هذه الحقول ما ستحتاج إليه؛ ولا يحفظها {product}.",
  ja: "{provider} でのサインインはまだ利用できません。これらの項目は必要になる情報を示すもので、{product} は保存しません。",
  ko: "{provider} 로그인은 아직 사용할 수 없습니다. 이 필드는 필요한 정보를 보여 주며 {product}는 저장하지 않습니다.",
  pl: "Logowanie przez {provider} nie jest jeszcze dostępne. Te pola pokazują, co będzie potrzebne; {product} ich nie zapisuje.",
  hu: "A(z) {provider} bejelentkezés még nem elérhető. Ezek a mezők azt mutatják, mire lesz szükség; a {product} nem menti őket.",
  fr: "La connexion avec {provider} n’est pas encore disponible. Ces champs indiquent ce qu’il vous faudra ; {product} ne les enregistre pas.",
  uk: "Вхід через {provider} поки недоступний. Ці поля показують, що знадобиться; {product} їх не зберігає.",
  tr: "{provider} ile oturum açma henüz kullanılamıyor. Bu alanlar nelere ihtiyacınız olacağını gösterir; {product} bunları kaydetmez.",
  th: "ยังไม่สามารถลงชื่อเข้าใช้ด้วย {provider} ได้ ฟิลด์เหล่านี้แสดงสิ่งที่คุณต้องใช้ โดย {product} จะไม่บันทึกไว้",
  it: "L’accesso con {provider} non è ancora disponibile. Questi campi mostrano cosa ti servirà; {product} non li salva.",
  hi: "{provider} से साइन-इन अभी उपलब्ध नहीं है। ये फ़ील्ड बताते हैं कि आपको क्या चाहिए होगा; {product} इन्हें सहेजता नहीं है।",
  ur: "{provider} سے سائن اِن ابھی دستیاب نہیں۔ یہ فیلڈز دکھاتی ہیں کہ آپ کو کیا درکار ہوگا؛ {product} انہیں محفوظ نہیں کرتا۔",
  bn: "{provider} দিয়ে সাইন-ইন এখনও উপলভ্য নয়। এই ফিল্ডগুলো দেখায় আপনার কী লাগবে; {product} এগুলো সংরক্ষণ করে না।",
};

export const t = createDictionaryTranslator({ featureDictionary: AUTHENTICATION_TRANSLATIONS }, { commonDictionary: ADMIN_COMMON_I18N });

/** `product` is the host's product name (host copy, K3); it fills every `{product}` slot. */
export function providerBackendNote({ locale, provider, product }: { locale: string; provider: string; product: string }, _optional = {}): string {
  return interpolate({ template: localeEntry({ table: PROVIDER_BACKEND_NOTE_TEMPLATE, locale }), vars: { provider, product } });
}
