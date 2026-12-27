import { createDictionaryTranslator, type DictionaryTranslator, type LocaleDictionary, interpolate, localeEntry } from "@jini-ai/core/text";

import { bindDictionaryNames } from "../core/bind-dictionary-names.js";
import { SECURITY_DICT_PART_1 } from "./i18n/security-dict-1.js";
import { SECURITY_DICT_PART_2 } from "./i18n/security-dict-2.js";
import { SECURITY_DICT_PART_3 } from "./i18n/security-dict-3.js";
import { SECURITY_DICT_PART_4 } from "./i18n/security-dict-4.js";
import { SECURITY_DICT_PART_5 } from "./i18n/security-dict-5.js";
import { SECURITY_DICT_PART_6 } from "./i18n/security-dict-6.js";

/** Feature-specific Security copy. Shared chrome such as Save and Cancel falls back to COMMON_I18N. */
const SECURITY_DICT: Record<string, Record<string, string>> = { ...SECURITY_DICT_PART_1, ...SECURITY_DICT_PART_2, ...SECURITY_DICT_PART_3, ...SECURITY_DICT_PART_4, ...SECURITY_DICT_PART_5, ...SECURITY_DICT_PART_6 };


/** What `createSecurityDictionary` returns: the translator plus the helpers that name the product. */
export interface SecurityDictionary {
  t: DictionaryTranslator;
  copyKeysUpgradeMessage: (args: { site: string; t: (key: string) => string }, _options?: object) => string;
  removeDialogTitle: (args: { locale: string; name: string }, _options?: object) => string;
  removeDialogBody: (args: { locale: string; credentialLabel: string; vendor: string }, _options?: object) => string;
  otherCredentialRemoveDialogBody: (args: { locale: string; store: { id: string; purposeLabel: string } }, _options?: object) => string;
}

/** The host binds its commonDictionary and product name once. `t` is the bound translator; the four helpers beside it
 *  are the copy that names the product inside a template or a lookup key, so they close over `productName`. */
export function createSecurityDictionary(
  { commonDictionary, productName }: { commonDictionary: LocaleDictionary; productName: string },
  _optional = {},
): SecurityDictionary {
  const featureDictionary = bindDictionaryNames({ dictionary: SECURITY_DICT, names: { productName } });
  const bindName = (text: string): string => text.split("{productName}").join(productName);
  return {
    t: createDictionaryTranslator({ featureDictionary }, { commonDictionary }),
    copyKeysUpgradeMessage,
    removeDialogTitle,
    removeDialogBody,
    otherCredentialRemoveDialogBody,
  };

  /** One complete template preserves the reviewed upgrade instruction. */
  function copyKeysUpgradeMessage({ site, t }: { site: string; t: (key: string) => string }, _options = {}): string {
    return interpolate({ template: t(bindName("Start {site} once in {productName} to upgrade it, then copy.")), vars: { site } });
  }

  /** The Remove confirm dialog's three pieces of copy (`rules.ts`'s own "Remove from {productName}, never
   *  Revoke" load-bearing constraint — `development/todos.md:1208`) — kept as templates rather than
   *  built from `t()` fragments plus raw JSX spans, since the load-bearing FACT here (removing here
   *  does not revoke there) is exactly the kind of sentence that must not fragment across a
   *  flat-dictionary boundary and risk a future translator reordering it into something that drops or
   *  inverts the claim. */
  function removeDialogTitle({ locale, name }: { locale: string; name: string }, _options = {}): string {
    return interpolate({ template: bindName(localeEntry({ table: REMOVE_DIALOG_TITLE_TEMPLATE, locale })), vars: { name } });
  }

  /** Two placeholders, not one: `{credentialLabel}` (what the saved row is FOR — `AccessTokenProviderInfo.label`,
   *  e.g. "GitHub Pages") and `{vendor}` (who actually issues/revokes it — `AccessTokenProviderInfo.vendorLabel`,
   *  e.g. "GitHub"). Collapsing both into one `{provider}` placeholder was the owner-reported bug: this
   *  sentence told an operator to revoke "on GitHub Pages", which has no revoke console of its own. See
   *  `rules.ts`'s `AccessTokenProviderInfo.vendorLabel` doc for the full reasoning. */
  function removeDialogBody({ locale, credentialLabel, vendor }: { locale: string; credentialLabel: string; vendor: string }, _options = {}): string {
    return interpolate({ template: bindName(localeEntry({ table: REMOVE_DIALOG_BODY_TEMPLATE, locale })), vars: { credentialLabel, vendor } });
  }

  /** The Tier-2 Remove dialog's body, per store — the non-replaceable `external-mcp` store gets its own
   *  wording (above), the other three keep {@link removeDialogBody} with `purposeLabel` for both
   *  placeholders, exactly as before (Tier 2 has no vendor/destination split — its deep links go to
   *  {productName}'s own screens). @complexity O(1). */
  function otherCredentialRemoveDialogBody({ locale, store }: { locale: string; store: { id: string; purposeLabel: string } }, _options = {}): string {
    if (store.id === "external-mcp") return localeEntry({ table: REMOVE_DIALOG_EXTERNAL_MCP_BODY, locale });
    return removeDialogBody({ locale, credentialLabel: store.purposeLabel, vendor: store.purposeLabel });
  }
}

