import { interpolate, localeEntry } from "@jini-ai/core/text";

export const CREDENTIAL_STATUS_UNCONFIRMED = "Could not confirm the credential status. Refresh the page and try again.";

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
