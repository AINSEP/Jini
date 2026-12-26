/** Confirmation cards use the same operator locale codes as the admin language selector. */
export const APPROVAL_COPY = {
  en: ['Confirm action?', 'Confirm', 'Cancel', 'Tool', 'Input'],
  es: ['¿Confirmar acción?', 'Confirmar', 'Cancelar', 'Herramienta', 'Entrada'],
  id: ['Konfirmasi tindakan?', 'Konfirmasi', 'Batal', 'Alat', 'Masukan'],
  de: ['Aktion bestätigen?', 'Bestätigen', 'Abbrechen', 'Werkzeug', 'Eingabe'],
  'zh-CN': ['确认操作？', '确认', '取消', '工具', '输入'],
  'zh-TW': ['確認操作？', '確認', '取消', '工具', '輸入'],
  'pt-BR': ['Confirmar ação?', 'Confirmar', 'Cancelar', 'Ferramenta', 'Entrada'],
  ru: ['Подтвердить действие?', 'Подтвердить', 'Отмена', 'Инструмент', 'Ввод'],
  fa: ['عملیات را تأیید می‌کنید؟', 'تأیید', 'لغو', 'ابزار', 'ورودی'],
  ar: ['تأكيد الإجراء؟', 'تأكيد', 'إلغاء', 'الأداة', 'المدخلات'],
  ja: ['操作を確認しますか？', '確認', 'キャンセル', 'ツール', '入力'],
  ko: ['작업을 확인하시겠습니까?', '확인', '취소', '도구', '입력'],
  pl: ['Potwierdzić działanie?', 'Potwierdź', 'Anuluj', 'Narzędzie', 'Dane wejściowe'],
  hu: ['Megerősíti a műveletet?', 'Megerősítés', 'Mégse', 'Eszköz', 'Bemenet'],
  fr: ['Confirmer l’action ?', 'Confirmer', 'Annuler', 'Outil', 'Entrée'],
  uk: ['Підтвердити дію?', 'Підтвердити', 'Скасувати', 'Інструмент', 'Вхідні дані'],
  tr: ['İşlem onaylansın mı?', 'Onayla', 'İptal', 'Araç', 'Girdi'],
  th: ['ยืนยันการดำเนินการหรือไม่?', 'ยืนยัน', 'ยกเลิก', 'เครื่องมือ', 'ข้อมูลเข้า'],
  it: ['Confermare l’azione?', 'Conferma', 'Annulla', 'Strumento', 'Dati in ingresso'],
  hi: ['कार्रवाई की पुष्टि करें?', 'पुष्टि करें', 'रद्द करें', 'टूल', 'इनपुट'],
  ur: ['کارروائی کی تصدیق کریں؟', 'تصدیق کریں', 'منسوخ کریں', 'ٹول', 'ان پٹ'],
  bn: ['কাজটি নিশ্চিত করবেন?', 'নিশ্চিত করুন', 'বাতিল করুন', 'টুল', 'ইনপুট'],
} as const;
const KEYS: readonly string[] = ['Confirm action?', 'Confirm', 'Cancel', 'Tool', 'Input'];
const TARGET_FOLDER_COPY = {
  en: 'Target folder', es: 'Carpeta de destino', id: 'Folder tujuan', de: 'Zielordner',
  'zh-CN': '目标文件夹', 'zh-TW': '目標資料夾', 'pt-BR': 'Pasta de destino', ru: 'Целевая папка',
  fa: 'پوشه مقصد', ar: 'المجلد الهدف', ja: '保存先フォルダー', ko: '대상 폴더', pl: 'Folder docelowy',
  hu: 'Célmappa', fr: 'Dossier de destination', uk: 'Цільова папка', tr: 'Hedef klasör',
  th: 'โฟลเดอร์ปลายทาง', it: 'Cartella di destinazione', hi: 'लक्ष्य फ़ोल्डर', ur: 'منزل کا فولڈر', bn: 'গন্তব্য ফোল্ডার',
} as const satisfies Record<keyof typeof APPROVAL_COPY, string>;
const HOST_COPY = {
  en: 'Host', es: 'Servidor', id: 'Penyedia hos', de: 'Server',
  'zh-CN': '托管平台', 'zh-TW': '託管平台', 'pt-BR': 'Servidor', ru: 'Хостинг',
  fa: 'میزبان', ar: 'المضيف', ja: 'ホスト', ko: '호스트',
  pl: 'Serwer', hu: 'Kiszolgáló', fr: 'Hébergeur', uk: 'Хостинг',
  tr: 'Sunucu', th: 'โฮสต์', it: 'Server', hi: 'होस्ट',
  ur: 'میزبان', bn: 'হোস্ট',
} as const satisfies Record<keyof typeof APPROVAL_COPY, string>;
const REPOSITORY_COPY = {
  en: 'Repository', es: 'Repositorio', id: 'Repositori', de: 'Codearchiv',
  'zh-CN': '代码仓库', 'zh-TW': '程式碼儲存庫', 'pt-BR': 'Repositório', ru: 'Репозиторий',
  fa: 'مخزن', ar: 'المستودع', ja: 'リポジトリ', ko: '저장소',
  pl: 'Repozytorium', hu: 'Tároló', fr: 'Dépôt', uk: 'Репозиторій',
  tr: 'Depo', th: 'ที่เก็บโค้ด', it: 'Archivio', hi: 'रिपॉज़िटरी',
  ur: 'ریپوزٹری', bn: 'রিপোজিটরি',
} as const satisfies Record<keyof typeof APPROVAL_COPY, string>;
const PROJECT_NAME_COPY = {
  en: 'Project name', es: 'Nombre del proyecto', id: 'Nama proyek', de: 'Projektname',
  'zh-CN': '项目名称', 'zh-TW': '專案名稱', 'pt-BR': 'Nome do projeto', ru: 'Название проекта',
  fa: 'نام پروژه', ar: 'اسم المشروع', ja: 'プロジェクト名', ko: '프로젝트 이름',
  pl: 'Nazwa projektu', hu: 'Projekt neve', fr: 'Nom du projet', uk: 'Назва проєкту',
  tr: 'Proje adı', th: 'ชื่อโครงการ', it: 'Nome del progetto', hi: 'परियोजना का नाम',
  ur: 'منصوبے کا نام', bn: 'প্রকল্পের নাম',
} as const satisfies Record<keyof typeof APPROVAL_COPY, string>;
const SAVED_CONNECTION_COPY = {
  en: 'Saved connection', es: 'Conexión guardada', id: 'Koneksi tersimpan', de: 'Gespeicherte Verbindung',
  'zh-CN': '已保存的连接', 'zh-TW': '已儲存的連線', 'pt-BR': 'Conexão salva', ru: 'Сохранённое подключение',
  fa: 'اتصال ذخیره\u200cشده', ar: 'الاتصال المحفوظ', ja: '保存済みの接続', ko: '저장된 연결',
  pl: 'Zapisane połączenie', hu: 'Mentett kapcsolat', fr: 'Connexion enregistrée', uk: 'Збережене підключення',
  tr: 'Kayıtlı bağlantı', th: 'การเชื่อมต่อที่บันทึกไว้', it: 'Connessione salvata', hi: 'सहेजा गया कनेक्शन',
  ur: 'محفوظ کردہ کنکشن', bn: 'সংরক্ষিত সংযোগ',
} as const satisfies Record<keyof typeof APPROVAL_COPY, string>;
const HOSTING_PROVIDER_COPY = {
  en: 'Hosting provider', es: 'Proveedor de alojamiento', id: 'Penyedia hosting', de: 'Hosting-Anbieter',
  'zh-CN': '托管服务商', 'zh-TW': '託管服務供應商', 'pt-BR': 'Provedor de hospedagem', ru: 'Хостинг-провайдер',
  fa: 'ارائه\u200cدهنده میزبانی', ar: 'مزود الاستضافة', ja: 'ホスティングプロバイダー', ko: '호스팅 제공업체',
  pl: 'Dostawca hostingu', hu: 'Tárhelyszolgáltató', fr: 'Fournisseur d’hébergement', uk: 'Хостинг-провайдер',
  tr: 'Barındırma sağlayıcısı', th: 'ผู้ให้บริการโฮสติ้ง', it: 'Fornitore di hosting', hi: 'होस्टिंग प्रदाता',
  ur: 'ہوسٹنگ فراہم کنندہ', bn: 'হোস্টিং প্রদানকারী',
} as const satisfies Record<keyof typeof APPROVAL_COPY, string>;
const SCHEMA_TITLE_COPY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'Target folder': TARGET_FOLDER_COPY,
  Host: HOST_COPY,
  Repository: REPOSITORY_COPY,
  'Project name': PROJECT_NAME_COPY,
  'Saved connection': SAVED_CONNECTION_COPY,
  'Hosting provider': HOSTING_PROVIDER_COPY,
};
/** Catalog copy uses exact-key lookup; unknown tool names and schema labels remain verbatim. */
const ACTION_COPY = {
  en: ['Technical name', '{action}?', 'Publish static site', 'Publish'],
  es: ['Nombre técnico', '¿{action}?', 'Publicar sitio estático', 'Publicar'],
  id: ['Nama teknis', '{action}?', 'Publikasikan situs statis', 'Publikasikan'],
  de: ['Technischer Name', '{action}?', 'Statische Website veröffentlichen', 'Veröffentlichen'],
  'zh-CN': ['技术名称', '{action}？', '发布静态网站', '发布'],
  'zh-TW': ['技術名稱', '{action}？', '發布靜態網站', '發布'],
  'pt-BR': ['Nome técnico', '{action}?', 'Publicar site estático', 'Publicar'],
  ru: ['Техническое имя', '{action}?', 'Опубликовать статический сайт', 'Опубликовать'],
  fa: ['نام فنی', '{action}؟', 'انتشار سایت ایستا', 'انتشار'],
  ar: ['الاسم التقني', '{action}؟', 'نشر موقع ثابت', 'نشر'],
  ja: ['技術名', '{action}しますか？', '静的サイトを公開', '公開'],
  ko: ['기술 이름', '{action}하시겠습니까?', '정적 사이트 게시', '게시'],
  pl: ['Nazwa techniczna', '{action}?', 'Opublikować witrynę statyczną', 'Opublikuj'],
  hu: ['Technikai név', '{action}?', 'Statikus webhely közzététele', 'Közzététel'],
  fr: ['Nom technique', '{action} ?', 'Publier le site statique', 'Publier'],
  uk: ['Технічна назва', '{action}?', 'Опублікувати статичний сайт', 'Опублікувати'],
  tr: ['Teknik ad', '{action}?', 'Statik siteyi yayınla', 'Yayınla'],
  th: ['ชื่อทางเทคนิค', '{action}หรือไม่?', 'เผยแพร่เว็บไซต์แบบคงที่', 'เผยแพร่'],
  it: ['Nome tecnico', '{action}?', 'Pubblicare il sito statico', 'Pubblica'],
  hi: ['तकनीकी नाम', '{action} की पुष्टि करें?', 'स्थिर साइट प्रकाशित करें', 'प्रकाशित करें'],
  ur: ['تکنیکی نام', '{action} کی تصدیق کریں؟', 'جامد سائٹ شائع کریں', 'شائع کریں'],
  bn: ['প্রযুক্তিগত নাম', '{action} নিশ্চিত করবেন?', 'স্থির সাইট প্রকাশ করুন', 'প্রকাশ করুন'],
} as const satisfies Record<keyof typeof APPROVAL_COPY, readonly string[]>;

