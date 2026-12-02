/**
 * @file Media library screens dictionary slice — the library page header, tab strip, type-filter tabs and the order-by control, in every locale. One of the slices the former single
 * host `media-i18n.ts` was split into by screen area (K4i); `create-media-dictionary.ts` composes them
 * (entries and their why-comments are unchanged, just regrouped).
 */
export const MEDIA_LIBRARY_I18N: Record<string, Record<string, string>> = {
  es: {
    Content: "Contenido",
    "Upload and manage image and video assets used across the site.":
      "Sube y administra los recursos de imagen y video usados en todo el sitio.",
    // Tab strip (`use-media-tabs.hooks.ts`'s `MEDIA_TABS`)
    All: "Todos",
    Images: "Imágenes",
    Videos: "Videos",
    "External Providers": "Proveedores externos",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Aún no hay imágenes.",
    "No videos yet.": "Aún no hay videos.",
    "Uploaded images appear here once you add them.": "Las imágenes subidas aparecerán aquí.",
    "Uploaded videos appear here once you add them.": "Los videos subidos aparecerán aquí.",
    "Some items have no detected type and aren't shown in this tab.": "Algunos elementos no tienen un tipo detectado y no se muestran en esta pestaña.",
    "You can find them on the All tab.": "Puedes encontrarlos en la pestaña Todos.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Ordenar por",
    "Created (newest first)": "Creación (más reciente primero)",
    "Alphabetical (A–Z)": "Alfabético (A–Z)",
  },
  id: {
    Content: "Konten",
    "Upload and manage image and video assets used across the site.":
      "Unggah dan kelola aset gambar dan video yang digunakan di seluruh situs.",
    All: "Semua",
    Images: "Gambar",
    Videos: "Video",
    "External Providers": "Penyedia Eksternal",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Belum ada gambar.",
    "No videos yet.": "Belum ada video.",
    "Uploaded images appear here once you add them.": "Gambar yang diunggah akan muncul di sini.",
    "Uploaded videos appear here once you add them.": "Video yang diunggah akan muncul di sini.",
    "Some items have no detected type and aren't shown in this tab.": "Beberapa item tidak memiliki tipe yang terdeteksi dan tidak ditampilkan di tab ini.",
    "You can find them on the All tab.": "Anda dapat menemukannya di tab Semua.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Urutkan berdasarkan",
    "Created (newest first)": "Dibuat (terbaru dahulu)",
    "Alphabetical (A–Z)": "Abjad (A–Z)",
  },
  de: {
    Content: "Inhalt",
    "Upload and manage image and video assets used across the site.":
      "Lade Bild- und Video-Assets hoch und verwalte sie, die auf der gesamten Website verwendet werden.",
    All: "Alle",
    Images: "Bilder",
    Videos: "Videos",
    "External Providers": "Externe Anbieter",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Noch keine Bilder.",
    "No videos yet.": "Noch keine Videos.",
    "Uploaded images appear here once you add them.": "Hochgeladene Bilder erscheinen hier.",
    "Uploaded videos appear here once you add them.": "Hochgeladene Videos erscheinen hier.",
    "Some items have no detected type and aren't shown in this tab.": "Bei einigen Elementen wurde kein Typ erkannt; sie werden in diesem Tab nicht angezeigt.",
    "You can find them on the All tab.": "Sie finden sie im Tab „Alle“.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Sortieren nach",
    "Created (newest first)": "Erstellt (neueste zuerst)",
    "Alphabetical (A–Z)": "Alphabetisch (A–Z)",
  },
  "zh-CN": {
    Content: "内容",
    "Upload and manage image and video assets used across the site.":
      "上传并管理整个网站使用的图片和视频资源。",
    All: "全部",
    Images: "图片",
    Videos: "视频",
    "External Providers": "外部服务商",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "还没有图片。",
    "No videos yet.": "还没有视频。",
    "Uploaded images appear here once you add them.": "上传的图片将显示在这里。",
    "Uploaded videos appear here once you add them.": "上传的视频将显示在这里。",
    "Some items have no detected type and aren't shown in this tab.": "部分项目未检测到类型，未在此标签页中显示。",
    "You can find them on the All tab.": "您可以在“全部”标签页中找到它们。",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "排序方式",
    "Created (newest first)": "创建时间（最新优先）",
    "Alphabetical (A–Z)": "字母顺序（A–Z）",
  },
  "zh-TW": {
    Content: "內容",
    "Upload and manage image and video assets used across the site.":
      "上傳並管理整個網站使用的圖片和影片資源。",
    All: "全部",
    Images: "圖片",
    Videos: "影片",
    "External Providers": "外部服務商",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "還沒有圖片。",
    "No videos yet.": "還沒有影片。",
    "Uploaded images appear here once you add them.": "上傳的圖片會顯示在這裡。",
    "Uploaded videos appear here once you add them.": "上傳的影片會顯示在這裡。",
    "Some items have no detected type and aren't shown in this tab.": "部分項目未偵測到類型，未在此標籤頁中顯示。",
    "You can find them on the All tab.": "您可以在「全部」標籤頁中找到它們。",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "排序方式",
    "Created (newest first)": "建立時間（最新優先）",
    "Alphabetical (A–Z)": "字母順序（A–Z）",
  },
  "pt-BR": {
    Content: "Conteúdo",
    "Upload and manage image and video assets used across the site.":
      "Envie e gerencie os recursos de imagem e vídeo usados em todo o site.",
    All: "Todos",
    Images: "Imagens",
    Videos: "Vídeos",
    "External Providers": "Provedores externos",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Ainda não há imagens.",
    "No videos yet.": "Ainda não há vídeos.",
    "Uploaded images appear here once you add them.": "As imagens enviadas aparecerão aqui.",
    "Uploaded videos appear here once you add them.": "Os vídeos enviados aparecerão aqui.",
    "Some items have no detected type and aren't shown in this tab.": "Alguns itens não têm um tipo detectado e não são exibidos nesta aba.",
    "You can find them on the All tab.": "Você pode encontrá-los na aba Todos.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Ordenar por",
    "Created (newest first)": "Criação (mais recente primeiro)",
    "Alphabetical (A–Z)": "Alfabética (A–Z)",
  },
  ru: {
    Content: "Контент",
    "Upload and manage image and video assets used across the site.":
      "Загружайте и управляйте изображениями и видео, используемыми на всём сайте.",
    All: "Все",
    Images: "Изображения",
    Videos: "Видео",
    "External Providers": "Внешние провайдеры",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Изображений пока нет.",
    "No videos yet.": "Видео пока нет.",
    "Uploaded images appear here once you add them.": "Загруженные изображения появятся здесь.",
    "Uploaded videos appear here once you add them.": "Загруженные видео появятся здесь.",
    "Some items have no detected type and aren't shown in this tab.": "У некоторых объектов не определён тип, они не отображаются на этой вкладке.",
    "You can find them on the All tab.": "Вы можете найти их на вкладке «Все».",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Сортировать по",
    "Created (newest first)": "Дата создания (сначала новые)",
    "Alphabetical (A–Z)": "По алфавиту (A–Z)",
  },
  fa: {
    Content: "محتوا",
    "Upload and manage image and video assets used across the site.":
      "دارایی‌های تصویر و ویدئوی استفاده‌شده در سراسر سایت را بارگذاری و مدیریت کنید.",
    All: "همه",
    Images: "تصاویر",
    Videos: "ویدئوها",
    "External Providers": "ارائه‌دهندگان خارجی",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "هنوز تصویری وجود ندارد.",
    "No videos yet.": "هنوز ویدئویی وجود ندارد.",
    "Uploaded images appear here once you add them.": "تصاویر بارگذاری‌شده اینجا نمایش داده می‌شوند.",
    "Uploaded videos appear here once you add them.": "ویدئوهای بارگذاری‌شده اینجا نمایش داده می‌شوند.",
    "Some items have no detected type and aren't shown in this tab.": "نوع برخی موارد شناسایی نشده است و در این زبانه نمایش داده نمی‌شوند.",
    "You can find them on the All tab.": "می‌توانید آن‌ها را در زبانه «همه» پیدا کنید.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "مرتب‌سازی بر اساس",
    "Created (newest first)": "ایجاد (جدیدترین ابتدا)",
    "Alphabetical (A–Z)": "الفبایی (A–Z)",
  },
  ar: {
    Content: "المحتوى",
    "Upload and manage image and video assets used across the site.":
      "ارفع وأدر أصول الصور والفيديو المستخدمة في جميع أنحاء الموقع.",
    All: "الكل",
    Images: "الصور",
    Videos: "مقاطع الفيديو",
    "External Providers": "المزودون الخارجيون",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "لا توجد صور بعد.",
    "No videos yet.": "لا توجد مقاطع فيديو بعد.",
    "Uploaded images appear here once you add them.": "ستظهر الصور المرفوعة هنا.",
    "Uploaded videos appear here once you add them.": "ستظهر مقاطع الفيديو المرفوعة هنا.",
    "Some items have no detected type and aren't shown in this tab.": "بعض العناصر لم يتم التعرف على نوعها ولا تظهر في هذه التبويبة.",
    "You can find them on the All tab.": "يمكنك العثور عليها في تبويبة الكل.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "الترتيب حسب",
    "Created (newest first)": "الإنشاء (الأحدث أولاً)",
    "Alphabetical (A–Z)": "أبجديًا (A–Z)",
  },
  ja: {
    Content: "コンテンツ",
    "Upload and manage image and video assets used across the site.":
      "サイト全体で使用される画像・動画アセットをアップロードして管理します。",
    All: "すべて",
    Images: "画像",
    Videos: "動画",
    "External Providers": "外部プロバイダー",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "画像はまだありません。",
    "No videos yet.": "動画はまだありません。",
    "Uploaded images appear here once you add them.": "アップロードした画像はここに表示されます。",
    "Uploaded videos appear here once you add them.": "アップロードした動画はここに表示されます。",
    "Some items have no detected type and aren't shown in this tab.": "一部の項目は種類を判定できないため、このタブには表示されません。",
    "You can find them on the All tab.": "「すべて」タブで確認できます。",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "並べ替え",
    "Created (newest first)": "作成日（新しい順）",
    "Alphabetical (A–Z)": "アルファベット順（A–Z）",
  },
  ko: {
    Content: "콘텐츠",
    "Upload and manage image and video assets used across the site.":
      "사이트 전체에서 사용되는 이미지 및 동영상 자산을 업로드하고 관리하세요.",
    All: "전체",
    Images: "이미지",
    Videos: "동영상",
    "External Providers": "외부 공급자",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "아직 이미지가 없습니다.",
    "No videos yet.": "아직 동영상이 없습니다.",
    "Uploaded images appear here once you add them.": "업로드한 이미지가 여기에 표시됩니다.",
    "Uploaded videos appear here once you add them.": "업로드한 동영상이 여기에 표시됩니다.",
    "Some items have no detected type and aren't shown in this tab.": "일부 항목은 유형을 확인할 수 없어 이 탭에 표시되지 않습니다.",
    "You can find them on the All tab.": "전체 탭에서 찾을 수 있습니다.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "정렬 기준",
    "Created (newest first)": "생성일 (최신순)",
    "Alphabetical (A–Z)": "알파벳순 (A–Z)",
  },
  pl: {
    Content: "Treść",
    "Upload and manage image and video assets used across the site.":
      "Przesyłaj i zarządzaj zasobami obrazów i wideo używanymi w całej witrynie.",
    All: "Wszystkie",
    Images: "Obrazy",
    Videos: "Filmy",
    "External Providers": "Zewnętrzni dostawcy",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Brak obrazów.",
    "No videos yet.": "Brak filmów.",
    "Uploaded images appear here once you add them.": "Przesłane obrazy pojawią się tutaj.",
    "Uploaded videos appear here once you add them.": "Przesłane filmy pojawią się tutaj.",
    "Some items have no detected type and aren't shown in this tab.": "Niektóre elementy nie mają wykrytego typu i nie są wyświetlane na tej karcie.",
    "You can find them on the All tab.": "Znajdziesz je na karcie Wszystkie.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Sortuj według",
    "Created (newest first)": "Utworzenia (najnowsze najpierw)",
    "Alphabetical (A–Z)": "Alfabetycznie (A–Z)",
  },
  hu: {
    Content: "Tartalom",
    "Upload and manage image and video assets used across the site.":
      "Töltsd fel és kezeld a webhely egészén használt kép- és videótartalmakat.",
    All: "Összes",
    Images: "Képek",
    Videos: "Videók",
    "External Providers": "Külső szolgáltatók",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Még nincsenek képek.",
    "No videos yet.": "Még nincsenek videók.",
    "Uploaded images appear here once you add them.": "A feltöltött képek itt jelennek meg.",
    "Uploaded videos appear here once you add them.": "A feltöltött videók itt jelennek meg.",
    "Some items have no detected type and aren't shown in this tab.": "Néhány elem típusa nem ismerhető fel, ezért nem jelenik meg ezen a lapon.",
    "You can find them on the All tab.": "Az Összes lapon találhatók.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Rendezés",
    "Created (newest first)": "Létrehozás (legújabb elöl)",
    "Alphabetical (A–Z)": "Alfabetikus (A–Z)",
  },
  fr: {
    Content: "Contenu",
    "Upload and manage image and video assets used across the site.":
      "Téléversez et gérez les ressources images et vidéo utilisées sur l'ensemble du site.",
    All: "Tous",
    Images: "Images",
    Videos: "Vidéos",
    "External Providers": "Fournisseurs externes",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Aucune image pour l'instant.",
    "No videos yet.": "Aucune vidéo pour l'instant.",
    "Uploaded images appear here once you add them.": "Les images téléversées apparaîtront ici.",
    "Uploaded videos appear here once you add them.": "Les vidéos téléversées apparaîtront ici.",
    "Some items have no detected type and aren't shown in this tab.": "Le type de certains éléments n'a pas été détecté ; ils ne sont pas affichés dans cet onglet.",
    "You can find them on the All tab.": "Vous les trouverez dans l'onglet Tous.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Trier par",
    "Created (newest first)": "Création (plus récent d'abord)",
    "Alphabetical (A–Z)": "Alphabétique (A–Z)",
  },
  uk: {
    Content: "Вміст",
    "Upload and manage image and video assets used across the site.":
      "Завантажуйте та керуйте зображеннями й відео, які використовуються на всьому сайті.",
    All: "Усі",
    Images: "Зображення",
    Videos: "Відео",
    "External Providers": "Зовнішні провайдери",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Зображень поки немає.",
    "No videos yet.": "Відео поки немає.",
    "Uploaded images appear here once you add them.": "Завантажені зображення з'являться тут.",
    "Uploaded videos appear here once you add them.": "Завантажені відео з'являться тут.",
    "Some items have no detected type and aren't shown in this tab.": "У деяких об'єктів не визначено тип, тому вони не показані на цій вкладці.",
    "You can find them on the All tab.": "Ви можете знайти їх на вкладці «Усі».",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Сортувати за",
    "Created (newest first)": "Датою створення (спочатку нові)",
    "Alphabetical (A–Z)": "За алфавітом (A–Z)",
  },
  tr: {
    Content: "İçerik",
    "Upload and manage image and video assets used across the site.":
      "Site genelinde kullanılan görsel ve video varlıklarını yükleyin ve yönetin.",
    All: "Tümü",
    Images: "Görseller",
    Videos: "Videolar",
    "External Providers": "Harici Sağlayıcılar",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Henüz görsel yok.",
    "No videos yet.": "Henüz video yok.",
    "Uploaded images appear here once you add them.": "Yüklenen görseller burada görünür.",
    "Uploaded videos appear here once you add them.": "Yüklenen videolar burada görünür.",
    "Some items have no detected type and aren't shown in this tab.": "Bazı öğelerin türü algılanamadı ve bu sekmede gösterilmiyor.",
    "You can find them on the All tab.": "Bunları Tümü sekmesinde bulabilirsiniz.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Sırala",
    "Created (newest first)": "Oluşturulma (önce en yeni)",
    "Alphabetical (A–Z)": "Alfabetik (A–Z)",
  },
  th: {
    Content: "เนื้อหา",
    "Upload and manage image and video assets used across the site.":
      "อัปโหลดและจัดการไฟล์รูปภาพและวิดีโอที่ใช้ทั่วทั้งเว็บไซต์",
    All: "ทั้งหมด",
    Images: "รูปภาพ",
    Videos: "วิดีโอ",
    "External Providers": "ผู้ให้บริการภายนอก",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "ยังไม่มีรูปภาพ",
    "No videos yet.": "ยังไม่มีวิดีโอ",
    "Uploaded images appear here once you add them.": "รูปภาพที่อัปโหลดจะแสดงที่นี่",
    "Uploaded videos appear here once you add them.": "วิดีโอที่อัปโหลดจะแสดงที่นี่",
    "Some items have no detected type and aren't shown in this tab.": "บางรายการไม่สามารถตรวจพบประเภทได้ จึงไม่แสดงในแท็บนี้",
    "You can find them on the All tab.": "คุณสามารถค้นหาได้ในแท็บทั้งหมด",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "เรียงลำดับตาม",
    "Created (newest first)": "วันที่สร้าง (ใหม่สุดก่อน)",
    "Alphabetical (A–Z)": "ตามตัวอักษร (A–Z)",
  },
  it: {
    Content: "Contenuti",
    "Upload and manage image and video assets used across the site.":
      "Carica e gestisci le risorse immagine e video usate in tutto il sito.",
    All: "Tutti",
    Images: "Immagini",
    Videos: "Video",
    "External Providers": "Provider esterni",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Ancora nessuna immagine.",
    "No videos yet.": "Ancora nessun video.",
    "Uploaded images appear here once you add them.": "Le immagini caricate appariranno qui.",
    "Uploaded videos appear here once you add them.": "I video caricati appariranno qui.",
    "Some items have no detected type and aren't shown in this tab.": "Il tipo di alcuni elementi non è stato rilevato e non sono mostrati in questa scheda.",
    "You can find them on the All tab.": "Puoi trovarli nella scheda Tutti.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Ordina per",
    "Created (newest first)": "Creazione (più recente prima)",
    "Alphabetical (A–Z)": "Alfabetico (A–Z)",
  },
  hi: {
    Content: "सामग्री",
    "Upload and manage image and video assets used across the site.":
      "साइट भर में उपयोग की जाने वाली इमेज और वीडियो एसेट अपलोड और प्रबंधित करें।",
    All: "सभी",
    Images: "इमेज",
    Videos: "वीडियो",
    "External Providers": "बाहरी प्रदाता",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "अभी तक कोई इमेज नहीं है।",
    "No videos yet.": "अभी तक कोई वीडियो नहीं है।",
    "Uploaded images appear here once you add them.": "अपलोड की गई इमेज यहाँ दिखाई देंगी।",
    "Uploaded videos appear here once you add them.": "अपलोड किए गए वीडियो यहाँ दिखाई देंगे।",
    "Some items have no detected type and aren't shown in this tab.": "कुछ आइटम का प्रकार पता नहीं चल सका, इसलिए वे इस टैब में नहीं दिखाए गए हैं।",
    "You can find them on the All tab.": "आप उन्हें सभी टैब में पा सकते हैं।",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "इसके अनुसार क्रमबद्ध करें",
    "Created (newest first)": "बनाया गया (नवीनतम पहले)",
    "Alphabetical (A–Z)": "वर्णानुक्रम (A–Z)",
  },
  ur: {
    Content: "مواد",
    "Upload and manage image and video assets used across the site.":
      "سائٹ بھر میں استعمال ہونے والے امیج اور ویڈیو اثاثے اپ لوڈ اور منظم کریں۔",
    All: "تمام",
    Images: "تصاویر",
    Videos: "ویڈیوز",
    "External Providers": "بیرونی فراہم کنندگان",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "ابھی تک کوئی تصویر نہیں ہے۔",
    "No videos yet.": "ابھی تک کوئی ویڈیو نہیں ہے۔",
    "Uploaded images appear here once you add them.": "اپ لوڈ کی گئی تصاویر یہاں دکھائی دیں گی۔",
    "Uploaded videos appear here once you add them.": "اپ لوڈ کی گئی ویڈیوز یہاں دکھائی دیں گی۔",
    "Some items have no detected type and aren't shown in this tab.": "کچھ آئٹمز کی قسم معلوم نہیں ہو سکی، اس لیے وہ اس ٹیب میں نہیں دکھائے گئے۔",
    "You can find them on the All tab.": "آپ انہیں تمام ٹیب میں تلاش کر سکتے ہیں۔",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "ترتیب دیں بلحاظ",
    "Created (newest first)": "تخلیق (تازہ ترین پہلے)",
    "Alphabetical (A–Z)": "حروفِ تہجی (A–Z)",
  },
  bn: {
    Content: "কন্টেন্ট",
    "Upload and manage image and video assets used across the site.":
      "সাইটজুড়ে ব্যবহৃত ছবি এবং ভিডিও সম্পদ আপলোড ও পরিচালনা করুন।",
    All: "সব",
    Images: "ছবি",
    Videos: "ভিডিও",
    "External Providers": "বাহ্যিক প্রদানকারী",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "এখনও কোনও ছবি নেই।",
    "No videos yet.": "এখনও কোনও ভিডিও নেই।",
    "Uploaded images appear here once you add them.": "আপলোড করা ছবি এখানে দেখা যাবে।",
    "Uploaded videos appear here once you add them.": "আপলোড করা ভিডিও এখানে দেখা যাবে।",
    "Some items have no detected type and aren't shown in this tab.": "কিছু আইটেমের ধরন শনাক্ত করা যায়নি, তাই সেগুলি এই ট্যাবে দেখানো হয়নি।",
    "You can find them on the All tab.": "আপনি সেগুলি সব ট্যাবে খুঁজে পাবেন।",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "সাজানোর ক্রম",
    "Created (newest first)": "তৈরি (নতুনতম আগে)",
    "Alphabetical (A–Z)": "বর্ণানুক্রমিক (A–Z)",
  },
};