/** Replace on a project key rewrites the one shared row, so every other site using it switches
 *  too; the owner is warned before saving (Opus UI review 2026-10-26 item 2). Null when no other
 *  site uses the key. */
export function sharedKeyReplaceWarning({ usedBy, usedByThisSite, t }: { usedBy?: readonly string[] | undefined; usedByThisSite?: boolean | undefined; t: (key: string) => string }, _options = {}): string | null {
  const others = (usedBy?.length ?? 0) - (usedByThisSite ? 1 : 0);
  if (others < 1) return null;
  if (others === 1) return t("Used by 1 other site; it will use the new token too.");
  return interpolate({ template: t("Used by {count} other sites; they will use the new token too."), vars: { count: String(others) } });
}

const COPY_REASON_TEXT: Record<string, string> = {
  "target-exists": "skipped (already there)", "conflict": "Changed during copy; try again.",
  "source-missing": "Key no longer available; reopen to refresh.",
  "requires-mcp-configuration": "Requires its MCP server configuration.",
  "kind-not-copyable": "This kind cannot be copied.", "source-needs-upgrade": "Finish the source upgrade first.",
  "context": "Incompatible credential context.", "invalid-meta": "Invalid credential metadata.",
  "invalid-record": "Invalid credential record.",
};
/** Only fixed status/reason copy and the server's four-character hint are rendered. */
export function copyKeysResultText({ result, t }: {
  result: import("@jini-ai/admin/security/api/security-api.types").AdminCredentialCopyResult; t: (key: string) => string;
}, _options = {}): string {
  if (result.status === "copied") return t("copied ✓") + (result.last4?.length === 4 ? " …" + result.last4 : "");
  return t(COPY_REASON_TEXT[result.reasonCode ?? ""] ?? "Copying keys failed. Try again.");
}

/** Load error banner — same `{error}`-interpolated template shape
 *  `publishCredentialsLoadErrorMessage`/`sourceControlCredentialsLoadErrorMessage` use. */
const ACCESS_TOKENS_LOAD_ERROR_TEMPLATE: Record<string, string> = {
  en: "Couldn't load saved access tokens: {error}",
  es: "No se pudieron cargar los tokens de acceso guardados: {error}",
  de: "Die gespeicherten Zugriffstoken konnten nicht geladen werden: {error}",
  fr: "Impossible de charger les jetons d'accès enregistrés : {error}",
  it: "Impossibile caricare i token di accesso salvati: {error}",
  "pt-BR": "Não foi possível carregar os tokens de acesso salvos: {error}",
  pl: "Nie udało się wczytać zapisanych tokenów dostępu: {error}",
  hu: "Nem sikerült betölteni a mentett hozzáférési tokeneket: {error}",
  tr: "Kayıtlı erişim belirteçleri yüklenemedi: {error}",
  ru: "Не удалось загрузить сохранённые токены доступа: {error}",
  uk: "Не вдалося завантажити збережені токени доступу: {error}",
  id: "Tidak dapat memuat token akses tersimpan: {error}",
  ar: "تعذر تحميل رموز الوصول المحفوظة: {error}",
  fa: "توکن‌های دسترسی ذخیره‌شده بارگیری نشدند: {error}",
  hi: "सहेजे गए एक्सेस टोकन लोड नहीं हो सके: {error}",
  bn: "সংরক্ষিত অ্যাক্সেস টোকেন লোড করা যায়নি: {error}",
  ur: "محفوظ کردہ رسائی ٹوکن لوڈ نہیں ہو سکے: {error}",
  ja: "保存済みのアクセストークンを読み込めませんでした: {error}",
  ko: "저장된 액세스 토큰을 불러올 수 없습니다: {error}",
  th: "โหลดโทเค็นการเข้าถึงที่บันทึกไว้ไม่ได้: {error}",
  "zh-CN": "无法加载已保存的访问令牌：{error}",
  "zh-TW": "無法載入已儲存的存取權杖：{error}",
};
export function accessTokensLoadErrorMessage({ locale, error }: { locale: string; error: string }, _options = {}): string {
  return interpolate({ template: localeEntry({ table: ACCESS_TOKENS_LOAD_ERROR_TEMPLATE, locale }), vars: { error } });
}