/** Routine confirmation cards (P3-T4.T): action titles, field labels and the desktop-availability note, in every approval locale. */
const ROUTINE_COPY = {
  en: ['Create routine', 'Pause routine', 'Resume routine', 'Delete routine', 'Schedule', 'Prompt', 'Agent', 'Model', 'Approval was declined.', 'Approval expired.'],
  es: ['Crear rutina', 'Pausar rutina', 'Reanudar rutina', 'Eliminar rutina', 'Programación', 'Instrucción', 'Agente', 'Modelo', 'Se rechazó la aprobación.', 'La aprobación caducó.'],
  id: ['Buat rutinitas', 'Jeda rutinitas', 'Lanjutkan rutinitas', 'Hapus rutinitas', 'Jadwal', 'Perintah', 'Agen', 'Model', 'Persetujuan ditolak.', 'Persetujuan kedaluwarsa.'],
  de: ['Routine erstellen', 'Routine pausieren', 'Routine fortsetzen', 'Routine löschen', 'Zeitplan', 'Anweisung', 'Agent', 'Modell', 'Die Genehmigung wurde abgelehnt.', 'Die Genehmigung ist abgelaufen.'],
  'zh-CN': ['创建例行任务', '暂停例行任务', '恢复例行任务', '删除例行任务', '计划', '提示词', '智能体', '模型', '审批已被拒绝。', '审批已过期。'],
  'zh-TW': ['建立例行任務', '暫停例行任務', '恢復例行任務', '刪除例行任務', '排程', '提示詞', '智慧代理', '模型', '核准已遭拒絕。', '核准已逾期。'],
  'pt-BR': ['Criar rotina', 'Pausar rotina', 'Retomar rotina', 'Excluir rotina', 'Agendamento', 'Instrução', 'Agente', 'Modelo', 'A aprovação foi recusada.', 'A aprovação expirou.'],
  ru: ['Создать рутину', 'Приостановить рутину', 'Возобновить рутину', 'Удалить рутину', 'Расписание', 'Запрос', 'Агент', 'Модель', 'В одобрении отказано.', 'Срок одобрения истёк.'],
  fa: ['ایجاد روتین', 'توقف روتین', 'ازسرگیری روتین', 'حذف روتین', 'زمان‌بندی', 'دستور', 'عامل', 'مدل', 'تأیید رد شد.', 'مهلت تأیید به پایان رسید.'],
  ar: ['إنشاء روتين', 'إيقاف الروتين مؤقتًا', 'استئناف الروتين', 'حذف الروتين', 'الجدول', 'الموجّه', 'الوكيل', 'النموذج', 'رُفضت الموافقة.', 'انتهت مهلة الموافقة.'],
  ja: ['ルーティンを作成', 'ルーティンを一時停止', 'ルーティンを再開', 'ルーティンを削除', 'スケジュール', 'プロンプト', 'エージェント', 'モデル', '承認が拒否されました。', '承認の期限が切れました。'],
  ko: ['루틴 만들기', '루틴 일시중지', '루틴 다시 시작', '루틴 삭제', '일정', '프롬프트', '에이전트', '모델', '승인이 거부되었습니다.', '승인 기한이 지났습니다.'],
  pl: ['Utwórz rutynę', 'Wstrzymaj rutynę', 'Wznów rutynę', 'Usuń rutynę', 'Harmonogram', 'Polecenie', 'Agent', 'Model', 'Odmówiono zatwierdzenia.', 'Upłynął termin zatwierdzenia.'],
  hu: ['Rutin létrehozása', 'Rutin szüneteltetése', 'Rutin folytatása', 'Rutin törlése', 'Ütemezés', 'Utasítás', 'Ügynök', 'Modell', 'A jóváhagyást elutasították.', 'A jóváhagyás határideje lejárt.'],
  fr: ['Créer la routine', 'Mettre la routine en pause', 'Reprendre la routine', 'Supprimer la routine', 'Planification', 'Instruction', 'Agent', 'Modèle', 'L’approbation a été refusée.', 'Le délai d’approbation a expiré.'],
  uk: ['Створити рутину', 'Призупинити рутину', 'Відновити рутину', 'Видалити рутину', 'Розклад', 'Запит', 'Агент', 'Модель', 'У схваленні відмовлено.', 'Строк схвалення минув.'],
  tr: ['Rutin oluştur', 'Rutini duraklat', 'Rutine devam et', 'Rutini sil', 'Zamanlama', 'İstem', 'Ajan', 'Model', 'Onay reddedildi.', 'Onay süresi doldu.'],
  th: ['สร้างรูทีน', 'หยุดรูทีนชั่วคราว', 'เริ่มรูทีนต่อ', 'ลบรูทีน', 'กำหนดเวลา', 'พรอมต์', 'เอเจนต์', 'โมเดล', 'คำขออนุมัติถูกปฏิเสธ', 'คำขออนุมัติหมดอายุ'],
  it: ['Crea routine', 'Metti in pausa la routine', 'Riprendi la routine', 'Elimina routine', 'Pianificazione', 'Istruzione', 'Agente', 'Modello', 'L’approvazione è stata rifiutata.', 'Il termine per l’approvazione è scaduto.'],
  hi: ['रूटीन बनाएँ', 'रूटीन रोकें', 'रूटीन फिर शुरू करें', 'रूटीन हटाएँ', 'शेड्यूल', 'प्रॉम्प्ट', 'एजेंट', 'मॉडल', 'अनुमोदन अस्वीकार कर दिया गया।', 'अनुमोदन की समय सीमा समाप्त हो गई।'],
  ur: ['روٹین بنائیں', 'روٹین روکیں', 'روٹین دوبارہ شروع کریں', 'روٹین حذف کریں', 'شیڈول', 'پرامپٹ', 'ایجنٹ', 'ماڈل', 'منظوری مسترد کر دی گئی۔', 'منظوری کی مدت ختم ہو گئی۔'],
  bn: ['রুটিন তৈরি করুন', 'রুটিন বিরতি দিন', 'রুটিন আবার চালু করুন', 'রুটিন মুছুন', 'সময়সূচি', 'প্রম্পট', 'এজেন্ট', 'মডেল', 'অনুমোদন প্রত্যাখ্যান করা হয়েছে।', 'অনুমোদনের সময়সীমা শেষ হয়েছে।'],
} as const satisfies Record<keyof typeof APPROVAL_COPY, readonly string[]>;

