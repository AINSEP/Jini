import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";
import { DATABASE_ES_ID_DE_ZH_CN_ZH_TW_PT_BR } from "./database-i18n/database-es-id-de-zh-cn-zh-tw-pt-br.js";
import { DATABASE_RU_FA_AR_JA_KO_PL } from "./database-i18n/database-ru-fa-ar-ja-ko-pl.js";
import { DATABASE_HU_FR_UK_TR_TH_IT_HI_UR_BN } from "./database-i18n/database-hu-fr-uk-tr-th-it-hi-ur-bn.js";
import type { ReactNode } from "react";

import { createDictionaryTranslator, localeEntry, splitOnPlaceholders } from '@jini-ai/core/text';
/**
 * @file Spanish translation for the Database screen (`/admin/database`) — filter bar, table
 * headers, section headings, button/status labels, and the migrate-forward ceremony copy.
 *
 * DRIFT-WARNING KEYS: the ten `resolveSchemaStateWarning` strings appear in every locale below.
 * They are safety-critical copy about data integrity, so they must not fall back to English for a
 * locale the admin already supports.
 *
 * Same "resolve outside React context" shape the admin navigation dictionary and the Settings
 * dialog's own `const t` use: a plain lookup fed by the locale this page reads from the host's
 * language setting, not an ambient `I18nProvider` (there is none outside the Settings dialog's own
 * subtree).
 */

const DATABASE_DICT: Record<string, Record<string, string>> = {
  ...DATABASE_ES_ID_DE_ZH_CN_ZH_TW_PT_BR,
  ...DATABASE_RU_FA_AR_JA_KO_PL,
  ...DATABASE_HU_FR_UK_TR_TH_IT_HI_UR_BN,
};

export const t = createDictionaryTranslator({ featureDictionary: DATABASE_DICT }, { commonDictionary: ADMIN_COMMON_I18N });

/** Keep each translated sentence whole; the plan ID is rendered as escaped inline code. */
const PLAN_READY_MESSAGES: Record<string, string> = {
  en: "Plan ready (plan {planId}). Confirming issues a one-time execution token — nothing is migrated yet.",
  es: "Plan listo (plan {planId}). Confirmarlo emite un token de ejecución de un solo uso: nada se ha migrado todavía.",
  id: "Rencana siap (rencana {planId}). Konfirmasi akan menerbitkan token eksekusi sekali pakai — belum ada yang dimigrasikan.",
  de: "Plan bereit (Plan {planId}). Die Bestätigung stellt ein einmaliges Ausführungstoken aus — es wurde noch nichts migriert.",
  "zh-CN": "计划已就绪(计划 {planId})。确认将签发一次性执行令牌 — 目前尚未进行任何迁移。",
  "zh-TW": "計畫已就緒(計畫 {planId})。確認會核發一次性執行權杖 — 目前尚未進行任何遷移。",
  "pt-BR": "Plano pronto (plano {planId}). Confirmar emite um token de execução único — nada foi migrado ainda.",
  ru: "План готов (план {planId}). Подтверждение выдаёт одноразовый токен выполнения — пока ничего не мигрировано.",
  fa: "طرح آماده است (طرح {planId}). تأیید یک نشانه اجرای یک‌بارمصرف صادر می‌کند — هنوز چیزی مهاجرت نکرده است.",
  ar: "الخطة جاهزة (الخطة {planId}). يؤدي التأكيد إلى إصدار رمز تنفيذ لمرة واحدة — لم يتم ترحيل أي شيء بعد.",
  ja: "プランの準備ができました(プラン {planId})。確認すると1回限りの実行トークンが発行されます — まだ何も移行されていません。",
  ko: "계획이 준비되었습니다(계획 {planId}). 확인하면 일회용 실행 토큰이 발급됩니다 — 아직 아무것도 마이그레이션되지 않았습니다.",
  pl: "Plan gotowy (plan {planId}). Potwierdzenie wydaje jednorazowy token wykonania — nic nie zostało jeszcze zmigrowane.",
  hu: "A terv kész (terv {planId}). A megerősítés egyszeri végrehajtási tokent állít ki — még semmi sem lett migrálva.",
  fr: "Plan prêt (plan {planId}). La confirmation émet un jeton d'exécution à usage unique — rien n'est encore migré.",
  uk: "План готовий (план {planId}). Підтвердження видає одноразовий токен виконання — поки що нічого не мігровано.",
  tr: "Plan hazır (plan {planId}). Onaylamak tek kullanımlık bir yürütme jetonu verir — henüz hiçbir şey taşınmadı.",
  th: "แผนพร้อมแล้ว (แผน {planId}) การยืนยันจะออกโทเคนการดำเนินการแบบใช้ครั้งเดียว — ยังไม่มีการย้ายข้อมูลใดๆ",
  it: "Piano pronto (piano {planId}). La conferma emette un token di esecuzione monouso — non è stato ancora migrato nulla.",
  hi: "योजना तैयार है (योजना {planId})। पुष्टि करने पर एक बार उपयोग होने वाला निष्पादन टोकन जारी होता है — अभी तक कुछ भी माइग्रेट नहीं हुआ है।",
  ur: "منصوبہ تیار ہے (منصوبہ {planId})۔ تصدیق کرنے پر ایک بار استعمال ہونے والا ایگزیکیوشن ٹوکن جاری ہوتا ہے — ابھی تک کچھ بھی مائیگریٹ نہیں ہوا۔",
  bn: "পরিকল্পনা প্রস্তুত (পরিকল্পনা {planId})। নিশ্চিত করলে একবার ব্যবহারযোগ্য এক্সিকিউশন টোকেন ইস্যু হয় — এখনও কিছুই মাইগ্রেট করা হয়নি।",
};

export function planReadyMessage({ locale, planId }: { locale: string; planId: string }, _options = {}): ReactNode {
  const [before, after] = splitOnPlaceholders({ template: localeEntry({ table: PLAN_READY_MESSAGES, locale }), tokens: ["{planId}"] });
  return (
    <>
      {before}
      <code>{planId}</code>
      {after}
    </>
  );
}