/** One row's save-error banner — mirrors `publishCredentialSaveErrorMessage`'s exact shape. */
const ACCESS_TOKEN_SAVE_ERROR_TEMPLATE: Record<string, string> = {
  en: "Couldn't save this token: {error}",
  es: "No se pudo guardar este token: {error}",
  de: "Dieses Token konnte nicht gespeichert werden: {error}",
  fr: "Impossible d'enregistrer ce jeton : {error}",
  it: "Impossibile salvare questo token: {error}",
  "pt-BR": "Não foi possível salvar este token: {error}",
  pl: "Nie udało się zapisać tego tokenu: {error}",
  hu: "Nem sikerült menteni ezt a tokent: {error}",
  tr: "Bu belirteç kaydedilemedi: {error}",
  ru: "Не удалось сохранить этот токен: {error}",
  uk: "Не вдалося зберегти цей токен: {error}",
  id: "Tidak dapat menyimpan token ini: {error}",
  ar: "تعذر حفظ هذا الرمز: {error}",
  fa: "این توکن ذخیره نشد: {error}",
  hi: "यह टोकन सहेजा नहीं जा सका: {error}",
  bn: "এই টোকেন সংরক্ষণ করা যায়নি: {error}",
  ur: "یہ ٹوکن محفوظ نہیں ہو سکا: {error}",
  ja: "このトークンを保存できませんでした: {error}",
  ko: "이 토큰을 저장할 수 없습니다: {error}",
  th: "บันทึกโทเค็นนี้ไม่ได้: {error}",
  "zh-CN": "无法保存此令牌：{error}",
  "zh-TW": "無法儲存此權杖：{error}",
};
export function accessTokenSaveErrorMessage({ locale, error }: { locale: string; error: string }, _options = {}): string {
  return interpolate({ template: localeEntry({ table: ACCESS_TOKEN_SAVE_ERROR_TEMPLATE, locale }), vars: { error } });
}

/** A failed Remove — its own action-specific wording, distinct from
 *  {@link accessTokenSaveErrorMessage}'s "save" copy, so a failed removal never reads as a failed
 *  save (Terra audit MEDIUM finding, 2026-08-19: `removeToken` used to await its API call with no
 *  error handling at all, so a rejected call produced no visible change). */
export function accessTokenRemoveErrorMessage({ error }: { locale: string; error: string }, _options = {}): string {
  return interpolate({ template: "Couldn't remove this token: {error}", vars: { error } });
}

/** A failed "Make default" — same action-specific reasoning as {@link accessTokenRemoveErrorMessage}. */
export function accessTokenMakeDefaultErrorMessage({ error }: { locale: string; error: string }, _options = {}): string {
  return interpolate({ template: "Couldn't make this token the default: {error}", vars: { error } });
}

/** A duplicate-name rejection — this page's own case, since neither origin store's dictionary has a
 *  template naming a PROVIDER + a NAME the way this page's uniqueness check does (`rules.ts`'s
 *  `accessTokenNameTaken`). */
export function accessTokenDuplicateNameMessage({ name, provider }: { locale: string; name: string; provider: string }, _options = {}): string {
  return interpolate({ template: 'A token named "{name}" already exists for {provider}.', vars: { name, provider } });
}

/** The Remove confirm dialog's three pieces of copy (`rules.ts`'s own "Remove from {productName}, never
 *  Revoke" load-bearing constraint — `development/todos.md:1208`) — kept as templates rather than
 *  built from `t()` fragments plus raw JSX spans, since the load-bearing FACT here (removing here
 *  does not revoke there) is exactly the kind of sentence that must not fragment across a
 *  flat-dictionary boundary and risk a future translator reordering it into something that drops or
 *  inverts the claim. */