/** Text for the rows an approval card builds from tool input. `{count}` is replaced with a number. */
const INPUT_ROW_COPY = {
  en: ['Not shown above', 'Hidden value, {count} character', 'Hidden value, {count} characters', '{count} more field', '{count} more fields'],
  es: ['No se muestra arriba', 'Valor oculto, caracteres: {count}', 'Valor oculto, caracteres: {count}', 'Campos adicionales: {count}', 'Campos adicionales: {count}'],
  id: ['Tidak ditampilkan di atas', 'Nilai disembunyikan, {count} karakter', 'Nilai disembunyikan, {count} karakter', '{count} bidang lainnya', '{count} bidang lainnya'],
  de: ['Oben nicht angezeigt', 'Verborgener Wert, Zeichen: {count}', 'Verborgener Wert, Zeichen: {count}', 'Weitere Felder: {count}', 'Weitere Felder: {count}'],
  'zh-CN': ['上方未显示', '已隐藏的值，{count} 个字符', '已隐藏的值，{count} 个字符', '另有 {count} 个字段', '另有 {count} 个字段'],
  'zh-TW': ['上方未顯示', '已隱藏的值，{count} 個字元', '已隱藏的值，{count} 個字元', '另有 {count} 個欄位', '另有 {count} 個欄位'],
  'pt-BR': ['Não exibido acima', 'Valor oculto, caracteres: {count}', 'Valor oculto, caracteres: {count}', 'Campos adicionais: {count}', 'Campos adicionais: {count}'],
  ru: ['Не показано выше', 'Скрытое значение, символов: {count}', 'Скрытое значение, символов: {count}', 'Ещё полей: {count}', 'Ещё полей: {count}'],
  fa: ['در بالا نمایش داده نشده', 'مقدار پنهان، تعداد نویسه: {count}', 'مقدار پنهان، تعداد نویسه: {count}', 'فیلدهای بیشتر: {count}', 'فیلدهای بیشتر: {count}'],
  ar: ['غير معروض أعلاه', 'قيمة مخفية، عدد الأحرف: {count}', 'قيمة مخفية، عدد الأحرف: {count}', 'حقول إضافية: {count}', 'حقول إضافية: {count}'],
  ja: ['上に表示されていない項目', '非表示の値、{count} 文字', '非表示の値、{count} 文字', 'ほかに {count} 項目', 'ほかに {count} 項目'],
  ko: ['위에 표시되지 않음', '숨겨진 값, {count}자', '숨겨진 값, {count}자', '추가 필드 {count}개', '추가 필드 {count}개'],
  pl: ['Niepokazane powyżej', 'Ukryta wartość, liczba znaków: {count}', 'Ukryta wartość, liczba znaków: {count}', 'Pozostałe pola: {count}', 'Pozostałe pola: {count}'],
  hu: ['Fent nem látható', 'Rejtett érték, {count} karakter', 'Rejtett érték, {count} karakter', 'További {count} mező', 'További {count} mező'],
  fr: ['Non affiché ci-dessus', 'Valeur masquée, caractères : {count}', 'Valeur masquée, caractères : {count}', 'Champs supplémentaires : {count}', 'Champs supplémentaires : {count}'],
  uk: ['Не показано вище', 'Приховане значення, символів: {count}', 'Приховане значення, символів: {count}', 'Ще полів: {count}', 'Ще полів: {count}'],
  tr: ['Yukarıda gösterilmeyen', 'Gizli değer, {count} karakter', 'Gizli değer, {count} karakter', '{count} alan daha', '{count} alan daha'],
  th: ['ไม่ได้แสดงด้านบน', 'ค่าที่ซ่อนไว้ {count} อักขระ', 'ค่าที่ซ่อนไว้ {count} อักขระ', 'อีก {count} ฟิลด์', 'อีก {count} ฟิลด์'],
  it: ['Non mostrato sopra', 'Valore nascosto, caratteri: {count}', 'Valore nascosto, caratteri: {count}', 'Altri campi: {count}', 'Altri campi: {count}'],
  hi: ['ऊपर नहीं दिखाया गया', 'छिपा हुआ मान, वर्ण: {count}', 'छिपा हुआ मान, वर्ण: {count}', 'और फ़ील्ड: {count}', 'और फ़ील्ड: {count}'],
  ur: ['اوپر نہیں دکھایا گیا', 'پوشیدہ قدر، حروف: {count}', 'پوشیدہ قدر، حروف: {count}', 'مزید فیلڈز: {count}', 'مزید فیلڈز: {count}'],
  bn: ['উপরে দেখানো হয়নি', 'লুকানো মান, অক্ষর: {count}', 'লুকানো মান, অক্ষর: {count}', 'আরও ফিল্ড: {count}', 'আরও ফিল্ড: {count}'],
} as const satisfies Record<keyof typeof APPROVAL_COPY, readonly string[]>;

