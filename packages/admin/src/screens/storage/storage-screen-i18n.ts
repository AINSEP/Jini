import { createDictionaryTranslator } from "@jini-ai/core/text";

const HEADER_KEYS = ["Operations", "See what uses disk space and clean up what is safe to remove."] as const;

/** One `[kicker, description]` row per locale. English is the key itself. */
const HEADER_ROWS: Record<string, readonly [string, string]> = {
  es: ["Operaciones", "Consulta qué ocupa espacio en disco y limpia lo que se puede eliminar sin riesgo."],
  id: ["Operasi", "Lihat apa yang memakai ruang disk dan bersihkan yang aman dihapus."],
  de: ["Betrieb", "Sehen Sie, was Speicherplatz belegt, und räumen Sie auf, was sich gefahrlos entfernen lässt."],
  "zh-CN": ["运维", "查看哪些内容占用磁盘空间,并清理可以安全删除的部分。"],
  "zh-TW": ["維運", "查看哪些內容佔用磁碟空間,並清理可以安全刪除的部分。"],
  "pt-BR": ["Operações", "Veja o que ocupa espaço em disco e limpe o que é seguro remover."],
  ru: ["Эксплуатация", "Посмотрите, что занимает место на диске, и удалите то, что можно убрать без риска."],
  fa: ["عملیات", "ببینید چه چیزی فضای دیسک را اشغال کرده و آنچه را که حذفش بی‌خطر است پاک کنید."],
  ar: ["العمليات", "اطّلع على ما يشغل مساحة القرص ونظّف ما يمكن حذفه بأمان."],
  ja: ["運用", "ディスク容量を使っているものを確認し、安全に削除できるものを整理します。"],
  ko: ["운영", "디스크 공간을 차지하는 항목을 확인하고 안전하게 삭제할 수 있는 것을 정리합니다."],
  pl: ["Operacje", "Sprawdź, co zajmuje miejsce na dysku, i usuń to, co można bezpiecznie usunąć."],
  hu: ["Üzemeltetés", "Nézze meg, mi foglalja a lemezterületet, és törölje, ami biztonságosan eltávolítható."],
  fr: ["Opérations", "Voyez ce qui occupe l’espace disque et nettoyez ce qui peut être supprimé sans risque."],
  uk: ["Експлуатація", "Перегляньте, що займає місце на диску, і приберіть те, що можна безпечно видалити."],
  tr: ["Operasyonlar", "Disk alanını neyin kullandığını görün ve güvenle kaldırılabilecekleri temizleyin."],
  th: ["ปฏิบัติการ", "ดูว่าอะไรใช้พื้นที่ดิสก์ และล้างสิ่งที่ลบได้อย่างปลอดภัย"],
  it: ["Operazioni", "Scopri cosa occupa spazio su disco e rimuovi ciò che si può eliminare senza rischi."],
  hi: ["संचालन", "देखें कि डिस्क की जगह कहाँ लग रही है और जिसे हटाना सुरक्षित है उसे साफ़ करें।"],
  ur: ["کارروائیاں", "دیکھیں کہ ڈسک کی جگہ کہاں استعمال ہو رہی ہے اور جسے ہٹانا محفوظ ہے اسے صاف کریں۔"],
  bn: ["অপারেশনস", "ডিস্কের জায়গা কী দখল করছে দেখুন এবং যা নিরাপদে সরানো যায় তা পরিষ্কার করুন।"],
};

/** The page header's own copy: the host's translator does not carry these two strings. */
export const headerT = createDictionaryTranslator({
  featureDictionary: Object.fromEntries(Object.entries(HEADER_ROWS).map(([locale, row]) => (
    [locale, Object.fromEntries(HEADER_KEYS.map((key, index) => [key, row[index]!]))]
  ))),
});