const REMOVE_DIALOG_TITLE_TEMPLATE: Record<string, string> = {
  en: 'Remove "{name}" from {productName}?',
  es: '¿Eliminar "{name}" de {productName}?',
  de: '„{name}“ aus {productName} entfernen?',
  fr: 'Supprimer « {name} » de {productName} ?',
  it: 'Rimuovere "{name}" da {productName}?',
  "pt-BR": 'Remover "{name}" do {productName}?',
  pl: 'Usunąć „{name}” z {productName}?',
  hu: 'Eltávolítja a(z) „{name}” elemet a(z) {productName} alkalmazásból?',
  tr: '"{name}" {productName} uygulamasından kaldırılsın mı?',
  ru: 'Удалить «{name}» из {productName}?',
  uk: 'Видалити «{name}» з {productName}?',
  id: 'Hapus "{name}" dari {productName}?',
  ar: 'هل تريد إزالة "{name}" من {productName}؟',
  fa: '«{name}» از {productName} حذف شود؟',
  hi: 'क्या "{name}" को {productName} से हटाएँ?',
  bn: '"{name}" কি {productName} থেকে সরাবেন?',
  ur: 'کیا "{name}" کو {productName} سے ہٹائیں؟',
  ja: '「{name}」を {productName} から削除しますか？',
  ko: '{productName}에서 "{name}"을(를) 삭제하시겠습니까?',
  th: 'นำ "{name}" ออกจาก {productName} หรือไม่?',
  "zh-CN": '要从 {productName} 中移除“{name}”吗？',
  "zh-TW": '要從 {productName} 中移除「{name}」嗎？',
};

/** Two placeholders, not one: `{credentialLabel}` (what the saved row is FOR — `AccessTokenProviderInfo.label`,
 *  e.g. "GitHub Pages") and `{vendor}` (who actually issues/revokes it — `AccessTokenProviderInfo.vendorLabel`,
 *  e.g. "GitHub"). Collapsing both into one `{provider}` placeholder was the owner-reported bug: this
 *  sentence told an operator to revoke "on GitHub Pages", which has no revoke console of its own. See
 *  `rules.ts`'s `AccessTokenProviderInfo.vendorLabel` doc for the full reasoning. */
const REMOVE_DIALOG_BODY_TEMPLATE: Record<string, string> = {
  en: "This deletes {productName}'s saved copy of this {credentialLabel} token. It does NOT revoke the token on {vendor} — it stays valid there until you revoke it yourself.",
  es: "Esto elimina la copia de este token de {credentialLabel} guardada en {productName}. NO revoca el token en {vendor}: seguirá siendo válido allí hasta que lo revoques tú.",
  de: "Dadurch wird die in {productName} gespeicherte Kopie dieses {credentialLabel}-Tokens gelöscht. Das Token wird bei {vendor} NICHT widerrufen – es bleibt dort gültig, bis Sie es selbst widerrufen.",
  fr: "Cela supprime la copie de ce jeton {credentialLabel} enregistrée dans {productName}. Le jeton n'est PAS révoqué sur {vendor} : il y reste valide jusqu'à ce que vous le révoquiez vous-même.",
  it: "Questa operazione elimina la copia di questo token {credentialLabel} salvata in {productName}. NON revoca il token su {vendor}: rimane valido finché non lo revochi tu.",
  "pt-BR": "Isso exclui a cópia deste token de {credentialLabel} salva no {productName}. NÃO revoga o token no {vendor} — ele continua válido lá até você revogá-lo.",
  pl: "Spowoduje to usunięcie kopii tego tokenu {credentialLabel} zapisanej w {productName}. NIE unieważni to tokenu w {vendor} — pozostanie tam ważny, dopóki samodzielnie go nie unieważnisz.",
  hu: "Ez törli a(z) {credentialLabel} token {productName} alkalmazásban mentett példányát. NEM vonja vissza a tokent a(z) {vendor} szolgáltatásban — ott érvényes marad, amíg Ön vissza nem vonja.",
  tr: "Bu işlem, bu {credentialLabel} belirtecinin {productName} uygulamasında kayıtlı kopyasını siler. {vendor} üzerindeki belirteci İPTAL ETMEZ — siz iptal edene kadar orada geçerli kalır.",
  ru: "Это удалит сохранённую в {productName} копию этого токена {credentialLabel}. Токен на {vendor} НЕ будет отозван — он останется там действительным, пока вы не отзовёте его самостоятельно.",
  uk: "Це видалить збережену в {productName} копію цього токена {credentialLabel}. Токен на {vendor} НЕ буде відкликано — він залишиться там дійсним, доки ви не відкличете його самостійно.",
  id: "Ini menghapus salinan token {credentialLabel} ini yang tersimpan di {productName}. Ini TIDAK mencabut token di {vendor} — token tetap berlaku di sana sampai Anda mencabutnya sendiri.",
  ar: "سيؤدي هذا إلى حذف نسخة رمز {credentialLabel} هذا المحفوظة في {productName}. لن يؤدي ذلك إلى إلغاء الرمز لدى {vendor} — سيظل صالحًا هناك حتى تلغيه بنفسك.",
  fa: "این کار نسخهٔ ذخیره‌شدهٔ این توکن {credentialLabel} در {productName} را حذف می‌کند. توکن را در {vendor} باطل نمی‌کند — تا زمانی که خودتان آن را باطل نکنید، در آنجا معتبر می‌ماند.",
  hi: "इससे {productName} में सहेजी गई इस {credentialLabel} टोकन की कॉपी हट जाएगी। इससे {vendor} पर टोकन रद्द नहीं होता — वह वहाँ तब तक मान्य रहता है जब तक आप खुद उसे रद्द नहीं करते।",
  bn: "এটি {productName}-এ সংরক্ষিত এই {credentialLabel} টোকেনের কপি মুছে ফেলবে। এটি {vendor}-এ টোকেনটি বাতিল করে না — আপনি নিজে বাতিল না করা পর্যন্ত সেটি সেখানে বৈধ থাকবে।",
  ur: "اس سے {productName} میں محفوظ اس {credentialLabel} ٹوکن کی کاپی حذف ہو جائے گی۔ اس سے {vendor} پر ٹوکن منسوخ نہیں ہوتا — وہ وہاں تب تک کارآمد رہے گا جب تک آپ خود اسے منسوخ نہ کریں۔",
  ja: "{productName} に保存されたこの {credentialLabel} トークンのコピーを削除します。{vendor} 上のトークンは失効しません。自分で失効させるまで、引き続き有効です。",
  ko: "{productName}에 저장된 이 {credentialLabel} 토큰의 사본을 삭제합니다. {vendor}의 토큰은 해지되지 않으며, 직접 해지할 때까지 유효합니다.",
  th: "การดำเนินการนี้จะลบสำเนาของโทเค็น {credentialLabel} นี้ที่บันทึกไว้ใน {productName} แต่ไม่ได้เพิกถอนโทเค็นบน {vendor} — โทเค็นจะยังคงใช้ได้ที่นั่นจนกว่าคุณจะเพิกถอนด้วยตนเอง",
  "zh-CN": "这会删除 {productName} 中保存的此 {credentialLabel} 令牌副本，但不会撤销 {vendor} 上的令牌——在你自行撤销之前，该令牌在那里仍然有效。",
  "zh-TW": "這會刪除 {productName} 中儲存的此 {credentialLabel} 權杖副本，但不會撤銷 {vendor} 上的權杖——在你自行撤銷之前，該權杖在那裡仍然有效。",
};