/** Translate approval chrome and registered catalog copy, falling back to English or the key.
 * @complexity O(k) time for bounded copy-key lookup, O(1) space; no effects. */
export function approvalText({ locale, key }: { locale: string; key: string }, _optional = {}): string {
  const schemaCopy = Object.hasOwn(SCHEMA_TITLE_COPY, key) ? SCHEMA_TITLE_COPY[key] : undefined;
  if (schemaCopy) return (Object.hasOwn(schemaCopy, locale) ? schemaCopy[locale] : undefined) ?? schemaCopy.en ?? key;
  return familyText({ locale, key });
}

function localeCopy(table: Readonly<Record<string, readonly string[]>> & { readonly en: readonly string[] }, locale: string): readonly string[] {
  return (Object.hasOwn(table, locale) ? table[locale] : undefined) ?? table.en;
}

/** Chrome, action, routine and input row copy share one lookup: the first family that knows the key wins, an unknown key stays verbatim. */
function familyText({ locale, key }: { locale: string; key: string }): string {
  const copy = localeCopy(APPROVAL_COPY, locale);
  const actionCopy = localeCopy(ACTION_COPY, locale);
  const routineCopy = localeCopy(ROUTINE_COPY, locale);
  const rowCopy = localeCopy(INPUT_ROW_COPY, locale);
  // One table per key family; the first family that knows the key wins, an unknown key stays verbatim.
  const families: readonly (readonly [readonly string[], readonly string[]])[] = [[copy, KEYS], [actionCopy, ACTION_COPY.en], [routineCopy, ROUTINE_COPY.en], [rowCopy, INPUT_ROW_COPY.en]];
  for (const [values, keys] of families) {
    const index = keys.indexOf(key);
    if (index >= 0) return values[index] ?? key;
  }
  return key;
}
