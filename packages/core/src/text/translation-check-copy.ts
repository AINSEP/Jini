/** Developer-tool copy is data too; keep every offered non-English locale usable in reports. */
export interface TranslationCheckCopy {
  readonly title: string;
  readonly ok: string;
  readonly error: string;
  readonly missing: string;
  readonly identical: string;
  readonly placeholders: string;
  readonly dead: string;
  readonly stale: string;
  readonly empty: string;
}

function copy({ values }: { values: readonly [string, string, string, string, string, string, string, string, string] }): TranslationCheckCopy {
  const [title, ok, error, missing, identical, placeholders, dead, stale, empty] = values;
  return { title, ok, error, missing, identical, placeholders, dead, stale, empty };
}

export const TRANSLATION_CHECK_COPY: Readonly<Record<string, TranslationCheckCopy>> = {
  en: copy({ values: ['Translation check', 'OK', 'Error', 'Missing key', 'Identical to English', 'Placeholder mismatch', 'Dead key', 'Stale source hash', 'Empty translation'] }),
  es: copy({ values: ['Revisión de traducciones', 'Correcto', 'Error', 'Falta la clave', 'Igual al inglés', 'Marcadores distintos', 'Clave obsoleta', 'Hash de origen desactualizado', 'Traducción vacía'] }),
  id: copy({ values: ['Pemeriksaan terjemahan', 'Lulus', 'Kesalahan', 'Kunci hilang', 'Sama dengan bahasa Inggris', 'Placeholder tidak cocok', 'Kunci tidak terpakai', 'Hash sumber kedaluwarsa', 'Terjemahan kosong'] }),
  de: copy({ values: ['Übersetzungsprüfung', 'OK', 'Fehler', 'Fehlender Schlüssel', 'Identisch mit Englisch', 'Abweichende Platzhalter', 'Veralteter Schlüssel', 'Veralteter Quellhash', 'Leere Übersetzung'] }),
  'zh-CN': copy({ values: ['翻译检查', '通过', '错误', '缺少键', '与英文相同', '占位符不匹配', '已废弃的键', '源文本哈希已过期', '翻译为空'] }),
  'zh-TW': copy({ values: ['翻譯檢查', '通過', '錯誤', '缺少鍵', '與英文相同', '預留位置不符', '已棄用的鍵', '來源文字雜湊已過期', '翻譯為空'] }),
  'pt-BR': copy({ values: ['Verificação de traduções', 'Correto', 'Erro', 'Chave ausente', 'Igual ao inglês', 'Marcadores diferentes', 'Chave obsoleta', 'Hash de origem desatualizado', 'Tradução vazia'] }),
  ru: copy({ values: ['Проверка переводов', 'Успешно', 'Ошибка', 'Отсутствует ключ', 'Совпадает с английским', 'Несовпадение подстановок', 'Устаревший ключ', 'Устаревший хеш исходника', 'Пустой перевод'] }),
  fa: copy({ values: ['بررسی ترجمه', 'موفق', 'خطا', 'کلید موجود نیست', 'یکسان با انگلیسی', 'ناهماهنگی جای‌نگهدارها', 'کلید منسوخ', 'هش متن مبدأ قدیمی است', 'ترجمه خالی'] }),
  ar: copy({ values: ['فحص الترجمة', 'ناجح', 'خطأ', 'مفتاح مفقود', 'مطابق للإنجليزية', 'عدم تطابق العناصر النائبة', 'مفتاح مهجور', 'بصمة المصدر قديمة', 'ترجمة فارغة'] }),
  ja: copy({ values: ['翻訳チェック', '成功', 'エラー', 'キーがありません', '英語と同一', 'プレースホルダーの不一致', '廃止されたキー', 'ソースのハッシュが古い', '翻訳が空です'] }),
  ko: copy({ values: ['번역 검사', '통과', '오류', '누락된 키', '영어와 동일', '자리표시자 불일치', '폐기된 키', '오래된 원문 해시', '빈 번역'] }),
  pl: copy({ values: ['Kontrola tłumaczeń', 'Poprawnie', 'Błąd', 'Brak klucza', 'Identyczne z angielskim', 'Niezgodne symbole zastępcze', 'Nieaktualny klucz', 'Nieaktualny skrót źródła', 'Puste tłumaczenie'] }),
  hu: copy({ values: ['Fordítások ellenőrzése', 'Sikeres', 'Hiba', 'Hiányzó kulcs', 'Az angollal azonos', 'Eltérő helyőrzők', 'Elavult kulcs', 'Elavult forráskivonat', 'Üres fordítás'] }),
  fr: copy({ values: ['Vérification des traductions', 'Valide', 'Erreur', 'Clé manquante', 'Identique à l’anglais', 'Paramètres différents', 'Clé obsolète', 'Empreinte source obsolète', 'Traduction vide'] }),
  uk: copy({ values: ['Перевірка перекладів', 'Успішно', 'Помилка', 'Відсутній ключ', 'Збігається з англійською', 'Невідповідні заповнювачі', 'Застарілий ключ', 'Застарілий хеш джерела', 'Порожній переклад'] }),
  tr: copy({ values: ['Çeviri denetimi', 'Başarılı', 'Hata', 'Eksik anahtar', 'İngilizce ile aynı', 'Yer tutucular uyuşmuyor', 'Eski anahtar', 'Kaynak özeti güncel değil', 'Boş çeviri'] }),
  th: copy({ values: ['ตรวจสอบคำแปล', 'ผ่าน', 'ข้อผิดพลาด', 'ไม่พบคีย์', 'เหมือนภาษาอังกฤษ', 'ตัวแปรไม่ตรงกัน', 'คีย์เลิกใช้แล้ว', 'แฮชต้นฉบับล้าสมัย', 'คำแปลว่างเปล่า'] }),
  it: copy({ values: ['Controllo traduzioni', 'Corretto', 'Errore', 'Chiave mancante', 'Identico all’inglese', 'Segnaposto diversi', 'Chiave obsoleta', 'Hash sorgente obsoleto', 'Traduzione vuota'] }),
  hi: copy({ values: ['अनुवाद जाँच', 'सफल', 'त्रुटि', 'कुंजी अनुपस्थित', 'अंग्रेज़ी के समान', 'प्लेसहोल्डर मेल नहीं खाते', 'अप्रचलित कुंजी', 'स्रोत हैश पुराना है', 'खाली अनुवाद'] }),
  ur: copy({ values: ['ترجمے کی جانچ', 'کامیاب', 'خرابی', 'کلید موجود نہیں', 'انگریزی جیسا', 'پلیس ہولڈرز مختلف ہیں', 'متروک کلید', 'ماخذ کا ہیش پرانا ہے', 'خالی ترجمہ'] }),
  bn: copy({ values: ['অনুবাদ যাচাই', 'সফল', 'ত্রুটি', 'কী অনুপস্থিত', 'ইংরেজির সঙ্গে অভিন্ন', 'প্লেসহোল্ডার মেলে না', 'অপ্রচলিত কী', 'উৎসের হ্যাশ পুরোনো', 'খালি অনুবাদ'] }),
};