/** `external-mcp`'s Remove body — the shared {@link removeDialogBody} does not fit: there is no
 *  vendor console to revoke on, and what is lost (a sealed OAuth secret the read API never returns)
 *  cannot be restored. This sentence guards an unrecoverable delete, so every supported locale
 *  needs its own translation. */
const REMOVE_DIALOG_EXTERNAL_MCP_BODY: Record<string, string> = {
  en: "This deletes the server and its saved credentials. It can't be undone — you'd have to set it up again, and sign in again if it uses OAuth.",
  es: "Esto elimina el servidor y sus credenciales guardadas. No se puede deshacer: tendrías que configurarlo de nuevo y volver a iniciar sesión si usa OAuth.",
  id: "Ini menghapus server dan kredensial tersimpannya. Tindakan ini tidak dapat dibatalkan — Anda harus menyiapkannya lagi, dan masuk lagi jika menggunakan OAuth.",
  de: "Dadurch werden der Server und seine gespeicherten Zugangsdaten gelöscht. Das lässt sich nicht rückgängig machen – Sie müssten ihn neu einrichten und sich erneut anmelden, falls er OAuth verwendet.",
  "zh-CN": "这会删除该服务器及其已保存的凭据。此操作无法撤销——你需要重新设置它；如果它使用 OAuth，还需要重新登录。",
  "zh-TW": "這會刪除該伺服器及其已儲存的憑證。此操作無法復原——你需要重新設定它；如果它使用 OAuth，還需要重新登入。",
  "pt-BR": "Isso exclui o servidor e as credenciais salvas dele. Não é possível desfazer — você teria que configurá-lo de novo e entrar novamente se ele usar OAuth.",
  ru: "Это удалит сервер и его сохранённые учётные данные. Отменить это нельзя — придётся настроить его заново и снова войти, если он использует OAuth.",
  fa: "این کار سرور و اطلاعات ورود ذخیره‌شده‌اش را حذف می‌کند. قابل بازگشت نیست — باید دوباره آن را راه‌اندازی کنید و اگر از OAuth استفاده می‌کند، دوباره وارد شوید.",
  ar: "سيؤدي هذا إلى حذف الخادم وبيانات الاعتماد المحفوظة الخاصة به. لا يمكن التراجع عن ذلك — سيتعين عليك إعداده من جديد، وتسجيل الدخول مرة أخرى إذا كان يستخدم OAuth.",
  ja: "サーバーと保存済みの認証情報を削除します。元に戻せません。再度使うにはセットアップし直す必要があり、OAuth を使う場合はもう一度サインインが必要です。",
  ko: "서버와 저장된 자격 증명이 삭제됩니다. 되돌릴 수 없습니다. 다시 사용하려면 새로 설정해야 하며, OAuth를 사용하는 경우 다시 로그인해야 합니다.",
  pl: "Spowoduje to usunięcie serwera i jego zapisanych danych uwierzytelniających. Tej operacji nie można cofnąć — trzeba będzie skonfigurować go od nowa i zalogować się ponownie, jeśli używa OAuth.",
  hu: "Ez törli a szervert és a mentett hitelesítő adatait. Nem vonható vissza — újra be kellene állítani, és ha OAuth-ot használ, újra be kellene jelentkezni.",
  fr: "Cela supprime le serveur et ses identifiants enregistrés. Cette action est irréversible : vous devriez le reconfigurer, et vous reconnecter s'il utilise OAuth.",
  uk: "Це видалить сервер і його збережені облікові дані. Скасувати це неможливо — доведеться налаштувати його заново й знову увійти, якщо він використовує OAuth.",
  tr: "Bu işlem sunucuyu ve kayıtlı kimlik bilgilerini siler. Geri alınamaz — yeniden kurmanız ve OAuth kullanıyorsa yeniden oturum açmanız gerekir.",
  th: "การดำเนินการนี้จะลบเซิร์ฟเวอร์และข้อมูลรับรองที่บันทึกไว้ ไม่สามารถเลิกทำได้ — คุณจะต้องตั้งค่าใหม่ และลงชื่อเข้าใช้อีกครั้งหากใช้ OAuth",
  it: "Questa operazione elimina il server e le relative credenziali salvate. Non è reversibile: dovresti configurarlo di nuovo e accedere di nuovo se usa OAuth.",
  hi: "इससे सर्वर और उसके सहेजे गए क्रेडेंशियल हट जाएंगे। इसे पूर्ववत नहीं किया जा सकता — आपको इसे फिर से सेट अप करना होगा, और यदि यह OAuth का उपयोग करता है तो फिर से साइन इन करना होगा।",
  ur: "اس سے سرور اور اس کی محفوظ کردہ اسناد حذف ہو جائیں گی۔ اسے واپس نہیں لیا جا سکتا — آپ کو اسے دوبارہ سیٹ اپ کرنا ہوگا، اور اگر یہ OAuth استعمال کرتا ہے تو دوبارہ سائن ان کرنا ہوگا۔",
  bn: "এটি সার্ভার এবং এর সংরক্ষিত ক্রেডেনশিয়াল মুছে ফেলবে। এটি পূর্বাবস্থায় ফেরানো যাবে না — আপনাকে এটি আবার সেট আপ করতে হবে, এবং OAuth ব্যবহার করলে আবার সাইন ইন করতে হবে।",
};

