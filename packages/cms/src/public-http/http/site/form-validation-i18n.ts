/** Public form copy follows the rendered document/form language; field labels remain authored. */
/** [required, select, too long, invalid, "this field", too long with the field's {max} characters]. */
import type { FormValidationCopy } from "../../../forms/validation-messages.js";
import { DEFAULT_FORM_TRANSPORT_FAILURE_COPY, type FormTransportFailureCopy } from "../../../forms/transport-failure-copy.js";

/** The fallback for any locale without its own row. */
const ENGLISH_COPY: FormValidationCopy = ["Please enter {label}.", "Please select {label}.", "Please shorten {label}.", "Please check {label}.", "this field", "Please keep {label} to {max} characters or fewer."];

export const FORM_VALIDATION_COPY: Record<string, FormValidationCopy> = {
  en: ENGLISH_COPY,
  es: ["Introduce {label}.", "Selecciona {label}.", "Acorta {label}.", "Revisa {label}.", "este campo", "Acorta {label} a {max} caracteres como máximo."],
  id: ["Silakan isi {label}.", "Silakan pilih {label}.", "Silakan persingkat {label}.", "Silakan periksa {label}.", "bidang ini", "Silakan persingkat {label} menjadi maksimal {max} karakter."],
  de: ["Bitte füllen Sie {label} aus.", "Bitte wählen Sie {label} aus.", "Bitte kürzen Sie {label}.", "Bitte prüfen Sie {label}.", "dieses Feld", "Bitte kürzen Sie {label} auf höchstens {max} Zeichen."],
  "zh-CN": ["请填写{label}。", "请选择{label}。", "请缩短{label}。", "请检查{label}。", "此字段", "请将{label}缩短至{max}个字符以内。"],
  "zh-TW": ["請填寫{label}。", "請選擇{label}。", "請縮短{label}。", "請檢查{label}。", "此欄位", "請將{label}縮短至{max}個字元以內。"],
  "pt-BR": ["Preencha {label}.", "Selecione {label}.", "Encurte {label}.", "Verifique {label}.", "este campo", "Encurte {label} para no máximo {max} caracteres."],
  ru: ["Заполните поле «{label}».", "Выберите «{label}».", "Сократите текст в поле «{label}».", "Проверьте поле «{label}».", "это поле", "Максимум символов в поле «{label}»: {max}."],
  fa: ["لطفاً {label} را وارد کنید.", "لطفاً {label} را انتخاب کنید.", "لطفاً {label} را کوتاه‌تر کنید.", "لطفاً {label} را بررسی کنید.", "این فیلد", "لطفاً {label} را به حداکثر {max} نویسه کوتاه کنید."],
  ar: ["يرجى إدخال {label}.", "يرجى اختيار {label}.", "يرجى تقصير {label}.", "يرجى التحقق من {label}.", "هذا الحقل", "الحد الأقصى لعدد الأحرف في {label}: {max}."],
  ja: ["{label}を入力してください。", "{label}を選択してください。", "{label}を短くしてください。", "{label}を確認してください。", "この項目", "{label}は{max}文字以内にしてください。"],
  ko: ["{label}을(를) 입력해 주세요.", "{label}을(를) 선택해 주세요.", "{label}을(를) 줄여 주세요.", "{label}을(를) 확인해 주세요.", "이 항목", "{label}은(는) {max}자 이내로 입력해 주세요."],
  pl: ["Wypełnij pole „{label}”.", "Wybierz „{label}”.", "Skróć tekst w polu „{label}”.", "Sprawdź pole „{label}”.", "to pole", "Maksymalna liczba znaków w polu „{label}”: {max}."],
  hu: ["Töltse ki ezt: {label}.", "Válassza ki ezt: {label}.", "Rövidítse le ezt: {label}.", "Ellenőrizze ezt: {label}.", "ez a mező", "Rövidítse le ezt: {label} (legfeljebb {max} karakter)."],
  fr: ["Veuillez renseigner {label}.", "Veuillez sélectionner {label}.", "Veuillez raccourcir {label}.", "Veuillez vérifier {label}.", "ce champ", "Veuillez raccourcir {label} à {max} caractères maximum."],
  uk: ["Заповніть поле «{label}».", "Виберіть «{label}».", "Скоротіть текст у полі «{label}».", "Перевірте поле «{label}».", "це поле", "Максимум символів у полі «{label}»: {max}."],
  tr: ["Lütfen {label} alanını doldurun.", "Lütfen {label} seçeneğini seçin.", "Lütfen {label} metnini kısaltın.", "Lütfen {label} alanını kontrol edin.", "bu alan", "Lütfen {label} metnini en fazla {max} karakter olacak şekilde kısaltın."],
  th: ["โปรดกรอก{label}", "โปรดเลือก{label}", "โปรดย่อ{label}ให้สั้นลง", "โปรดตรวจสอบ{label}", "ช่องนี้", "โปรดย่อ{label}ให้ไม่เกิน {max} ตัวอักษร"],
  it: ["Compila {label}.", "Seleziona {label}.", "Accorcia {label}.", "Controlla {label}.", "questo campo", "Accorcia {label} a non più di {max} caratteri."],
  hi: ["कृपया {label} भरें।", "कृपया {label} चुनें।", "कृपया {label} छोटा करें।", "कृपया {label} जाँचें।", "यह फ़ील्ड", "कृपया {label} को अधिकतम {max} अक्षरों तक छोटा करें।"],
  ur: ["براہ کرم {label} درج کریں۔", "براہ کرم {label} منتخب کریں۔", "براہ کرم {label} مختصر کریں۔", "براہ کرم {label} چیک کریں۔", "یہ خانہ", "براہ کرم {label} کو زیادہ سے زیادہ {max} حروف تک مختصر کریں۔"],
  bn: ["অনুগ্রহ করে {label} পূরণ করুন।", "অনুগ্রহ করে {label} নির্বাচন করুন।", "অনুগ্রহ করে {label} সংক্ষিপ্ত করুন।", "অনুগ্রহ করে {label} যাচাই করুন।", "এই ঘর", "অনুগ্রহ করে {label} সর্বোচ্চ {max} অক্ষরে সংক্ষিপ্ত করুন।"],
};

