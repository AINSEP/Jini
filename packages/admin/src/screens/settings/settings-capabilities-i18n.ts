import { createDictionaryTranslator, type DictionaryTranslator } from "@jini-ai/core/text";

import { bindDictionaryNames } from "../../core/bind-dictionary-names.js";

/**
 * @file Host-bound About and read-only Memory notices. The host binds product names once so
 * its exact English lookup keys and all translated values use the same product identity.
 */

const SETTINGS_CAPABILITIES_DICT: Record<string, Record<string, string>> = {
  es: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} es un CMS de servidor — las versiones nuevas se publican con un despliegue, no con un actualizador dentro de la app.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "El asistente de {productName} aún no guarda los datos extraídos entre conversaciones — esto es distinto del historial de chat, que sí se conserva. El control de abajo se muestra solo como referencia y está desactivado hasta que lo haga.",
  },
  id: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} adalah CMS berbasis server — versi baru dirilis melalui deployment, bukan pembaru dalam aplikasi.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "Asisten {productName} belum menyimpan fakta yang diekstrak secara permanen antar percakapan — ini terpisah dari riwayat chat, yang memang tersimpan permanen. Kontrol di bawah ditampilkan hanya sebagai referensi dan dinonaktifkan sampai fitur ini tersedia.",
  },
  de: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} ist ein Server-CMS — neue Versionen werden über ein Deployment ausgeliefert, nicht über einen In-App-Updater.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "Der Assistent von {productName} speichert extrahierte Fakten noch nicht dauerhaft über Konversationen hinweg — das ist unabhängig vom Chatverlauf, der sehr wohl erhalten bleibt. Das Steuerelement unten dient nur als Referenz und ist deaktiviert, bis das der Fall ist.",
  },
  "zh-CN": {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} 是一个服务器端 CMS——新版本通过部署发布，而非应用内更新程序。",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName} 的助手目前还不能跨对话持久保存提取出的事实——这与会持久保存的聊天记录是两回事。下方控件仅作参考展示，在支持该功能之前将保持禁用状态。",
  },
  "zh-TW": {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} 是伺服器端 CMS——新版本透過部署發佈，而非應用程式內建的更新程式。",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName} 的助理目前還無法跨對話持久保存所擷取的事實——這與會持久保存的聊天記錄是兩回事。下方控制項僅供參考，在支援此功能之前將維持停用狀態。",
  },
  "pt-BR": {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "O {productName} é um CMS de servidor — novas versões são lançadas com um deployment, não com um atualizador dentro do app.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "O assistente do {productName} ainda não mantém os fatos extraídos entre conversas — isso é diferente do histórico de chat, que é mantido. O controle abaixo é mostrado apenas como referência e fica desativado até que isso aconteça.",
  },
  ru: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} — это серверная CMS: новые версии выходят через развёртывание, а не через обновление внутри приложения.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "Ассистент {productName} пока не сохраняет извлечённые факты между диалогами — это отдельно от истории чата, которая сохраняется. Элемент управления ниже показан для справки и отключён, пока это не изменится.",
  },
  fa: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} یک CMS سرور است — نسخه‌های جدید با یک استقرار عرضه می‌شوند، نه با به‌روزرسانی درون‌برنامه‌ای.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "دستیار {productName} هنوز واقعیت‌های استخراج‌شده را میان گفتگوها ماندگار نمی‌کند — این جدا از تاریخچهٔ گفتگو است که ماندگار می‌ماند. کنترل زیر فقط برای مرجع نمایش داده شده و تا زمانی که این ویژگی اضافه شود غیرفعال است.",
  },
  ar: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} هو نظام إدارة محتوى يعمل على خادم — يتم إصدار النسخ الجديدة عبر عملية نشر، وليس عبر أداة تحديث داخل التطبيق.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "لا يحتفظ مساعد {productName} بعد بالحقائق المستخرجة عبر المحادثات — وهذا أمر منفصل عن سجل المحادثة الذي يظل محفوظًا. عنصر التحكم أدناه معروض للمرجعية ومعطّل حتى يتحقق ذلك.",
  },
  ja: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName}はサーバー型CMSです — 新しいバージョンはアプリ内アップデーターではなく、デプロイによって提供されます。",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName}のアシスタントは、抽出した事実を会話をまたいで保持することはまだできません — これは保持されるチャット履歴とは別のものです。以下のコントロールは参考として表示されており、対応するまで無効になっています。",
  },
  ko: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName}는 서버 CMS입니다 — 새 버전은 앱 내 업데이트가 아니라 배포를 통해 제공됩니다.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName}의 어시스턴트는 아직 추출한 사실을 대화 간에 지속적으로 저장하지 않습니다 — 이는 계속 보존되는 채팅 기록과는 별개입니다. 아래 컨트롤은 참고용으로 표시되며 지원될 때까지 비활성화됩니다.",
  },
  pl: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} to serwerowy CMS — nowe wersje trafiają do użytku wraz z wdrożeniem, a nie za pomocą aktualizatora w aplikacji.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "Asystent {productName} nie zapisuje jeszcze trwale wyodrębnionych faktów między rozmowami — to coś innego niż historia czatu, która jest zachowywana. Poniższa kontrolka jest pokazana wyłącznie poglądowo i jest wyłączona, dopóki to nie zacznie działać.",
  },
  hu: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "A {productName} egy szerveroldali CMS — az új verziók telepítéssel kerülnek ki, nem alkalmazáson belüli frissítővel.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "A {productName} asszisztense még nem tárolja tartósan a kinyert tényeket a beszélgetések között — ez különbözik a csevegési előzményektől, amelyek tartósan megmaradnak. Az alábbi vezérlőelem csak tájékoztató jelleggel jelenik meg, és le van tiltva, amíg ez meg nem valósul.",
  },
  fr: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} est un CMS serveur — les nouvelles versions sont livrées via un déploiement, pas via un outil de mise à jour intégré.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "L'assistant de {productName} ne conserve pas encore les faits extraits d'une conversation à l'autre — ce qui est distinct de l'historique des discussions, qui lui est conservé. Le contrôle ci-dessous est affiché à titre de référence et désactivé tant que ce n'est pas le cas.",
  },
  uk: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} — це серверна CMS: нові версії постачаються через розгортання, а не через вбудований засіб оновлення.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "Асистент {productName} ще не зберігає видобуті факти між розмовами — це відрізняється від історії чату, яка зберігається. Елемент керування нижче показано для довідки, і він вимкнений, доки це не стане можливим.",
  },
  tr: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} bir sunucu CMS'idir — yeni sürümler uygulama içi bir güncelleyiciyle değil, bir dağıtımla yayınlanır.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName}'nun asistanı henüz çıkarılan bilgileri konuşmalar arasında kalıcı hale getirmiyor — bu, kalıcı olan sohbet geçmişinden ayrıdır. Aşağıdaki denetim yalnızca referans amacıyla gösterilir ve kalıcı hale gelene kadar devre dışıdır.",
  },
  th: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} เป็น CMS แบบเซิร์ฟเวอร์ — เวอร์ชันใหม่จะออกผ่านการดีพลอย ไม่ใช่ผ่านตัวอัปเดตในแอป",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "ผู้ช่วยของ {productName} ยังไม่คงข้อเท็จจริงที่สกัดได้ไว้ข้ามบทสนทนา — ซึ่งแยกจากประวัติการแชทที่ยังคงอยู่ ตัวควบคุมด้านล่างแสดงไว้เพื่อการอ้างอิงเท่านั้น และถูกปิดใช้งานจนกว่าจะทำได้",
  },
  it: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} è un CMS server — le nuove versioni vengono distribuite tramite un deployment, non tramite un aggiornamento integrato nell'app.",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "L'assistente di {productName} non conserva ancora i fatti estratti tra una conversazione e l'altra — cosa distinta dalla cronologia delle chat, che invece viene conservata. Il controllo sottostante viene mostrato come riferimento ed è disabilitato finché non lo farà.",
  },
  hi: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} एक सर्वर CMS है — नए संस्करण डिप्लॉयमेंट के साथ जारी किए जाते हैं, न कि किसी इन-ऐप अपडेटर के ज़रिए।",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName} का सहायक अभी तक निकाले गए तथ्यों को बातचीत के दौरान स्थायी रूप से सहेजता नहीं है — यह चैट इतिहास से अलग है, जो वास्तव में सहेजा जाता है। नीचे दिया गया नियंत्रण केवल संदर्भ के लिए दिखाया गया है और तब तक अक्षम रहेगा जब तक यह ऐसा नहीं करता।",
  },
  ur: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} ایک سرور CMS ہے — نئے ورژنز ڈپلائے منٹ کے ذریعے جاری کیے جاتے ہیں، نہ کہ کسی ان ایپ اپڈیٹر کے ذریعے۔",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName} کا اسسٹنٹ ابھی تک نکالے گئے حقائق کو مختلف گفتگوؤں کے دوران مستقل طور پر محفوظ نہیں کرتا — یہ چیٹ ہسٹری سے الگ ہے، جو واقعی محفوظ رہتی ہے۔ نیچے دیا گیا کنٹرول محض حوالے کے لیے دکھایا گیا ہے اور اس وقت تک غیر فعال رہے گا جب تک ایسا نہ ہو۔",
  },
  bn: {
    "{productName} is a server CMS — new versions ship with a deployment, not an in-app updater.": "{productName} একটি সার্ভার CMS — নতুন সংস্করণগুলো ডিপ্লয়মেন্টের মাধ্যমে প্রকাশিত হয়, কোনো ইন-অ্যাপ আপডেটারের মাধ্যমে নয়।",
    "{productName}'s assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.": "{productName}-এর অ্যাসিস্ট্যান্ট এখনো নিষ্কাশিত তথ্যগুলো কথোপকথন জুড়ে স্থায়ীভাবে সংরক্ষণ করে না — এটি চ্যাট হিস্টোরি থেকে আলাদা, যা সত্যিই সংরক্ষিত থাকে। নিচের নিয়ন্ত্রণটি শুধুমাত্র রেফারেন্সের জন্য দেখানো হয়েছে এবং তা না হওয়া পর্যন্ত নিষ্ক্রিয় থাকবে।",
  },
};

/** The host binds its commonDictionary and product names once; `t` falls back to the common copy on a miss. */
export function createSettingsCapabilitiesDictionary(
  { commonDictionary, productName, referenceProductName }: { commonDictionary: Readonly<Record<string, Readonly<Record<string, string>>>>; productName: string; referenceProductName: string },
  _optional = {},
): { t: DictionaryTranslator } {
  const featureDictionary = bindDictionaryNames({ dictionary: SETTINGS_CAPABILITIES_DICT, names: { productName, referenceProductName } });
  return { t: createDictionaryTranslator({ featureDictionary }, { commonDictionary }) };
}