const REMOVE_LAST_ROW_NOTE_TEMPLATE: Record<string, string> = {
  "en": "This is the only saved {provider} token — after removing it, nothing here will be marked as connected.",
  "es": "Este es el único token de {provider} guardado. Al quitarlo, nada aquí aparecerá como conectado.",
  "de": "Dies ist das einzige gespeicherte {provider}-Token. Nach dem Entfernen wird hier nichts mehr als verbunden angezeigt.",
  "fr": "C'est le seul jeton {provider} enregistré : après sa suppression, rien ici ne sera marqué comme connecté.",
  "it": "Questo è l'unico token {provider} salvato: dopo averlo rimosso, qui nulla risulterà connesso.",
  "pt-BR": "Este é o único token {provider} salvo. Depois de removê-lo, nada aqui aparecerá como conectado.",
  "pl": "To jedyny zapisany token {provider}. Po jego usunięciu nic tutaj nie będzie oznaczone jako połączone.",
  "hu": "Ez az egyetlen mentett {provider}-token. Az eltávolítása után itt semmi sem lesz csatlakoztatottként megjelölve.",
  "tr": "Bu, kayıtlı tek {provider} belirteci. Kaldırdığınızda burada hiçbir şey bağlı olarak işaretlenmeyecek.",
  "ru": "Это единственный сохранённый токен {provider}. После его удаления здесь ничего не будет отмечено как подключённое.",
  "uk": "Це єдиний збережений токен {provider}. Після його видалення тут ніщо не буде позначено як підключене.",
  "id": "Ini satu-satunya token {provider} yang tersimpan. Setelah dihapus, tidak ada yang ditandai sebagai terhubung di sini.",
  "ar": "هذا هو رمز {provider} الوحيد المحفوظ. بعد إزالته لن يظهر هنا أي شيء على أنه متصل.",
  "fa": "این تنها توکن ذخیره‌شدهٔ {provider} است. پس از حذف آن، اینجا هیچ موردی به‌عنوان متصل نشان داده نمی‌شود.",
  "hi": "यह {provider} का इकलौता सहेजा गया टोकन है। इसे हटाने के बाद यहाँ कुछ भी कनेक्टेड के रूप में नहीं दिखेगा।",
  "bn": "এটিই সংরক্ষিত একমাত্র {provider} টোকেন। এটি সরালে এখানে কিছুই সংযুক্ত হিসেবে দেখানো হবে না।",
  "ur": "یہ {provider} کا واحد محفوظ ٹوکن ہے۔ اسے ہٹانے کے بعد یہاں کچھ بھی منسلک کے طور پر نشان زد نہیں ہوگا۔",
  "ja": "保存されている {provider} のトークンはこれだけです。削除すると、ここには接続済みと表示されるものがなくなります。",
  "ko": "저장된 {provider} 토큰은 이것뿐입니다. 제거하면 여기에는 연결됨으로 표시되는 항목이 없습니다.",
  "th": "นี่คือโทเค็น {provider} เพียงรายการเดียวที่บันทึกไว้ หลังจากลบแล้ว จะไม่มีรายการใดในนี้ถูกระบุว่าเชื่อมต่ออยู่",
  "zh-CN": "这是唯一保存的 {provider} 令牌——移除后，这里将不会有任何项目标记为已连接。",
  "zh-TW": "這是唯一儲存的 {provider} 權杖，移除後這裡不會有任何項目標示為已連線。",
};