/** Own keys only: a locale such as "constructor" must not resolve to an Object.prototype member. */
function ownCopy({ key }: { key: string }, _optional = {}) {
  return Object.hasOwn(FORM_VALIDATION_COPY, key) ? FORM_VALIDATION_COPY[key] : undefined;
}

/** Both field and transport feedback use the same regional/script fallback policy. */
function formCopyLocaleKey({ locale }: { locale: string }, _optional = {}): string {
  const normalized = locale.toLowerCase();
  let key = Object.keys(FORM_VALIDATION_COPY).find((key) => key.toLowerCase() === normalized);
  if (key === undefined) {
    if (normalized.startsWith("zh")) key = /(tw|hk|hant)/.test(normalized) ? "zh-TW" : "zh-CN";
    else key = normalized.split("-")[0]!;
  }
  return key === "pt" ? "pt-BR" : key;
}

export function formValidationCopy({ locale }: { locale: string }, _optional = {}) {
  return ownCopy({ key: formCopyLocaleKey({ locale }) }) ?? ENGLISH_COPY;
}

/** No answers are promised back: the transport could not decode a complete, trustworthy body. */
export const FORM_TRANSPORT_FAILURE_COPY: Readonly<Record<string, FormTransportFailureCopy>> = {
  en: DEFAULT_FORM_TRANSPORT_FAILURE_COPY,
  es: {
    malformed: "No se ha podido leer el formulario y no se ha enviado. Recarga la página, introduce tus respuestas y vuelve a seleccionar los archivos antes de enviarlo.",
    "too-large": "El formulario es demasiado grande y no se ha enviado. Acorta tus respuestas o elige menos archivos o archivos más pequeños y vuelve a enviarlo.",
  },
  id: {
    malformed: "Formulir tidak dapat dibaca dan belum dikirim. Muat ulang halaman, isi jawaban dan pilih kembali berkas, lalu kirim.",
    "too-large": "Formulir terlalu besar dan belum dikirim. Persingkat jawaban atau pilih lebih sedikit berkas atau berkas yang lebih kecil, lalu kirim lagi.",
  },
  de: {
    malformed: "Das Formular konnte nicht gelesen werden und wurde nicht gesendet. Laden Sie die Seite neu, geben Sie Ihre Antworten ein und wählen Sie Ihre Dateien erneut aus. Senden Sie dann das Formular.",
    "too-large": "Das Formular ist zu groß und wurde nicht gesendet. Kürzen Sie Ihre Antworten oder wählen Sie weniger oder kleinere Dateien und senden Sie es erneut.",
  },
  "zh-CN": {
    malformed: "无法读取表单，表单尚未发送。请重新加载页面，填写答案并重新选择文件，然后提交。",
    "too-large": "表单过大，尚未发送。请缩短答案或选择更少、更小的文件，然后重新提交。",
  },
  "zh-TW": {
    malformed: "無法讀取表單，表單尚未送出。請重新載入頁面，填寫答案並重新選擇檔案，然後提交。",
    "too-large": "表單過大，尚未送出。請縮短答案或選擇更少、更小的檔案，然後重新提交。",
  },
  "pt-BR": {
    malformed: "Não foi possível ler o formulário e ele não foi enviado. Recarregue a página, preencha suas respostas e selecione os arquivos novamente antes de enviar.",
    "too-large": "O formulário é grande demais e não foi enviado. Encurte suas respostas ou escolha menos arquivos ou arquivos menores e envie novamente.",
  },
  ru: {
    malformed: "Не удалось прочитать форму, она не отправлена. Перезагрузите страницу, введите ответы и выберите файлы заново, затем отправьте форму.",
    "too-large": "Форма слишком большая и не отправлена. Сократите ответы или выберите меньше файлов либо файлы меньшего размера и повторите отправку.",
  },
  fa: {
    malformed: "فرم قابل خواندن نبود و ارسال نشده است. صفحه را دوباره بارگیری کنید، پاسخ‌ها را وارد و فایل‌ها را دوباره انتخاب کنید، سپس فرم را ارسال کنید.",
    "too-large": "حجم فرم بیش از حد است و ارسال نشده است. پاسخ‌ها را کوتاه‌تر کنید یا فایل‌های کمتر یا کوچک‌تری انتخاب کنید و دوباره ارسال کنید.",
  },
  ar: {
    malformed: "تعذرت قراءة النموذج ولم يتم إرساله. أعد تحميل الصفحة وأدخل إجاباتك واختر ملفاتك مجددًا، ثم أرسل النموذج.",
    "too-large": "حجم النموذج كبير جدًا ولم يتم إرساله. اختصر إجاباتك أو اختر ملفات أقل أو أصغر حجمًا، ثم أعد الإرسال.",
  },
  ja: {
    malformed: "フォームを読み取れなかったため、送信されていません。ページを再読み込みし、回答を入力してファイルを選び直してから送信してください。",
    "too-large": "フォームのサイズが大きすぎるため、送信されていません。回答を短くするか、ファイルの数やサイズを減らして、もう一度送信してください。",
  },
  ko: {
    malformed: "양식을 읽을 수 없어 전송하지 않았습니다. 페이지를 새로고침하고 답변을 입력한 후 파일을 다시 선택하여 제출해 주세요.",
    "too-large": "양식이 너무 커서 전송하지 않았습니다. 답변을 줄이거나 파일 수 또는 크기를 줄인 후 다시 제출해 주세요.",
  },
  pl: {
    malformed: "Nie można odczytać formularza i nie został on wysłany. Odśwież stronę, wpisz odpowiedzi i ponownie wybierz pliki, a następnie wyślij formularz.",
    "too-large": "Formularz jest zbyt duży i nie został wysłany. Skróć odpowiedzi lub wybierz mniej plików albo mniejsze pliki, a następnie wyślij ponownie.",
  },
  hu: {
    malformed: "Az űrlap nem olvasható, és nem lett elküldve. Töltse újra az oldalt, írja be válaszait, válassza ki újra a fájlokat, majd küldje el az űrlapot.",
    "too-large": "Az űrlap túl nagy, és nem lett elküldve. Rövidítse le válaszait, vagy válasszon kevesebb vagy kisebb fájlt, majd küldje el újra.",
  },
  fr: {
    malformed: "Votre formulaire n’a pas pu être lu et n’a pas été envoyé. Rechargez la page, saisissez vos réponses et sélectionnez à nouveau vos fichiers, puis envoyez le formulaire.",
    "too-large": "Votre formulaire est trop volumineux et n’a pas été envoyé. Raccourcissez vos réponses ou choisissez moins de fichiers ou des fichiers plus petits, puis réessayez.",
  },
  uk: {
    malformed: "Не вдалося прочитати форму, її не надіслано. Перезавантажте сторінку, введіть відповіді та виберіть файли знову, а потім надішліть форму.",
    "too-large": "Форма завелика, її не надіслано. Скоротіть відповіді або виберіть менше файлів чи файли меншого розміру й надішліть знову.",
  },
  tr: {
    malformed: "Form okunamadı ve gönderilmedi. Sayfayı yenileyin, yanıtlarınızı girin ve dosyalarınızı yeniden seçin, ardından formu gönderin.",
    "too-large": "Form çok büyük ve gönderilmedi. Yanıtlarınızı kısaltın veya daha az ya da daha küçük dosya seçip yeniden gönderin.",
  },
  th: {
    malformed: "ไม่สามารถอ่านแบบฟอร์มได้และยังไม่ได้ส่ง โปรดโหลดหน้าเว็บใหม่ กรอกคำตอบและเลือกไฟล์อีกครั้ง แล้วส่งแบบฟอร์ม",
    "too-large": "แบบฟอร์มมีขนาดใหญ่เกินไปและยังไม่ได้ส่ง โปรดย่อคำตอบหรือเลือกไฟล์ให้น้อยลงหรือเล็กลง แล้วส่งอีกครั้ง",
  },
  it: {
    malformed: "Non è stato possibile leggere il modulo e non è stato inviato. Ricarica la pagina, inserisci le risposte e seleziona di nuovo i file, quindi invia il modulo.",
    "too-large": "Il modulo è troppo grande e non è stato inviato. Accorcia le risposte o scegli meno file o file più piccoli, quindi riprova.",
  },
  hi: {
    malformed: "फ़ॉर्म पढ़ा नहीं जा सका और भेजा नहीं गया है। पेज फिर से लोड करें, अपने उत्तर भरें और फ़ाइलें फिर चुनें, फिर फ़ॉर्म भेजें।",
    "too-large": "फ़ॉर्म बहुत बड़ा है और भेजा नहीं गया है। उत्तर छोटे करें या कम या छोटी फ़ाइलें चुनें, फिर दोबारा भेजें।",
  },
  ur: {
    malformed: "فارم پڑھا نہیں جا سکا اور بھیجا نہیں گیا ہے۔ صفحہ دوبارہ لوڈ کریں، جوابات درج کریں اور فائلیں دوبارہ منتخب کریں، پھر فارم بھیجیں۔",
    "too-large": "فارم بہت بڑا ہے اور بھیجا نہیں گیا ہے۔ جوابات مختصر کریں یا کم یا چھوٹی فائلیں منتخب کریں، پھر دوبارہ بھیجیں۔",
  },
  bn: {
    malformed: "ফর্মটি পড়া যায়নি এবং পাঠানো হয়নি। পৃষ্ঠাটি আবার লোড করুন, উত্তর লিখুন এবং ফাইলগুলি আবার বেছে নিন, তারপর ফর্মটি পাঠান।",
    "too-large": "ফর্মটি খুব বড় এবং পাঠানো হয়নি। উত্তর ছোট করুন বা কম সংখ্যক বা ছোট আকারের ফাইল বেছে নিয়ে আবার পাঠান।",
  },
};

export function formTransportFailureCopy({ locale }: { locale: string }, _optional = {}): FormTransportFailureCopy {
  const key = formCopyLocaleKey({ locale });
  return (Object.hasOwn(FORM_TRANSPORT_FAILURE_COPY, key) ? FORM_TRANSPORT_FAILURE_COPY[key] : undefined) ?? DEFAULT_FORM_TRANSPORT_FAILURE_COPY;
}