export function removeDialogLastRowNote({ locale, provider }: { locale: string; provider: string }, _options = {}): string {
  return interpolate({ template: localeEntry({ table: REMOVE_LAST_ROW_NOTE_TEMPLATE, locale }), vars: { provider } });
}

/** site key tab's load-error banner — same `{error}`-interpolated shape as
 *  {@link accessTokensLoadErrorMessage}. */
const SITE_KEY_LOAD_ERROR_TEMPLATE: Record<string, string> = {
  "en": "Couldn't load the site key's status: {error}",
  "es": "No se pudo cargar el estado de la clave del sitio: {error}",
  "de": "Der Status des Website-Schlüssels konnte nicht geladen werden: {error}",
  "fr": "Impossible de charger l'état de la clé du site : {error}",
  "it": "Impossibile caricare lo stato della chiave del sito: {error}",
  "pt-BR": "Não foi possível carregar o estado da chave do site: {error}",
  "pl": "Nie udało się wczytać stanu klucza witryny: {error}",
  "hu": "Nem sikerült betölteni a webhelykulcs állapotát: {error}",
  "tr": "Site anahtarının durumu yüklenemedi: {error}",
  "ru": "Не удалось загрузить состояние ключа сайта: {error}",
  "uk": "Не вдалося завантажити стан ключа сайту: {error}",
  "id": "Tidak dapat memuat status kunci situs: {error}",
  "ar": "تعذر تحميل حالة مفتاح الموقع: {error}",
  "fa": "وضعیت کلید سایت بارگیری نشد: {error}",
  "hi": "साइट कुंजी की स्थिति लोड नहीं हो सकी: {error}",
  "bn": "সাইট কী-এর অবস্থা লোড করা যায়নি: {error}",
  "ur": "سائٹ کی کلید کی حالت لوڈ نہیں ہو سکی: {error}",
  "ja": "サイトキーの状態を読み込めませんでした: {error}",
  "ko": "사이트 키 상태를 불러올 수 없습니다: {error}",
  "th": "โหลดสถานะคีย์เว็บไซต์ไม่ได้: {error}",
  "zh-CN": "无法加载站点密钥状态：{error}",
  "zh-TW": "無法載入網站金鑰狀態：{error}",
};
export function siteKeyLoadErrorMessage({ locale, error }: { locale: string; error: string }, _options = {}): string {
  return interpolate({ template: localeEntry({ table: SITE_KEY_LOAD_ERROR_TEMPLATE, locale }), vars: { error } });
}

/** site key tab's generic generate-error banner — used only for a `"generic"` failure; a known
 *  409 (`KEY_DEPENDENT_DATA`/`KEY_MISMATCH`/`KEY_INVALID`/`SITE_META_UNREADABLE`/`ALREADY_EXISTS`)
 *  is shown with its own words in `SiteKeyTab.tsx`, not wrapped in this template. */
const SITE_KEY_GENERATE_ERROR_TEMPLATE: Record<string, string> = {
  "en": "Couldn't generate a site key: {error}",
  "es": "No se pudo generar una clave del sitio: {error}",
  "de": "Ein Website-Schlüssel konnte nicht erzeugt werden: {error}",
  "fr": "Impossible de générer une clé du site : {error}",
  "it": "Impossibile generare una chiave del sito: {error}",
  "pt-BR": "Não foi possível gerar uma chave do site: {error}",
  "pl": "Nie udało się wygenerować klucza witryny: {error}",
  "hu": "Nem sikerült webhelykulcsot létrehozni: {error}",
  "tr": "Site anahtarı oluşturulamadı: {error}",
  "ru": "Не удалось создать ключ сайта: {error}",
  "uk": "Не вдалося створити ключ сайту: {error}",
  "id": "Tidak dapat membuat kunci situs: {error}",
  "ar": "تعذر إنشاء مفتاح الموقع: {error}",
  "fa": "کلید سایت ایجاد نشد: {error}",
  "hi": "साइट कुंजी बनाई नहीं जा सकी: {error}",
  "bn": "সাইট কী তৈরি করা যায়নি: {error}",
  "ur": "سائٹ کی کلید بنائی نہیں جا سکی: {error}",
  "ja": "サイトキーを生成できませんでした: {error}",
  "ko": "사이트 키를 생성할 수 없습니다: {error}",
  "th": "สร้างคีย์เว็บไซต์ไม่ได้: {error}",
  "zh-CN": "无法生成站点密钥：{error}",
  "zh-TW": "無法產生網站金鑰：{error}",
};
export function siteKeyGenerateErrorMessage({ locale, error }: { locale: string; error: string }, _options = {}): string {
  return interpolate({ template: localeEntry({ table: SITE_KEY_GENERATE_ERROR_TEMPLATE, locale }), vars: { error } });
}

/** site key tab's reveal-error banner — same `{error}`-interpolated shape. Unlike generate,
 *  reveal has no known-marker cases to special-case (a reveal either works or fails outright), so
 *  this is the only error template that call site needs. */
const SITE_KEY_REVEAL_ERROR_TEMPLATE: Record<string, string> = {
  "en": "Couldn't reveal the site key: {error}",
  "es": "No se pudo revelar la clave del sitio: {error}",
  "de": "Der Website-Schlüssel konnte nicht angezeigt werden: {error}",
  "fr": "Impossible de révéler la clé du site : {error}",
  "it": "Impossibile mostrare la chiave del sito: {error}",
  "pt-BR": "Não foi possível revelar a chave do site: {error}",
  "pl": "Nie udało się ujawnić klucza witryny: {error}",
  "hu": "Nem sikerült megjeleníteni a webhelykulcsot: {error}",
  "tr": "Site anahtarı gösterilemedi: {error}",
  "ru": "Не удалось показать ключ сайта: {error}",
  "uk": "Не вдалося показати ключ сайту: {error}",
  "id": "Tidak dapat menampilkan kunci situs: {error}",
  "ar": "تعذر إظهار مفتاح الموقع: {error}",
  "fa": "کلید سایت نمایش داده نشد: {error}",
  "hi": "साइट कुंजी दिखाई नहीं जा सकी: {error}",
  "bn": "সাইট কী দেখানো যায়নি: {error}",
  "ur": "سائٹ کی کلید دکھائی نہیں جا سکی: {error}",
  "ja": "サイトキーを表示できませんでした: {error}",
  "ko": "사이트 키를 표시할 수 없습니다: {error}",
  "th": "แสดงคีย์เว็บไซต์ไม่ได้: {error}",
  "zh-CN": "无法显示站点密钥：{error}",
  "zh-TW": "無法顯示網站金鑰：{error}",
};
export function siteKeyRevealErrorMessage({ locale, error }: { locale: string; error: string }, _options = {}): string {
  return interpolate({ template: localeEntry({ table: SITE_KEY_REVEAL_ERROR_TEMPLATE, locale }), vars: { error } });
}
