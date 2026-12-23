/**
 * @file Cross-feature UI-chrome words shared by every `*-i18n.ts` dictionary in the host's admin —
 * verbs/nouns that recur verbatim across many features (Save, Cancel, Delete, Edit, Enable,
 * Disable, Status, Title, Name, Label, Kind, Timestamp, Updated, Trash, More, and the two save-flow
 * participles). Seeded from real duplication found across the existing per-feature dictionaries
 * (a `grep`-and-diff pass, not guessed) — every value here already matched byte-for-byte across
 * 3+ feature files before this file existed.
 *
 * Deliberately excludes nav/taxonomy nouns like "Content", "People", "Operations", "Marketing",
 * "Studio", "Pages" even though some also repeat across files — those are the admin sidebar's own
 * category vocabulary (canonical source: `admin-nav-i18n.ts`), not generic chrome, and a feature
 * page's use of e.g. "Pages" as a breadcrumb label is coincidental overlap, not the same concept.
 *
 * A feature dictionary looks up its own keys first; only falls back here on a miss (see
 * `createDictionaryTranslator` in `dictionary-translator.ts`). Adding a new language is one block
 * here plus one block per feature file that actually has feature-specific copy — this file is
 * where an entry only has to be translated ONCE instead of once per feature. Moved feature
 * dictionaries pass `ADMIN_COMMON_I18N` as that translator's `commonDictionary`.
 *
 * Only the product-neutral entries live here. A host whose own common words name its product keeps
 * those in its own dictionary and composes it over this one per locale (`{ ...ADMIN_COMMON_I18N[locale],
 * ...hostEntries }`), so a product string never ships inside a reusable package.
 *
 * This does NOT cover the Settings dialog's own content (tab names, form labels inside it) — that
 * ships as a SEPARATE dictionary in the `@jini-ai/ui` package
 * (`packages/ui/src/features/i18n/dictionaries/`), on purpose: that package is reusable across
 * hosts, so a host-specific dictionary has no business living inside it. Same shape/fallback
 * convention as this file, but a genuinely separate dictionary that must be extended on its own —
 * adding a language here does not add it there. Check both before assuming a locale is fully done.
 */
import type { TranslationRow } from "./i18n-types.js";
import { BASE_COMMON_I18N } from "./i18n-common-base.js";

const COMMON_EXTRA_KEYS = [
  "Publish Content", "Sends your posts, pages and media to the live site. Deploy ships code; publish ships content.", "Anything edited on the live site is skipped unless you tick Overwrite on live.", "Publish to", "Choose a site…", "Publishing to", "Publish every item that can be published", "Item", "What happens", "to publish", "unchanged", "skipped", "Broken image reference", "⚠ Image unavailable", "Replace", "Remove", "Loading widget…", "Broken widget reference", "⚠ Widget unavailable", "Change", "Insert widget",
  // Widget node's Style action (2026-09-23, W2: mirrors the media node's per-instance cssClass/
  // htmlAttributes editing) — appended at the end so every existing positional index above is
  // untouched.
  "Style",
  // S9 (2026-09-24): the Publish Content dialog's "Overwrite on live" checkbox column, its
  // aggregate warning/mismatch/unavailable notices, and the per-row "<label> moves to <Trash>"
  // tooltip. Appended at the end, same rule as above.
  "Overwrite on live",
  "Overwrite every item that can replace something on live",
  "moves to",
  "Ticked items will replace what's on the live site, and stay recoverable in its Trash or history.",
  "changed while you were deciding. Check the list again.",
  // The host keeps one more entry here: its "older version can't overwrite these yet" notice names the
  // product, so it stays in the host's own dictionary. Its slot is dropped from every value row below in
  // the same position, so the remaining keys and values stay aligned.
  // R6 (2026-09-24, plan-publish-repoint-menus-2026-09-24.md §2.7): the "Overwrite on live" row
  // tooltip naming the live menus a retired page still feeds, and the done banner's repointed-link
  // count. Appended at the end, same rule as every block above.
  "Menu links follow:",
  "Menu links updated:",
  // 2026-09-26: the done banner's post-publish safety-check lead-in. Appended at the end, same rule.
  "Published, but these won't show correctly on the live site:",
  // 2026-09-26: the status pill of a publish row that trashes the item on live.
  "Will trash on live",
  // 2026-10-04: `lib/version-conflict.ts`'s `VERSION_CONFLICT_MESSAGE` — the lost-compare-and-set
  // copy menus and entries show. Appended at the end, same rule.
  "Someone else changed this while you were editing. Your changes were not saved. Copy anything you want to keep, then reload to see their version.",
  // Append the host-supplied form-recipient notice so existing positional translations stay aligned.
  "Form notification recipients stay local on each site; copying a form does not copy them.",
] as const;

const COMMON_EXTRA_VALUES: Record<string, TranslationRow<typeof COMMON_EXTRA_KEYS>> = {
  es: ["Publicar contenido", "Envía tus publicaciones, páginas y medios al sitio activo. La implementación envía código; la publicación envía contenido.", "Todo lo editado en el sitio activo se omite a menos que marques Sobrescribir en el sitio activo.", "Publicar en", "Elige un sitio…", "Publicando en", "Publicar cada elemento que se pueda publicar", "Elemento", "Qué sucede", "para publicar", "sin cambios", "omitido", "Referencia de imagen rota", "⚠ Imagen no disponible", "Reemplazar", "Quitar", "Cargando widget…", "Referencia de widget rota", "⚠ Widget no disponible", "Cambiar", "Insertar widget", "Estilo", "Sobrescribir en el sitio activo", "Sobrescribir cada elemento que pueda reemplazar algo en el sitio activo", "se mueve a", "Los elementos marcados reemplazarán lo que hay en el sitio activo y seguirán siendo recuperables desde su papelera o historial.", "cambió mientras decidías. Revisa la lista de nuevo.", "Enlaces de menú afectados:", "Enlaces de menú actualizados:", "Publicado, pero esto no se mostrará correctamente en el sitio activo:", "Se moverá a la papelera en el sitio activo", "Otra persona cambió esto mientras editabas. Tus cambios no se guardaron. Copia lo que quieras conservar y luego recarga para ver su versión.", "Los destinatarios de las notificaciones de formularios se mantienen locales en cada sitio; copiar un formulario no los copia."],
  id: ["Terbitkan Konten", "Mengirim postingan, halaman, dan media Anda ke situs langsung. Penerapan mengirim kode; penerbitan mengirim konten.", "Apa pun yang diedit di situs langsung akan dilewati kecuali Anda mencentang Timpa di situs langsung.", "Terbitkan ke", "Pilih situs…", "Menerbitkan ke", "Terbitkan setiap item yang dapat diterbitkan", "Item", "Apa yang terjadi", "untuk diterbitkan", "tidak berubah", "dilewati", "Referensi gambar rusak", "⚠ Gambar tidak tersedia", "Ganti", "Hapus", "Memuat widget…", "Referensi widget rusak", "⚠ Widget tidak tersedia", "Ubah", "Sisipkan widget", "Gaya", "Timpa di situs langsung", "Timpa setiap item yang dapat menggantikan sesuatu di situs langsung", "pindah ke", "Item yang dicentang akan menggantikan apa yang ada di situs langsung, dan tetap dapat dipulihkan dari Sampah atau riwayatnya.", "berubah saat Anda memutuskan. Periksa kembali daftarnya.", "Tautan menu berikut:", "Tautan menu diperbarui:", "Diterbitkan, tetapi ini tidak akan tampil dengan benar di situs langsung:", "Akan dipindahkan ke sampah di situs langsung", "Orang lain mengubah ini saat Anda sedang mengedit. Perubahan Anda tidak disimpan. Salin apa pun yang ingin Anda simpan, lalu muat ulang untuk melihat versi mereka.", "Penerima notifikasi formulir tetap lokal di setiap situs; menyalin formulir tidak menyalin penerimanya."],
  de: ["Inhalt veröffentlichen", "Sendet Ihre Beiträge, Seiten und Medien an die Live-Website. Bereitstellung liefert Code; Veröffentlichung liefert Inhalte.", "Alles, was auf der Live-Website bearbeitet wurde, wird übersprungen, es sei denn, Sie aktivieren Auf der Live-Website überschreiben.", "Veröffentlichen auf", "Website auswählen…", "Veröffentlichung auf", "Jeden veröffentlichbaren Eintrag veröffentlichen", "Eintrag", "Was geschieht", "zu veröffentlichen", "unverändert", "übersprungen", "Defekter Bildverweis", "⚠ Bild nicht verfügbar", "Ersetzen", "Entfernen", "Widget wird geladen…", "Defekter Widget-Verweis", "⚠ Widget nicht verfügbar", "Ändern", "Widget einfügen", "Stil", "Auf der Live-Website überschreiben", "Jeden Eintrag überschreiben, der etwas auf der Live-Website ersetzen kann", "kommt in den", "Angehakte Einträge ersetzen das, was auf der Live-Website liegt, und bleiben über den Papierkorb oder den Verlauf wiederherstellbar.", "hat sich geändert, während Sie entschieden haben. Prüfen Sie die Liste erneut.", "Menülinks betroffen:", "Menülinks aktualisiert:", "Veröffentlicht, aber diese Elemente werden auf der Live-Website nicht korrekt angezeigt:", "Wird auf der Live-Website in den Papierkorb verschoben", "Jemand anderes hat dies geändert, während Sie es bearbeitet haben. Ihre Änderungen wurden nicht gespeichert. Kopieren Sie, was Sie behalten möchten, und laden Sie dann neu, um die andere Version zu sehen.", "Die Empfänger von Formularbenachrichtigungen bleiben auf der jeweiligen Website lokal gespeichert; beim Kopieren eines Formulars werden sie nicht mitkopiert."],
  "zh-CN": ["发布内容", "将你的文章、页面和媒体发送到线上站点。部署发送代码；发布发送内容。", "在线上站点编辑的任何内容都会被跳过，除非你勾选在线上站点覆盖。", "发布到", "选择站点…", "正在发布到", "发布每个可发布的项目", "项目", "会发生什么", "待发布", "未更改", "已跳过", "损坏的图片引用", "⚠ 图片不可用", "替换", "移除", "正在加载小组件…", "损坏的小组件引用", "⚠ 小组件不可用", "更改", "插入小组件", "样式", "在线上站点覆盖", "覆盖每个可以替换线上站点内容的项目", "移动到", "勾选的项目将替换线上站点上的内容，并可从回收站或历史记录中恢复。", "在你做决定时发生了变化。请重新检查列表。", "受影响的菜单链接：", "菜单链接已更新：", "已发布，但以下内容在线上站点无法正确显示：", "将在线上站点移至回收站", "在你编辑期间，其他人更改了此内容。你的更改未保存。请先复制你想保留的内容，然后重新加载以查看对方的版本。", "表单通知收件人仅保留在各自站点本地；复制表单不会复制收件人。"],
  "zh-TW": ["發佈內容", "將你的文章、頁面和媒體傳送到線上網站。部署傳送程式碼；發佈傳送內容。", "在線上網站編輯的任何內容都會略過，除非你勾選在線上網站覆寫。", "發佈至", "選擇網站…", "正在發佈至", "發佈每個可發佈的項目", "項目", "會發生什麼", "待發佈", "未變更", "已略過", "損壞的圖片參照", "⚠ 圖片無法使用", "取代", "移除", "正在載入小工具…", "損壞的小工具參照", "⚠ 小工具無法使用", "變更", "插入小工具", "樣式", "在線上網站覆寫", "覆寫每個可以取代線上網站內容的項目", "移至", "勾選的項目將取代線上網站上的內容，並可從資源回收筒或歷史記錄中還原。", "在你做決定時發生了變化。請重新檢查清單。", "受影響的選單連結：", "選單連結已更新：", "已發佈，但以下內容在線上網站無法正確顯示：", "將在線上網站移至資源回收筒", "在你編輯期間，其他人變更了此內容。你的變更未儲存。請先複製你想保留的內容，然後重新載入以查看對方的版本。", "表單通知收件者僅保留在各自網站本機；複製表單不會複製收件者。"],
  "pt-BR": ["Publicar conteúdo", "Envia suas postagens, páginas e mídias ao site ativo. A implantação envia código; a publicação envia conteúdo.", "Tudo que for editado no site ativo é ignorado, a menos que você marque Sobrescrever no site ativo.", "Publicar em", "Escolha um site…", "Publicando em", "Publicar cada item que pode ser publicado", "Item", "O que acontece", "para publicar", "sem alterações", "ignorado", "Referência de imagem quebrada", "⚠ Imagem indisponível", "Substituir", "Remover", "Carregando widget…", "Referência de widget quebrada", "⚠ Widget indisponível", "Alterar", "Inserir widget", "Estilo", "Sobrescrever no site ativo", "Sobrescrever cada item que pode substituir algo no site ativo", "move para", "Os itens marcados vão substituir o que está no site ativo, e continuam recuperáveis pela Lixeira ou pelo histórico.", "mudou enquanto você decidia. Confira a lista de novo.", "Links de menu afetados:", "Links de menu atualizados:", "Publicado, mas estes itens não serão exibidos corretamente no site ativo:", "Será movido para a lixeira no site ativo", "Outra pessoa alterou isto enquanto você editava. Suas alterações não foram salvas. Copie o que quiser manter e recarregue para ver a versão dela.", "Os destinatários das notificações de formulários ficam locais em cada site; copiar um formulário não copia os destinatários."],
  ru: ["Опубликовать содержимое", "Отправляет ваши публикации, страницы и медиа на рабочий сайт. Развёртывание доставляет код; публикация доставляет содержимое.", "Всё, что отредактировано на рабочем сайте, пропускается, если вы не отметите «Перезаписать на рабочем сайте».", "Опубликовать в", "Выберите сайт…", "Публикация в", "Опубликовать каждый доступный для публикации элемент", "Элемент", "Что произойдёт", "для публикации", "без изменений", "пропущено", "Неработающая ссылка на изображение", "⚠ Изображение недоступно", "Заменить", "Удалить", "Загрузка виджета…", "Неработающая ссылка на виджет", "⚠ Виджет недоступен", "Изменить", "Вставить виджет", "Стиль", "Перезаписать на рабочем сайте", "Перезаписать каждый элемент, который может заменить что-то на рабочем сайте", "перемещается в", "Отмеченные элементы заменят то, что есть на рабочем сайте, и останутся восстановимыми из Корзины или истории.", "изменился, пока вы решали. Проверьте список ещё раз.", "Затронутые ссылки меню:", "Обновлено ссылок меню:", "Опубликовано, но это не будет правильно отображаться на рабочем сайте:", "Будет перемещено в корзину на рабочем сайте", "Кто-то другой изменил это, пока вы редактировали. Ваши изменения не сохранены. Скопируйте то, что хотите сохранить, затем перезагрузите страницу, чтобы увидеть их версию.", "Получатели уведомлений форм хранятся локально на каждом сайте; при копировании формы они не копируются."],
  fa: ["انتشار محتوا", "پست‌ها، صفحه‌ها و رسانه شما را به سایت زنده می‌فرستد. استقرار کد را ارسال می‌کند؛ انتشار محتوا را ارسال می‌کند.", "هر چیزی که در سایت زنده ویرایش شده باشد رد می‌شود مگر اینکه گزینه بازنویسی روی سایت زنده را علامت بزنید.", "انتشار در", "یک سایت انتخاب کنید…", "در حال انتشار در", "انتشار هر مورد قابل انتشار", "مورد", "چه اتفاقی می‌افتد", "برای انتشار", "بدون تغییر", "ردشده", "ارجاع تصویر خراب", "⚠ تصویر در دسترس نیست", "جایگزینی", "حذف", "در حال بارگیری ویجت…", "ارجاع ویجت خراب", "⚠ ویجت در دسترس نیست", "تغییر", "درج ویجت", "سبک", "بازنویسی روی سایت زنده", "بازنویسی هر موردی که بتواند چیزی را در سایت زنده جایگزین کند", "منتقل می‌شود به", "موارد علامت‌زده‌شده جایگزین آنچه در سایت زنده است می‌شوند و همچنان از طریق زباله‌دان یا تاریخچه قابل بازیابی هستند.", "درحالی‌که در حال تصمیم‌گیری بودید تغییر کرد. دوباره فهرست را بررسی کنید.", "پیوندهای منوی تحت تأثیر:", "پیوندهای منو به‌روزرسانی شد:", "منتشر شد، اما این موارد در سایت زنده درست نمایش داده نمی‌شوند:", "در سایت زنده به زباله‌دان منتقل می‌شود", "شخص دیگری هنگام ویرایش شما این را تغییر داد. تغییرات شما ذخیره نشد. هر چه را می‌خواهید نگه دارید کپی کنید، سپس برای دیدن نسخهٔ او دوباره بارگذاری کنید.", "گیرندگان اعلان‌های فرم در هر سایت به‌صورت محلی باقی می‌مانند؛ کپی کردن فرم، گیرندگان را کپی نمی‌کند."],
  ar: ["نشر المحتوى", "يرسل منشوراتك وصفحاتك ووسائطك إلى الموقع المباشر. النشر البرمجي يشحن الكود؛ والنشر يشحن المحتوى.", "يتم تخطي أي شيء عُدّل على الموقع المباشر ما لم تُفعّل الاستبدال على الموقع المباشر.", "النشر إلى", "اختر موقعاً…", "جارٍ النشر إلى", "نشر كل عنصر يمكن نشره", "العنصر", "ما الذي يحدث", "للنشر", "دون تغيير", "تم التخطي", "مرجع صورة معطل", "⚠ الصورة غير متاحة", "استبدال", "إزالة", "جارٍ تحميل الأداة…", "مرجع أداة معطل", "⚠ الأداة غير متاحة", "تغيير", "إدراج أداة", "النمط", "الاستبدال على الموقع المباشر", "استبدال كل عنصر يمكنه استبدال شيء ما على الموقع المباشر", "ينتقل إلى", "العناصر المحددة ستستبدل ما هو موجود على الموقع المباشر، وستظل قابلة للاستعادة من سلة المهملات أو السجل.", "تغيّر أثناء اتخاذك القرار. تحقق من القائمة مرة أخرى.", "روابط القائمة المتأثرة:", "تم تحديث روابط القائمة:", "تم النشر، لكن هذه العناصر لن تظهر بشكل صحيح على الموقع المباشر:", "سيُنقل إلى سلة المهملات على الموقع المباشر", "غيّر شخص آخر هذا أثناء تحريرك. لم تُحفظ تغييراتك. انسخ ما تريد الاحتفاظ به، ثم أعد التحميل لرؤية نسخته.", "يبقى مستلمو إشعارات النماذج محليين في كل موقع؛ نسخ النموذج لا ينسخ المستلمين."],
  ja: ["コンテンツを公開", "投稿、ページ、メディアを公開サイトに送信します。デプロイはコードを出荷し、公開はコンテンツを出荷します。", "公開サイトで編集されたものは、公開サイトで上書きにチェックを入れない限りスキップされます。", "公開先", "サイトを選択…", "公開先", "公開できるすべての項目を公開", "項目", "どうなるか", "公開対象", "変更なし", "スキップ", "壊れた画像参照", "⚠ 画像を利用できません", "置換", "削除", "ウィジェットを読み込んでいます…", "壊れたウィジェット参照", "⚠ ウィジェットを利用できません", "変更", "ウィジェットを挿入", "スタイル", "公開サイトで上書き", "公開サイト上の何かを置き換えられる項目をすべて上書き", "の移動先:", "チェックした項目は公開サイト上のものを置き換えますが、ゴミ箱または履歴から復元できます。", "決定している間に変更されました。リストをもう一度確認してください。", "影響を受けるメニューリンク:", "更新されたメニューリンク:", "公開しましたが、以下は公開サイトで正しく表示されません:", "公開サイトでゴミ箱に移動されます", "編集中に他のユーザーがこれを変更しました。変更は保存されていません。残したい内容をコピーしてから、再読み込みして相手のバージョンを確認してください。", "フォーム通知の受信者は各サイト内にのみ保存されます。フォームをコピーしても受信者はコピーされません。"],
  ko: ["콘텐츠 게시", "게시물, 페이지 및 미디어를 라이브 사이트로 보냅니다. 배포는 코드를 전송하고, 게시는 콘텐츠를 전송합니다.", "라이브 사이트에서 편집된 항목은 라이브 사이트에서 덮어쓰기를 선택하지 않는 한 건너뜁니다.", "게시 위치", "사이트 선택…", "게시 위치", "게시할 수 있는 모든 항목 게시", "항목", "어떻게 되는지", "게시할", "변경 없음", "건너뜀", "손상된 이미지 참조", "⚠ 이미지를 사용할 수 없음", "바꾸기", "제거", "위젯을 불러오는 중…", "손상된 위젯 참조", "⚠ 위젯을 사용할 수 없음", "변경", "위젯 삽입", "스타일", "라이브 사이트에서 덮어쓰기", "라이브 사이트의 항목을 대체할 수 있는 모든 항목 덮어쓰기", "이동 위치:", "선택한 항목은 라이브 사이트의 내용을 대체하며, 휴지통이나 기록에서 계속 복구할 수 있습니다.", "결정하는 동안 변경되었습니다. 목록을 다시 확인하세요.", "영향받는 메뉴 링크:", "업데이트된 메뉴 링크:", "게시되었지만 다음 항목은 라이브 사이트에서 올바르게 표시되지 않습니다:", "라이브 사이트에서 휴지통으로 이동됨", "편집하는 동안 다른 사람이 이 항목을 변경했습니다. 변경 내용이 저장되지 않았습니다. 보관할 내용을 복사한 다음 새로고침하여 상대방의 버전을 확인하세요.", "양식 알림 수신자는 각 사이트에 로컬로 유지됩니다. 양식을 복사해도 수신자는 복사되지 않습니다."],
  pl: ["Opublikuj zawartość", "Wysyła Twoje wpisy, strony i multimedia do działającej witryny. Wdrożenie dostarcza kod; publikacja dostarcza zawartość.", "Wszystko edytowane w działającej witrynie jest pomijane, chyba że zaznaczysz Nadpisz na działającej witrynie.", "Opublikuj w", "Wybierz witrynę…", "Publikowanie w", "Opublikuj każdy element, który można opublikować", "Element", "Co się stanie", "do publikacji", "bez zmian", "pominięto", "Uszkodzone odwołanie do obrazu", "⚠ Obraz niedostępny", "Zastąp", "Usuń", "Ładowanie widżetu…", "Uszkodzone odwołanie do widżetu", "⚠ Widżet niedostępny", "Zmień", "Wstaw widżet", "Styl", "Nadpisz na działającej witrynie", "Nadpisz każdy element, który może zastąpić coś na działającej witrynie", "trafia do", "Zaznaczone elementy zastąpią to, co jest na działającej witrynie, i pozostaną odzyskiwalne z Kosza lub historii.", "zmieniło się, gdy podejmowałeś decyzję. Sprawdź listę ponownie.", "Dotknięte linki menu:", "Zaktualizowane linki menu:", "Opublikowano, ale te elementy nie będą poprawnie wyświetlane w działającej witrynie:", "Zostanie przeniesione do kosza w działającej witrynie", "Ktoś inny zmienił to podczas Twojej edycji. Twoje zmiany nie zostały zapisane. Skopiuj to, co chcesz zachować, a następnie odśwież, aby zobaczyć jego wersję.", "Odbiorcy powiadomień formularzy pozostają lokalni dla każdej witryny; skopiowanie formularza nie kopiuje odbiorców."],
  hu: ["Tartalom közzététele", "Elküldi bejegyzéseit, oldalait és médiáját az éles webhelyre. A telepítés kódot szállít; a közzététel tartalmat szállít.", "Az éles webhelyen szerkesztett elemek kimaradnak, hacsak nem jelöli be a Felülírás az éles webhelyen lehetőséget.", "Közzététel ide", "Válasszon webhelyet…", "Közzététel ide", "Minden közzétehető elem közzététele", "Elem", "Mi történik", "közzétételre", "változatlan", "kihagyva", "Hibás képhivatkozás", "⚠ A kép nem érhető el", "Csere", "Eltávolítás", "Modul betöltése…", "Hibás modulhivatkozás", "⚠ A modul nem érhető el", "Módosítás", "Modul beszúrása", "Stílus", "Felülírás az éles webhelyen", "Minden olyan elem felülírása, amely lecserélhet valamit az éles webhelyen", "áthelyezve ide:", "A kijelölt elemek felülírják az éles webhelyen lévőket, és továbbra is visszaállíthatók a Kukából vagy az előzményekből.", "megváltozott, amíg döntött. Ellenőrizze újra a listát.", "Érintett menülinkek:", "Frissített menülinkek:", "Közzétéve, de ezek nem jelennek meg helyesen az éles webhelyen:", "Az éles webhelyen a kukába kerül", "Valaki más módosította ezt, miközben Ön szerkesztette. A módosításai nem lettek mentve. Másolja ki, amit meg szeretne tartani, majd töltse újra az oldalt a másik verzió megtekintéséhez.", "Az űrlapértesítések címzettjei az egyes webhelyeken helyben maradnak; az űrlap másolása nem másolja át a címzetteket."],
  fr: ["Publier le contenu", "Envoie vos publications, pages et médias vers le site en ligne. Le déploiement livre le code ; la publication livre le contenu.", "Tout élément modifié sur le site en ligne est ignoré, sauf si vous cochez Écraser sur le site en ligne.", "Publier sur", "Choisissez un site…", "Publication sur", "Publier chaque élément publiable", "Élément", "Ce qui se passe", "à publier", "inchangé", "ignoré", "Référence d’image cassée", "⚠ Image indisponible", "Remplacer", "Supprimer", "Chargement du widget…", "Référence de widget cassée", "⚠ Widget indisponible", "Modifier", "Insérer un widget", "Style", "Écraser sur le site en ligne", "Écraser chaque élément pouvant remplacer quelque chose sur le site en ligne", "part vers", "Les éléments cochés remplaceront ce qui se trouve sur le site en ligne, tout en restant récupérables depuis la Corbeille ou l’historique.", "a changé pendant votre décision. Vérifiez à nouveau la liste.", "Liens de menu concernés :", "Liens de menu mis à jour :", "Publié, mais ces éléments ne s’afficheront pas correctement sur le site en ligne :", "Sera placé dans la corbeille sur le site en ligne", "Quelqu'un d'autre a modifié cet élément pendant que vous le modifiiez. Vos modifications n'ont pas été enregistrées. Copiez ce que vous voulez conserver, puis rechargez pour voir sa version.", "Les destinataires des notifications de formulaire restent locaux à chaque site ; copier un formulaire ne copie pas ses destinataires."],
  uk: ["Опублікувати вміст", "Надсилає ваші дописи, сторінки й медіа на робочий сайт. Розгортання постачає код; публікація постачає вміст.", "Усе, що відредаговано на робочому сайті, пропускається, якщо ви не позначите «Перезаписати на робочому сайті».", "Опублікувати до", "Виберіть сайт…", "Публікація до", "Опублікувати кожен елемент, який можна опублікувати", "Елемент", "Що відбувається", "для публікації", "без змін", "пропущено", "Пошкоджене посилання на зображення", "⚠ Зображення недоступне", "Замінити", "Вилучити", "Завантаження віджета…", "Пошкоджене посилання на віджет", "⚠ Віджет недоступний", "Змінити", "Вставити віджет", "Стиль", "Перезаписати на робочому сайті", "Перезаписати кожен елемент, який може замінити щось на робочому сайті", "переміщується до", "Позначені елементи замінять те, що є на робочому сайті, і залишаться відновлюваними з Кошика або історії.", "змінився, поки ви вирішували. Перевірте список ще раз.", "Пов’язані посилання меню:", "Оновлено посилань меню:", "Опубліковано, але це не відображатиметься правильно на робочому сайті:", "Буде переміщено в кошик на робочому сайті", "Хтось інший змінив це, поки ви редагували. Ваші зміни не збережено. Скопіюйте те, що хочете зберегти, а потім перезавантажте сторінку, щоб побачити їхню версію.", "Одержувачі сповіщень форм зберігаються локально на кожному сайті; під час копіювання форми вони не копіюються."],
  tr: ["İçeriği yayımla", "Gönderilerinizi, sayfalarınızı ve medyanızı canlı siteye gönderir. Dağıtım kod gönderir; yayımlama içerik gönderir.", "Canlı sitede düzenlenen her şey, Canlı sitede üzerine yaz seçeneğini işaretlemediğiniz sürece atlanır.", "Şurada yayımla", "Bir site seçin…", "Şurada yayımlanıyor", "Yayımlanabilen her öğeyi yayımla", "Öğe", "Ne olur", "yayımlamak için", "değişmedi", "atlandı", "Bozuk görsel başvurusu", "⚠ Görsel kullanılamıyor", "Değiştir", "Kaldır", "Widget yükleniyor…", "Bozuk widget başvurusu", "⚠ Widget kullanılamıyor", "Değiştir", "Widget ekle", "Stil", "Canlı sitede üzerine yaz", "Canlı sitede bir şeyin yerini alabilecek her öğenin üzerine yaz", "şuraya taşınır:", "İşaretlenen öğeler canlı sitedekilerin yerini alır ve Çöp kutusundan veya geçmişten kurtarılabilir olarak kalır.", "siz karar verirken değişti. Listeyi tekrar kontrol edin.", "Etkilenen menü bağlantıları:", "Güncellenen menü bağlantıları:", "Yayımlandı, ancak bunlar canlı sitede doğru görünmeyecek:", "Canlı sitede çöp kutusuna taşınacak", "Siz düzenlerken başka biri bunu değiştirdi. Değişiklikleriniz kaydedilmedi. Saklamak istediklerinizi kopyalayın, ardından onların sürümünü görmek için yeniden yükleyin.", "Form bildirimlerinin alıcıları her sitede yerel olarak kalır; bir formu kopyalamak alıcıları kopyalamaz."],
  th: ["เผยแพร่เนื้อหา", "ส่งโพสต์ หน้า และสื่อของคุณไปยังเว็บไซต์จริง การปรับใช้ส่งโค้ด; การเผยแพร่ส่งเนื้อหา", "สิ่งใดที่แก้ไขบนเว็บไซต์จริงจะถูกข้ามไป เว้นแต่คุณจะทำเครื่องหมายที่ เขียนทับบนเว็บไซต์จริง", "เผยแพร่ไปยัง", "เลือกเว็บไซต์…", "กำลังเผยแพร่ไปยัง", "เผยแพร่ทุกรายการที่เผยแพร่ได้", "รายการ", "สิ่งที่จะเกิดขึ้น", "เพื่อเผยแพร่", "ไม่เปลี่ยนแปลง", "ถูกข้าม", "การอ้างอิงรูปภาพเสีย", "⚠ รูปภาพไม่พร้อมใช้งาน", "แทนที่", "นำออก", "กำลังโหลดวิดเจ็ต…", "การอ้างอิงวิดเจ็ตเสีย", "⚠ วิดเจ็ตไม่พร้อมใช้งาน", "เปลี่ยน", "แทรกวิดเจ็ต", "สไตล์", "เขียนทับบนเว็บไซต์จริง", "เขียนทับทุกรายการที่สามารถแทนที่สิ่งที่อยู่บนเว็บไซต์จริงได้", "ย้ายไปที่", "รายการที่ทำเครื่องหมายไว้จะแทนที่สิ่งที่อยู่บนเว็บไซต์จริง และยังกู้คืนได้จากถังขยะหรือประวัติ", "มีการเปลี่ยนแปลงระหว่างที่คุณกำลังตัดสินใจ กรุณาตรวจสอบรายการอีกครั้ง", "ลิงก์เมนูที่ได้รับผลกระทบ:", "ลิงก์เมนูที่อัปเดตแล้ว:", "เผยแพร่แล้ว แต่รายการเหล่านี้จะแสดงไม่ถูกต้องบนเว็บไซต์จริง:", "จะถูกย้ายไปยังถังขยะบนเว็บไซต์จริง", "มีผู้อื่นเปลี่ยนแปลงรายการนี้ขณะที่คุณกำลังแก้ไข การเปลี่ยนแปลงของคุณยังไม่ได้บันทึก คัดลอกสิ่งที่คุณต้องการเก็บไว้ แล้วโหลดใหม่เพื่อดูเวอร์ชันของผู้นั้น", "ผู้รับการแจ้งเตือนแบบฟอร์มจะอยู่เฉพาะในแต่ละไซต์ การคัดลอกแบบฟอร์มจะไม่คัดลอกผู้รับไปด้วย"],
  it: ["Pubblica contenuto", "Invia i tuoi post, pagine e contenuti multimediali al sito attivo. La distribuzione invia il codice; la pubblicazione invia il contenuto.", "Qualsiasi elemento modificato sul sito attivo viene ignorato, a meno che tu non selezioni Sovrascrivi sul sito attivo.", "Pubblica su", "Scegli un sito…", "Pubblicazione su", "Pubblica ogni elemento pubblicabile", "Elemento", "Cosa succede", "da pubblicare", "invariato", "ignorato", "Riferimento immagine non valido", "⚠ Immagine non disponibile", "Sostituisci", "Rimuovi", "Caricamento del widget…", "Riferimento widget non valido", "⚠ Widget non disponibile", "Cambia", "Inserisci widget", "Stile", "Sovrascrivi sul sito attivo", "Sovrascrivi ogni elemento che può sostituire qualcosa sul sito attivo", "passa a", "Gli elementi selezionati sostituiranno ciò che si trova sul sito attivo e resteranno recuperabili dal Cestino o dalla cronologia.", "è cambiato mentre stavi decidendo. Controlla di nuovo l'elenco.", "Link di menu interessati:", "Link di menu aggiornati:", "Pubblicato, ma questi elementi non verranno visualizzati correttamente sul sito attivo:", "Verrà spostato nel cestino sul sito attivo", "Qualcun altro ha modificato questo elemento mentre lo stavi modificando. Le tue modifiche non sono state salvate. Copia ciò che vuoi conservare, poi ricarica per vedere la sua versione.", "I destinatari delle notifiche dei moduli restano locali in ciascun sito; copiare un modulo non ne copia i destinatari."],
  hi: ["सामग्री प्रकाशित करें", "आपकी पोस्ट, पेज और मीडिया को लाइव साइट पर भेजता है। परिनियोजन कोड भेजता है; प्रकाशन सामग्री भेजता है।", "लाइव साइट पर संपादित कोई भी चीज़ तब तक छोड़ी जाती है जब तक आप लाइव साइट पर अधिलेखित करें को टिक नहीं करते।", "यहाँ प्रकाशित करें", "साइट चुनें…", "यहाँ प्रकाशित किया जा रहा है", "प्रकाशित की जा सकने वाली हर वस्तु प्रकाशित करें", "आइटम", "क्या होता है", "प्रकाशित करने के लिए", "अपरिवर्तित", "छोड़ा गया", "टूटा हुआ चित्र संदर्भ", "⚠ चित्र उपलब्ध नहीं है", "बदलें", "हटाएँ", "विजेट लोड हो रहा है…", "टूटा हुआ विजेट संदर्भ", "⚠ विजेट उपलब्ध नहीं है", "बदलें", "विजेट डालें", "स्टाइल", "लाइव साइट पर अधिलेखित करें", "हर उस वस्तु को अधिलेखित करें जो लाइव साइट पर किसी चीज़ की जगह ले सकती है", "यहाँ जाता है:", "चिह्नित वस्तुएं लाइव साइट पर मौजूद चीज़ों की जगह लेंगी, और ट्रैश या इतिहास से पुनर्प्राप्त की जा सकेंगी।", "आपके निर्णय लेने के दौरान बदल गया। सूची फिर से जांचें।", "प्रभावित मेनू लिंक:", "अपडेट किए गए मेनू लिंक:", "प्रकाशित हो गया, लेकिन ये लाइव साइट पर सही ढंग से नहीं दिखेंगे:", "लाइव साइट पर ट्रैश में चला जाएगा", "आपके संपादन के दौरान किसी और ने इसे बदल दिया। आपके बदलाव सहेजे नहीं गए। जो रखना चाहते हैं उसे कॉपी करें, फिर उनका संस्करण देखने के लिए पुनः लोड करें।", "फ़ॉर्म सूचनाओं के प्राप्तकर्ता हर साइट पर स्थानीय रहते हैं; फ़ॉर्म की प्रतिलिपि बनाने से प्राप्तकर्ताओं की प्रतिलिपि नहीं बनती।"],
  ur: ["مواد شائع کریں", "آپ کی پوسٹس، صفحات اور میڈیا کو لائیو سائٹ پر بھیجتا ہے۔ تعیناتی کوڈ بھیجتی ہے؛ اشاعت مواد بھیجتی ہے۔", "لائیو سائٹ پر ترمیم شدہ ہر چیز اس وقت تک چھوڑ دی جاتی ہے جب تک آپ لائیو سائٹ پر اوور رائٹ کریں کو نشان زد نہ کریں۔", "یہاں شائع کریں", "ایک سائٹ منتخب کریں…", "یہاں شائع ہو رہا ہے", "ہر قابلِ اشاعت آئٹم شائع کریں", "آئٹم", "کیا ہوتا ہے", "شائع کرنے کے لیے", "بغیر تبدیلی", "چھوڑ دیا گیا", "خراب تصویری حوالہ", "⚠ تصویر دستیاب نہیں", "بدلیں", "ہٹائیں", "وِجٹ لوڈ ہو رہا ہے…", "خراب وِجٹ حوالہ", "⚠ وِجٹ دستیاب نہیں", "تبدیل کریں", "وِجٹ داخل کریں", "اسٹائل", "لائیو سائٹ پر اوور رائٹ کریں", "ہر اس آئٹم کو اوور رائٹ کریں جو لائیو سائٹ پر کسی چیز کی جگہ لے سکتا ہے", "یہاں منتقل ہوتا ہے:", "نشان زدہ آئٹمز لائیو سائٹ پر موجود چیزوں کی جگہ لے لیں گے، اور ردی کی ٹوکری یا تاریخ سے بازیافت کیے جا سکیں گے۔", "آپ کے فیصلہ کرنے کے دوران تبدیل ہو گیا۔ فہرست دوبارہ چیک کریں۔", "متاثرہ مینو لنکس:", "اپ ڈیٹ شدہ مینو لنکس:", "شائع ہو گیا، لیکن یہ لائیو سائٹ پر درست طریقے سے نہیں دکھیں گے:", "لائیو سائٹ پر ردی کی ٹوکری میں چلا جائے گا", "آپ کے ترمیم کرنے کے دوران کسی اور نے اسے تبدیل کر دیا۔ آپ کی تبدیلیاں محفوظ نہیں ہوئیں۔ جو کچھ رکھنا چاہتے ہیں اسے کاپی کریں، پھر ان کا ورژن دیکھنے کے لیے دوبارہ لوڈ کریں۔", "فارم کی اطلاعات کے وصول کنندگان ہر سائٹ پر مقامی رہتے ہیں؛ فارم کاپی کرنے سے وصول کنندگان کاپی نہیں ہوتے۔"],
  bn: ["বিষয়বস্তু প্রকাশ করুন", "আপনার পোস্ট, পৃষ্ঠা এবং মিডিয়া লাইভ সাইটে পাঠায়। ডিপ্লয় কোড পাঠায়; প্রকাশনা বিষয়বস্তু পাঠায়।", "লাইভ সাইটে সম্পাদিত যেকোনো কিছু এড়িয়ে যাওয়া হয়, যদি না আপনি লাইভ সাইটে ওভাররাইট করুন টিক দেন।", "এতে প্রকাশ করুন", "একটি সাইট বেছে নিন…", "এতে প্রকাশ করা হচ্ছে", "প্রকাশ করা যায় এমন প্রতিটি আইটেম প্রকাশ করুন", "আইটেম", "কী ঘটে", "প্রকাশ করতে", "অপরিবর্তিত", "এড়িয়ে গেছে", "ভাঙা চিত্র রেফারেন্স", "⚠ চিত্র উপলভ্য নয়", "প্রতিস্থাপন", "সরান", "উইজেট লোড হচ্ছে…", "ভাঙা উইজেট রেফারেন্স", "⚠ উইজেট উপলভ্য নয়", "পরিবর্তন করুন", "উইজেট সন্নিবেশ করুন", "স্টাইল", "লাইভ সাইটে ওভাররাইট করুন", "লাইভ সাইটে এমন প্রতিটি আইটেম ওভাররাইট করুন যা কিছু প্রতিস্থাপন করতে পারে", "এখানে চলে যায়:", "টিক দেওয়া আইটেমগুলো লাইভ সাইটে থাকা জিনিস প্রতিস্থাপন করবে, এবং ট্র্যাশ বা ইতিহাস থেকে পুনরুদ্ধারযোগ্য থাকবে।", "আপনি সিদ্ধান্ত নেওয়ার সময় পরিবর্তিত হয়েছে। তালিকাটি আবার পরীক্ষা করুন।", "প্রভাবিত মেনু লিঙ্কসমূহ:", "আপডেট হওয়া মেনু লিঙ্ক:", "প্রকাশিত হয়েছে, কিন্তু এগুলো লাইভ সাইটে সঠিকভাবে দেখাবে না:", "লাইভ সাইটে ট্র্যাশে সরানো হবে", "আপনি সম্পাদনা করার সময় অন্য কেউ এটি পরিবর্তন করেছেন। আপনার পরিবর্তনগুলি সংরক্ষিত হয়নি। যা রাখতে চান তা কপি করুন, তারপর তাদের সংস্করণ দেখতে আবার লোড করুন।", "ফর্মের বিজ্ঞপ্তির প্রাপকেরা প্রতিটি সাইটে স্থানীয়ভাবে থাকে; ফর্ম কপি করলে প্রাপকদের কপি করা হয় না।"],
};

const COMMON_EXTRA_I18N: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(COMMON_EXTRA_VALUES).map(([locale, values]) => [locale, Object.fromEntries(COMMON_EXTRA_KEYS.map((key, index) => {
    return [key, values[index]!];
  }))]),
);

/** "Wrap: on"/"Wrap: off" for every read-only code viewer (plugin files, theme templates). Moved here
 *  from plugins-i18n on 2026-10-10 when the template viewer got the same toggle. */
const CODE_WRAP_I18N: Record<string, Record<string, string>> = {
  "ar": { "Wrap: on": "الالتفاف: مفعّل", "Wrap: off": "الالتفاف: معطّل" },
  "bn": { "Wrap: on": "র‍্যাপ: চালু", "Wrap: off": "র‍্যাপ: বন্ধ" },
  "de": { "Wrap: on": "Umbruch: an", "Wrap: off": "Umbruch: aus" },
  "es": { "Wrap: on": "Ajuste: activado", "Wrap: off": "Ajuste: desactivado" },
  "fa": { "Wrap: on": "پیچش خط: روشن", "Wrap: off": "پیچش خط: خاموش" },
  "fr": { "Wrap: on": "Retour à la ligne : activé", "Wrap: off": "Retour à la ligne : désactivé" },
  "hi": { "Wrap: on": "रैप: चालू", "Wrap: off": "रैप: बंद" },
  "hu": { "Wrap: on": "Tördelés: be", "Wrap: off": "Tördelés: ki" },
  "id": { "Wrap: on": "Bungkus: aktif", "Wrap: off": "Bungkus: nonaktif" },
  "it": { "Wrap: on": "A capo: attivo", "Wrap: off": "A capo: disattivo" },
  "ja": { "Wrap: on": "折り返し: オン", "Wrap: off": "折り返し: オフ" },
  "ko": { "Wrap: on": "줄 바꿈: 켜짐", "Wrap: off": "줄 바꿈: 꺼짐" },
  "pl": { "Wrap: on": "Zawijanie: wł.", "Wrap: off": "Zawijanie: wył." },
  "pt-BR": { "Wrap: on": "Quebra de linha: ativada", "Wrap: off": "Quebra de linha: desativada" },
  "ru": { "Wrap: on": "Перенос: вкл.", "Wrap: off": "Перенос: выкл." },
  "th": { "Wrap: on": "ตัดบรรทัด: เปิด", "Wrap: off": "ตัดบรรทัด: ปิด" },
  "tr": { "Wrap: on": "Satır kaydırma: açık", "Wrap: off": "Satır kaydırma: kapalı" },
  "uk": { "Wrap: on": "Перенесення: увімк.", "Wrap: off": "Перенесення: вимк." },
  "ur": { "Wrap: on": "لپیٹ: آن", "Wrap: off": "لپیٹ: آف" },
  "zh-CN": { "Wrap: on": "换行：开", "Wrap: off": "换行：关" },
  "zh-TW": { "Wrap: on": "換行：開", "Wrap: off": "換行：關" },
};

const DRAFT_RECOVERY_I18N: Record<string, Record<string, string>> = {
  "es": {
    "Restore unsaved changes from": "Restaurar cambios sin guardar de",
    "Server content is newer.": "El contenido del servidor es más reciente.",
    "Local changes are newer.": "Los cambios locales son más recientes.",
    "Both copies have the same timestamp.": "Ambas copias tienen la misma fecha."
  },
  "de": {
    "Restore unsaved changes from": "Ungespeicherte Änderungen wiederherstellen vom",
    "Server content is newer.": "Der Serverinhalt ist neuer.",
    "Local changes are newer.": "Die lokalen Änderungen sind neuer.",
    "Both copies have the same timestamp.": "Beide Kopien haben denselben Zeitstempel."
  },
  "it": {
    "Restore unsaved changes from": "Ripristina modifiche non salvate del",
    "Server content is newer.": "Il contenuto del server è più recente.",
    "Local changes are newer.": "Le modifiche locali sono più recenti.",
    "Both copies have the same timestamp.": "Le due copie hanno la stessa data."
  },
  "zh-CN": {
    "Restore unsaved changes from": "恢复未保存的更改，时间：",
    "Server content is newer.": "服务器内容较新。",
    "Local changes are newer.": "本地更改较新。",
    "Both copies have the same timestamp.": "两份副本的时间相同。"
  },
  "zh-TW": {
    "Restore unsaved changes from": "還原未儲存的變更，時間：",
    "Server content is newer.": "伺服器內容較新。",
    "Local changes are newer.": "本機變更較新。",
    "Both copies have the same timestamp.": "兩份副本的時間相同。"
  },
  "ar": {
    "Restore unsaved changes from": "استعادة التغييرات غير المحفوظة من",
    "Server content is newer.": "محتوى الخادم أحدث.",
    "Local changes are newer.": "التغييرات المحلية أحدث.",
    "Both copies have the same timestamp.": "النسختان لهما الوقت نفسه."
  },
  "fa": {
    "Restore unsaved changes from": "بازیابی تغییرات ذخیره‌نشده از",
    "Server content is newer.": "محتوای سرور جدیدتر است.",
    "Local changes are newer.": "تغییرات محلی جدیدتر است.",
    "Both copies have the same timestamp.": "زمان هر دو نسخه یکسان است."
  },
  "ru": {
    "Restore unsaved changes from": "Восстановить несохранённые изменения от",
    "Server content is newer.": "Содержимое сервера новее.",
    "Local changes are newer.": "Локальные изменения новее.",
    "Both copies have the same timestamp.": "Время обеих копий совпадает."
  },
  "ja": {
    "Restore unsaved changes from": "未保存の変更を復元：",
    "Server content is newer.": "サーバーの内容の方が新しいです。",
    "Local changes are newer.": "ローカルの変更の方が新しいです。",
    "Both copies have the same timestamp.": "両方のコピーの日時は同じです。"
  },
  "id": {
    "Restore unsaved changes from": "Pulihkan perubahan yang belum disimpan dari",
    "Server content is newer.": "Konten server lebih baru.",
    "Local changes are newer.": "Perubahan lokal lebih baru.",
    "Both copies have the same timestamp.": "Kedua salinan memiliki waktu yang sama."
  },
  "pt-BR": {
    "Restore unsaved changes from": "Restaurar alterações não salvas de",
    "Server content is newer.": "O conteúdo do servidor é mais recente.",
    "Local changes are newer.": "As alterações locais são mais recentes.",
    "Both copies have the same timestamp.": "As duas cópias têm a mesma data."
  },
  "ko": {
    "Restore unsaved changes from": "저장하지 않은 변경 사항 복원:",
    "Server content is newer.": "서버 내용이 더 최신입니다.",
    "Local changes are newer.": "로컬 변경 사항이 더 최신입니다.",
    "Both copies have the same timestamp.": "두 사본의 시간이 같습니다."
  },
  "pl": {
    "Restore unsaved changes from": "Przywróć niezapisane zmiany z",
    "Server content is newer.": "Treść na serwerze jest nowsza.",
    "Local changes are newer.": "Lokalne zmiany są nowsze.",
    "Both copies have the same timestamp.": "Obie kopie mają ten sam czas."
  },
  "hu": {
    "Restore unsaved changes from": "Mentetlen módosítások visszaállítása innen:",
    "Server content is newer.": "A szerveren lévő tartalom újabb.",
    "Local changes are newer.": "A helyi módosítások újabbak.",
    "Both copies have the same timestamp.": "A két példány időpontja azonos."
  },
  "fr": {
    "Restore unsaved changes from": "Restaurer les modifications non enregistrées du",
    "Server content is newer.": "Le contenu du serveur est plus récent.",
    "Local changes are newer.": "Les modifications locales sont plus récentes.",
    "Both copies have the same timestamp.": "Les deux copies ont la même date."
  },
  "uk": {
    "Restore unsaved changes from": "Відновити незбережені зміни від",
    "Server content is newer.": "Вміст сервера новіший.",
    "Local changes are newer.": "Локальні зміни новіші.",
    "Both copies have the same timestamp.": "Час обох копій однаковий."
  },
  "tr": {
    "Restore unsaved changes from": "Kaydedilmemiş değişiklikleri geri yükle:",
    "Server content is newer.": "Sunucu içeriği daha yeni.",
    "Local changes are newer.": "Yerel değişiklikler daha yeni.",
    "Both copies have the same timestamp.": "İki kopyanın zamanı aynı."
  },
  "th": {
    "Restore unsaved changes from": "กู้คืนการเปลี่ยนแปลงที่ยังไม่ได้บันทึกจาก",
    "Server content is newer.": "เนื้อหาบนเซิร์ฟเวอร์ใหม่กว่า",
    "Local changes are newer.": "การเปลี่ยนแปลงในเครื่องใหม่กว่า",
    "Both copies have the same timestamp.": "สำเนาทั้งสองมีเวลาเดียวกัน"
  },
  "hi": {
    "Restore unsaved changes from": "इस समय के असहेजे बदलाव बहाल करें:",
    "Server content is newer.": "सर्वर की सामग्री नई है।",
    "Local changes are newer.": "स्थानीय बदलाव नए हैं।",
    "Both copies have the same timestamp.": "दोनों प्रतियों का समय समान है।"
  },
  "ur": {
    "Restore unsaved changes from": "اس وقت کی غیر محفوظ تبدیلیاں بحال کریں:",
    "Server content is newer.": "سرور کا مواد زیادہ نیا ہے۔",
    "Local changes are newer.": "مقامی تبدیلیاں زیادہ نئی ہیں۔",
    "Both copies have the same timestamp.": "دونوں نقول کا وقت یکساں ہے۔"
  },
  "bn": {
    "Restore unsaved changes from": "এই সময়ের অসংরক্ষিত পরিবর্তন পুনরুদ্ধার করুন:",
    "Server content is newer.": "সার্ভারের বিষয়বস্তু নতুন।",
    "Local changes are newer.": "স্থানীয় পরিবর্তনগুলি নতুন।",
    "Both copies have the same timestamp.": "দুটি কপির সময় একই।"
  }
};

const BUILT_IN_I18N: Record<keyof typeof BASE_COMMON_I18N, string> = {
  "es": "Integrado",
  "de": "Integriert",
  "it": "Integrato",
  "zh-CN": "内置",
  "zh-TW": "內建",
  "ar": "مدمج",
  "fa": "داخلی",
  "ru": "Встроенное",
  "ja": "組み込み",
  "id": "Bawaan",
  "pt-BR": "Integrado",
  "ko": "내장",
  "pl": "Wbudowane",
  "hu": "Beépített",
  "fr": "Intégré",
  "uk": "Вбудоване",
  "tr": "Yerleşik",
  "th": "ในตัว",
  "hi": "अंतर्निहित",
  "ur": "بلٹ اِن",
  "bn": "অন্তর্নির্মিত"
};

/** The titled "could not load" box every admin screen shows when its first read fails. */
const LOAD_FAILURE_I18N: Record<string, Record<string, string>> = {
  "es": {"Try again": "Reintentar", "Trying again…": "Reintentando…", "Could not load posts.": "No se pudieron cargar las entradas.", "Could not load pages.": "No se pudieron cargar las páginas.", "Could not load this page.": "No se pudo cargar esta página.", "Could not load media.": "No se pudo cargar el contenido multimedia.", "Could not load content types.": "No se pudieron cargar los tipos de contenido.", "Could not load entries.": "No se pudieron cargar los registros.", "Could not load cookie consent.": "No se pudo cargar el consentimiento de cookies.", "Could not load plugins.": "No se pudieron cargar los plugins.", "Could not load taxonomies.": "No se pudieron cargar las taxonomías.", "Could not load menus.": "No se pudieron cargar los menús.", "Could not load this menu.": "No se pudo cargar este menú.", "Could not load analytics.": "No se pudieron cargar las analíticas.", "Could not load the database timeline.": "No se pudo cargar la cronología de la base de datos.", "Could not check readiness.": "No se pudo comprobar la preparación.", "Could not load saved settings.": "No se pudieron cargar los ajustes guardados."},
  "de": {"Try again": "Erneut versuchen", "Trying again…": "Neuer Versuch…", "Could not load posts.": "Beiträge konnten nicht geladen werden.", "Could not load pages.": "Seiten konnten nicht geladen werden.", "Could not load this page.": "Diese Seite konnte nicht geladen werden.", "Could not load media.": "Medien konnten nicht geladen werden.", "Could not load content types.": "Inhaltstypen konnten nicht geladen werden.", "Could not load entries.": "Einträge konnten nicht geladen werden.", "Could not load cookie consent.": "Die Cookie-Einwilligung konnte nicht geladen werden.", "Could not load plugins.": "Plugins konnten nicht geladen werden.", "Could not load taxonomies.": "Taxonomien konnten nicht geladen werden.", "Could not load menus.": "Menüs konnten nicht geladen werden.", "Could not load this menu.": "Dieses Menü konnte nicht geladen werden.", "Could not load analytics.": "Die Analysedaten konnten nicht geladen werden.", "Could not load the database timeline.": "Der Datenbankverlauf konnte nicht geladen werden.", "Could not check readiness.": "Die Bereitschaft konnte nicht geprüft werden.", "Could not load saved settings.": "Gespeicherte Einstellungen konnten nicht geladen werden."},
  "it": {"Try again": "Riprova", "Trying again…": "Nuovo tentativo…", "Could not load posts.": "Impossibile caricare gli articoli.", "Could not load pages.": "Impossibile caricare le pagine.", "Could not load this page.": "Impossibile caricare questa pagina.", "Could not load media.": "Impossibile caricare i contenuti multimediali.", "Could not load content types.": "Impossibile caricare i tipi di contenuto.", "Could not load entries.": "Impossibile caricare le voci.", "Could not load cookie consent.": "Impossibile caricare il consenso ai cookie.", "Could not load plugins.": "Impossibile caricare i plugin.", "Could not load taxonomies.": "Impossibile caricare le tassonomie.", "Could not load menus.": "Impossibile caricare i menu.", "Could not load this menu.": "Impossibile caricare questo menu.", "Could not load analytics.": "Impossibile caricare le statistiche.", "Could not load the database timeline.": "Impossibile caricare la cronologia del database.", "Could not check readiness.": "Impossibile verificare se è tutto pronto.", "Could not load saved settings.": "Impossibile caricare le impostazioni salvate."},
  "zh-CN": {"Try again": "重试", "Trying again…": "正在重试…", "Could not load posts.": "无法加载文章。", "Could not load pages.": "无法加载页面。", "Could not load this page.": "无法加载此页面。", "Could not load media.": "无法加载媒体。", "Could not load content types.": "无法加载内容类型。", "Could not load entries.": "无法加载条目。", "Could not load cookie consent.": "无法加载 Cookie 同意设置。", "Could not load plugins.": "无法加载插件。", "Could not load taxonomies.": "无法加载分类法。", "Could not load menus.": "无法加载菜单。", "Could not load this menu.": "无法加载此菜单。", "Could not load analytics.": "无法加载分析数据。", "Could not load the database timeline.": "无法加载数据库时间线。", "Could not check readiness.": "无法检查就绪状态。", "Could not load saved settings.": "无法加载已保存的设置。"},
  "zh-TW": {"Try again": "重試", "Trying again…": "正在重試…", "Could not load posts.": "無法載入文章。", "Could not load pages.": "無法載入頁面。", "Could not load this page.": "無法載入此頁面。", "Could not load media.": "無法載入媒體。", "Could not load content types.": "無法載入內容類型。", "Could not load entries.": "無法載入項目。", "Could not load cookie consent.": "無法載入 Cookie 同意設定。", "Could not load plugins.": "無法載入外掛程式。", "Could not load taxonomies.": "無法載入分類法。", "Could not load menus.": "無法載入選單。", "Could not load this menu.": "無法載入此選單。", "Could not load analytics.": "無法載入分析資料。", "Could not load the database timeline.": "無法載入資料庫時間軸。", "Could not check readiness.": "無法檢查就緒狀態。", "Could not load saved settings.": "無法載入已儲存的設定。"},
  "ar": {"Try again": "حاول مرة أخرى", "Trying again…": "جارٍ إعادة المحاولة…", "Could not load posts.": "تعذّر تحميل المقالات.", "Could not load pages.": "تعذّر تحميل الصفحات.", "Could not load this page.": "تعذّر تحميل هذه الصفحة.", "Could not load media.": "تعذّر تحميل الوسائط.", "Could not load content types.": "تعذّر تحميل أنواع المحتوى.", "Could not load entries.": "تعذّر تحميل الإدخالات.", "Could not load cookie consent.": "تعذّر تحميل إعدادات الموافقة على ملفات تعريف الارتباط.", "Could not load plugins.": "تعذّر تحميل الإضافات.", "Could not load taxonomies.": "تعذّر تحميل التصنيفات.", "Could not load menus.": "تعذّر تحميل القوائم.", "Could not load this menu.": "تعذّر تحميل هذه القائمة.", "Could not load analytics.": "تعذّر تحميل التحليلات.", "Could not load the database timeline.": "تعذّر تحميل المخطط الزمني لقاعدة البيانات.", "Could not check readiness.": "تعذّر التحقق من الجاهزية.", "Could not load saved settings.": "تعذّر تحميل الإعدادات المحفوظة."},
  "fa": {"Try again": "تلاش دوباره", "Trying again…": "در حال تلاش دوباره…", "Could not load posts.": "نوشته‌ها بارگیری نشدند.", "Could not load pages.": "برگه‌ها بارگیری نشدند.", "Could not load this page.": "این برگه بارگیری نشد.", "Could not load media.": "رسانه‌ها بارگیری نشدند.", "Could not load content types.": "انواع محتوا بارگیری نشدند.", "Could not load entries.": "ورودی‌ها بارگیری نشدند.", "Could not load cookie consent.": "تنظیمات رضایت کوکی بارگیری نشد.", "Could not load plugins.": "افزونه‌ها بارگذاری نشدند.", "Could not load taxonomies.": "طبقه‌بندی‌ها بارگذاری نشدند.", "Could not load menus.": "منوها بارگذاری نشدند.", "Could not load this menu.": "این منو بارگذاری نشد.", "Could not load analytics.": "داده‌های تحلیلی بارگذاری نشدند.", "Could not load the database timeline.": "خط زمانی پایگاه داده بارگذاری نشد.", "Could not check readiness.": "بررسی آمادگی ممکن نشد.", "Could not load saved settings.": "تنظیمات ذخیره‌شده بارگذاری نشدند."},
  "ru": {"Try again": "Повторить", "Trying again…": "Повторная попытка…", "Could not load posts.": "Не удалось загрузить записи.", "Could not load pages.": "Не удалось загрузить страницы.", "Could not load this page.": "Не удалось загрузить эту страницу.", "Could not load media.": "Не удалось загрузить медиафайлы.", "Could not load content types.": "Не удалось загрузить типы контента.", "Could not load entries.": "Не удалось загрузить элементы.", "Could not load cookie consent.": "Не удалось загрузить настройки согласия на cookie.", "Could not load plugins.": "Не удалось загрузить плагины.", "Could not load taxonomies.": "Не удалось загрузить таксономии.", "Could not load menus.": "Не удалось загрузить меню.", "Could not load this menu.": "Не удалось загрузить это меню.", "Could not load analytics.": "Не удалось загрузить аналитику.", "Could not load the database timeline.": "Не удалось загрузить хронологию базы данных.", "Could not check readiness.": "Не удалось проверить готовность.", "Could not load saved settings.": "Не удалось загрузить сохранённые настройки."},
  "ja": {"Try again": "再試行", "Trying again…": "再試行しています…", "Could not load posts.": "投稿を読み込めませんでした。", "Could not load pages.": "固定ページを読み込めませんでした。", "Could not load this page.": "このページを読み込めませんでした。", "Could not load media.": "メディアを読み込めませんでした。", "Could not load content types.": "コンテンツタイプを読み込めませんでした。", "Could not load entries.": "エントリを読み込めませんでした。", "Could not load cookie consent.": "Cookie 同意の設定を読み込めませんでした。", "Could not load plugins.": "プラグインを読み込めませんでした。", "Could not load taxonomies.": "タクソノミーを読み込めませんでした。", "Could not load menus.": "メニューを読み込めませんでした。", "Could not load this menu.": "このメニューを読み込めませんでした。", "Could not load analytics.": "アナリティクスを読み込めませんでした。", "Could not load the database timeline.": "データベースのタイムラインを読み込めませんでした。", "Could not check readiness.": "準備状況を確認できませんでした。", "Could not load saved settings.": "保存済みの設定を読み込めませんでした。"},
  "id": {"Try again": "Coba lagi", "Trying again…": "Mencoba lagi…", "Could not load posts.": "Tidak dapat memuat pos.", "Could not load pages.": "Tidak dapat memuat halaman.", "Could not load this page.": "Tidak dapat memuat halaman ini.", "Could not load media.": "Tidak dapat memuat media.", "Could not load content types.": "Tidak dapat memuat tipe konten.", "Could not load entries.": "Tidak dapat memuat entri.", "Could not load cookie consent.": "Tidak dapat memuat persetujuan cookie.", "Could not load plugins.": "Tidak dapat memuat plugin.", "Could not load taxonomies.": "Tidak dapat memuat taksonomi.", "Could not load menus.": "Tidak dapat memuat menu.", "Could not load this menu.": "Tidak dapat memuat menu ini.", "Could not load analytics.": "Tidak dapat memuat analitik.", "Could not load the database timeline.": "Tidak dapat memuat linimasa basis data.", "Could not check readiness.": "Tidak dapat memeriksa kesiapan.", "Could not load saved settings.": "Tidak dapat memuat pengaturan tersimpan."},
  "pt-BR": {"Try again": "Tentar novamente", "Trying again…": "Tentando novamente…", "Could not load posts.": "Não foi possível carregar os posts.", "Could not load pages.": "Não foi possível carregar as páginas.", "Could not load this page.": "Não foi possível carregar esta página.", "Could not load media.": "Não foi possível carregar a mídia.", "Could not load content types.": "Não foi possível carregar os tipos de conteúdo.", "Could not load entries.": "Não foi possível carregar os itens.", "Could not load cookie consent.": "Não foi possível carregar o consentimento de cookies.", "Could not load plugins.": "Não foi possível carregar os plugins.", "Could not load taxonomies.": "Não foi possível carregar as taxonomias.", "Could not load menus.": "Não foi possível carregar os menus.", "Could not load this menu.": "Não foi possível carregar este menu.", "Could not load analytics.": "Não foi possível carregar as análises.", "Could not load the database timeline.": "Não foi possível carregar a linha do tempo do banco de dados.", "Could not check readiness.": "Não foi possível verificar a prontidão.", "Could not load saved settings.": "Não foi possível carregar as configurações salvas."},
  "ko": {"Try again": "다시 시도", "Trying again…": "다시 시도하는 중…", "Could not load posts.": "글을 불러올 수 없습니다.", "Could not load pages.": "페이지 목록을 불러올 수 없습니다.", "Could not load this page.": "이 페이지를 불러올 수 없습니다.", "Could not load media.": "미디어를 불러올 수 없습니다.", "Could not load content types.": "콘텐츠 유형을 불러올 수 없습니다.", "Could not load entries.": "항목을 불러올 수 없습니다.", "Could not load cookie consent.": "쿠키 동의 설정을 불러올 수 없습니다.", "Could not load plugins.": "플러그인을 불러올 수 없습니다.", "Could not load taxonomies.": "분류 체계를 불러올 수 없습니다.", "Could not load menus.": "메뉴를 불러올 수 없습니다.", "Could not load this menu.": "이 메뉴를 불러올 수 없습니다.", "Could not load analytics.": "분석 데이터를 불러올 수 없습니다.", "Could not load the database timeline.": "데이터베이스 타임라인을 불러올 수 없습니다.", "Could not check readiness.": "준비 상태를 확인할 수 없습니다.", "Could not load saved settings.": "저장된 설정을 불러올 수 없습니다."},
  "pl": {"Try again": "Spróbuj ponownie", "Trying again…": "Ponawianie próby…", "Could not load posts.": "Nie udało się wczytać wpisów.", "Could not load pages.": "Nie udało się wczytać stron.", "Could not load this page.": "Nie udało się wczytać tej strony.", "Could not load media.": "Nie udało się wczytać multimediów.", "Could not load content types.": "Nie udało się wczytać typów treści.", "Could not load entries.": "Nie udało się wczytać pozycji.", "Could not load cookie consent.": "Nie udało się wczytać zgody na pliki cookie.", "Could not load plugins.": "Nie udało się wczytać wtyczek.", "Could not load taxonomies.": "Nie udało się wczytać taksonomii.", "Could not load menus.": "Nie udało się wczytać menu.", "Could not load this menu.": "Nie udało się wczytać tego menu.", "Could not load analytics.": "Nie udało się wczytać analityki.", "Could not load the database timeline.": "Nie udało się wczytać osi czasu bazy danych.", "Could not check readiness.": "Nie udało się sprawdzić gotowości.", "Could not load saved settings.": "Nie udało się wczytać zapisanych ustawień."},
  "hu": {"Try again": "Újrapróbálás", "Trying again…": "Újrapróbálás folyamatban…", "Could not load posts.": "Nem sikerült betölteni a bejegyzéseket.", "Could not load pages.": "Nem sikerült betölteni az oldalakat.", "Could not load this page.": "Nem sikerült betölteni ezt az oldalt.", "Could not load media.": "Nem sikerült betölteni a médiafájlokat.", "Could not load content types.": "Nem sikerült betölteni a tartalomtípusokat.", "Could not load entries.": "Nem sikerült betölteni az elemeket.", "Could not load cookie consent.": "Nem sikerült betölteni a sütihozzájárulást.", "Could not load plugins.": "A bővítmények nem tölthetők be.", "Could not load taxonomies.": "A taxonómiák nem tölthetők be.", "Could not load menus.": "A menük nem tölthetők be.", "Could not load this menu.": "Ez a menü nem tölthető be.", "Could not load analytics.": "Az analitika nem tölthető be.", "Could not load the database timeline.": "Az adatbázis idővonala nem tölthető be.", "Could not check readiness.": "A készenlét nem ellenőrizhető.", "Could not load saved settings.": "A mentett beállítások nem tölthetők be."},
  "fr": {"Try again": "Réessayer", "Trying again…": "Nouvelle tentative…", "Could not load posts.": "Impossible de charger les articles.", "Could not load pages.": "Impossible de charger les pages.", "Could not load this page.": "Impossible de charger cette page.", "Could not load media.": "Impossible de charger les médias.", "Could not load content types.": "Impossible de charger les types de contenu.", "Could not load entries.": "Impossible de charger les entrées.", "Could not load cookie consent.": "Impossible de charger le consentement aux cookies.", "Could not load plugins.": "Impossible de charger les extensions.", "Could not load taxonomies.": "Impossible de charger les taxonomies.", "Could not load menus.": "Impossible de charger les menus.", "Could not load this menu.": "Impossible de charger ce menu.", "Could not load analytics.": "Impossible de charger les statistiques.", "Could not load the database timeline.": "Impossible de charger la chronologie de la base de données.", "Could not check readiness.": "Impossible de vérifier l’état de préparation.", "Could not load saved settings.": "Impossible de charger les réglages enregistrés."},
  "uk": {"Try again": "Спробувати ще раз", "Trying again…": "Повторна спроба…", "Could not load posts.": "Не вдалося завантажити дописи.", "Could not load pages.": "Не вдалося завантажити сторінки.", "Could not load this page.": "Не вдалося завантажити цю сторінку.", "Could not load media.": "Не вдалося завантажити медіафайли.", "Could not load content types.": "Не вдалося завантажити типи вмісту.", "Could not load entries.": "Не вдалося завантажити записи.", "Could not load cookie consent.": "Не вдалося завантажити налаштування згоди на cookie.", "Could not load plugins.": "Не вдалося завантажити плагіни.", "Could not load taxonomies.": "Не вдалося завантажити таксономії.", "Could not load menus.": "Не вдалося завантажити меню.", "Could not load this menu.": "Не вдалося завантажити це меню.", "Could not load analytics.": "Не вдалося завантажити аналітику.", "Could not load the database timeline.": "Не вдалося завантажити хронологію бази даних.", "Could not check readiness.": "Не вдалося перевірити готовність.", "Could not load saved settings.": "Не вдалося завантажити збережені налаштування."},
  "tr": {"Try again": "Tekrar dene", "Trying again…": "Tekrar deneniyor…", "Could not load posts.": "Yazılar yüklenemedi.", "Could not load pages.": "Sayfalar yüklenemedi.", "Could not load this page.": "Bu sayfa yüklenemedi.", "Could not load media.": "Medya yüklenemedi.", "Could not load content types.": "İçerik türleri yüklenemedi.", "Could not load entries.": "Kayıtlar yüklenemedi.", "Could not load cookie consent.": "Çerez onayı yüklenemedi.", "Could not load plugins.": "Eklentiler yüklenemedi.", "Could not load taxonomies.": "Taksonomiler yüklenemedi.", "Could not load menus.": "Menüler yüklenemedi.", "Could not load this menu.": "Bu menü yüklenemedi.", "Could not load analytics.": "Analiz verileri yüklenemedi.", "Could not load the database timeline.": "Veritabanı zaman çizelgesi yüklenemedi.", "Could not check readiness.": "Hazırlık durumu denetlenemedi.", "Could not load saved settings.": "Kayıtlı ayarlar yüklenemedi."},
  "th": {"Try again": "ลองอีกครั้ง", "Trying again…": "กำลังลองอีกครั้ง…", "Could not load posts.": "โหลดโพสต์ไม่ได้", "Could not load pages.": "โหลดหน้าเพจไม่ได้", "Could not load this page.": "โหลดหน้านี้ไม่ได้", "Could not load media.": "โหลดสื่อไม่ได้", "Could not load content types.": "โหลดประเภทเนื้อหาไม่ได้", "Could not load entries.": "โหลดรายการไม่ได้", "Could not load cookie consent.": "โหลดความยินยอมคุกกี้ไม่ได้", "Could not load plugins.": "ไม่สามารถโหลดปลั๊กอินได้", "Could not load taxonomies.": "ไม่สามารถโหลดอนุกรมวิธานได้", "Could not load menus.": "ไม่สามารถโหลดเมนูได้", "Could not load this menu.": "ไม่สามารถโหลดเมนูนี้ได้", "Could not load analytics.": "ไม่สามารถโหลดข้อมูลวิเคราะห์ได้", "Could not load the database timeline.": "ไม่สามารถโหลดไทม์ไลน์ฐานข้อมูลได้", "Could not check readiness.": "ไม่สามารถตรวจสอบความพร้อมได้", "Could not load saved settings.": "ไม่สามารถโหลดการตั้งค่าที่บันทึกไว้ได้"},
  "hi": {"Try again": "फिर से कोशिश करें", "Trying again…": "फिर से कोशिश की जा रही है…", "Could not load posts.": "पोस्ट लोड नहीं हो सकीं।", "Could not load pages.": "पेज लोड नहीं हो सके।", "Could not load this page.": "यह पेज लोड नहीं हो सका।", "Could not load media.": "मीडिया लोड नहीं हो सका।", "Could not load content types.": "सामग्री के प्रकार लोड नहीं हो सके।", "Could not load entries.": "प्रविष्टियाँ लोड नहीं हो सकीं।", "Could not load cookie consent.": "कुकी सहमति लोड नहीं हो सकी।", "Could not load plugins.": "प्लगइन लोड नहीं हो सके।", "Could not load taxonomies.": "टैक्सोनॉमी लोड नहीं हो सकीं।", "Could not load menus.": "मेनू लोड नहीं हो सके।", "Could not load this menu.": "यह मेनू लोड नहीं हो सका।", "Could not load analytics.": "एनालिटिक्स लोड नहीं हो सका।", "Could not load the database timeline.": "डेटाबेस टाइमलाइन लोड नहीं हो सकी।", "Could not check readiness.": "तैयारी की जाँच नहीं हो सकी।", "Could not load saved settings.": "सहेजी गई सेटिंग लोड नहीं हो सकीं।"},
  "ur": {"Try again": "دوبارہ کوشش کریں", "Trying again…": "دوبارہ کوشش ہو رہی ہے…", "Could not load posts.": "پوسٹس لوڈ نہیں ہو سکیں۔", "Could not load pages.": "صفحات لوڈ نہیں ہو سکے۔", "Could not load this page.": "یہ صفحہ لوڈ نہیں ہو سکا۔", "Could not load media.": "میڈیا لوڈ نہیں ہو سکا۔", "Could not load content types.": "مواد کی اقسام لوڈ نہیں ہو سکیں۔", "Could not load entries.": "اندراجات لوڈ نہیں ہو سکے۔", "Could not load cookie consent.": "کوکی رضامندی لوڈ نہیں ہو سکی۔", "Could not load plugins.": "پلگ ان لوڈ نہیں ہو سکے۔", "Could not load taxonomies.": "ٹیکسونومیز لوڈ نہیں ہو سکیں۔", "Could not load menus.": "مینو لوڈ نہیں ہو سکے۔", "Could not load this menu.": "یہ مینو لوڈ نہیں ہو سکا۔", "Could not load analytics.": "تجزیات لوڈ نہیں ہو سکیں۔", "Could not load the database timeline.": "ڈیٹابیس ٹائم لائن لوڈ نہیں ہو سکی۔", "Could not check readiness.": "تیاری کی جانچ نہیں ہو سکی۔", "Could not load saved settings.": "محفوظ کردہ ترتیبات لوڈ نہیں ہو سکیں۔"},
  "bn": {"Try again": "আবার চেষ্টা করুন", "Trying again…": "আবার চেষ্টা করা হচ্ছে…", "Could not load posts.": "পোস্ট লোড করা যায়নি।", "Could not load pages.": "পেজ লোড করা যায়নি।", "Could not load this page.": "এই পেজটি লোড করা যায়নি।", "Could not load media.": "মিডিয়া লোড করা যায়নি।", "Could not load content types.": "কন্টেন্টের ধরন লোড করা যায়নি।", "Could not load entries.": "এন্ট্রি লোড করা যায়নি।", "Could not load cookie consent.": "কুকি সম্মতি লোড করা যায়নি।", "Could not load plugins.": "প্লাগইন লোড করা যায়নি।", "Could not load taxonomies.": "ট্যাক্সোনমি লোড করা যায়নি।", "Could not load menus.": "মেনু লোড করা যায়নি।", "Could not load this menu.": "এই মেনু লোড করা যায়নি।", "Could not load analytics.": "অ্যানালিটিক্স লোড করা যায়নি।", "Could not load the database timeline.": "ডেটাবেস টাইমলাইন লোড করা যায়নি।", "Could not check readiness.": "প্রস্তুতি যাচাই করা যায়নি।", "Could not load saved settings.": "সংরক্ষিত সেটিংস লোড করা যায়নি।"},
};

/** The native "leave this page?" prompt every editor's dirty guard shows. */
const LEAVE_GUARD_I18N: Record<string, Record<string, string>> = {
  "es": {"You have unsaved changes. Leave without saving?": "Tienes cambios sin guardar. ¿Salir sin guardar?"},
  "fr": {"You have unsaved changes. Leave without saving?": "Des modifications ne sont pas enregistrées. Quitter sans enregistrer ?"},
  "de": {"You have unsaved changes. Leave without saving?": "Du hast ungespeicherte Änderungen. Ohne Speichern verlassen?"},
  "it": {"You have unsaved changes. Leave without saving?": "Hai modifiche non salvate. Uscire senza salvare?"},
  "pt-BR": {"You have unsaved changes. Leave without saving?": "Há alterações não salvas. Sair sem salvar?"},
  "id": {"You have unsaved changes. Leave without saving?": "Ada perubahan yang belum disimpan. Keluar tanpa menyimpan?"},
  "pl": {"You have unsaved changes. Leave without saving?": "Masz niezapisane zmiany. Opuścić bez zapisywania?"},
  "tr": {"You have unsaved changes. Leave without saving?": "Kaydedilmemiş değişiklikleriniz var. Kaydetmeden çıkılsın mı?"},
  "hu": {"You have unsaved changes. Leave without saving?": "Nem mentett módosításaid vannak. Kilépsz mentés nélkül?"},
  "ru": {"You have unsaved changes. Leave without saving?": "Есть несохранённые изменения. Выйти без сохранения?"},
  "uk": {"You have unsaved changes. Leave without saving?": "Є незбережені зміни. Вийти без збереження?"},
  "ar": {"You have unsaved changes. Leave without saving?": "لديك تغييرات غير محفوظة. هل تريد المغادرة دون حفظ؟"},
  "fa": {"You have unsaved changes. Leave without saving?": "تغییرات ذخیره‌نشده دارید. بدون ذخیره خارج می‌شوید؟"},
  "ur": {"You have unsaved changes. Leave without saving?": "آپ کی تبدیلیاں محفوظ نہیں ہوئیں۔ محفوظ کیے بغیر چھوڑ دیں؟"},
  "hi": {"You have unsaved changes. Leave without saving?": "आपके बदलाव सहेजे नहीं गए हैं। बिना सहेजे छोड़ें?"},
  "bn": {"You have unsaved changes. Leave without saving?": "আপনার পরিবর্তনগুলো সংরক্ষিত হয়নি। সংরক্ষণ না করে চলে যাবেন?"},
  "th": {"You have unsaved changes. Leave without saving?": "คุณมีการเปลี่ยนแปลงที่ยังไม่ได้บันทึก ออกโดยไม่บันทึกหรือไม่"},
  "ja": {"You have unsaved changes. Leave without saving?": "未保存の変更があります。保存せずに移動しますか？"},
  "ko": {"You have unsaved changes. Leave without saving?": "저장하지 않은 변경 사항이 있습니다. 저장하지 않고 나가시겠습니까?"},
  "zh-CN": {"You have unsaved changes. Leave without saving?": "有未保存的更改。要放弃保存并离开吗？"},
  "zh-TW": {"You have unsaved changes. Leave without saving?": "有尚未儲存的變更。要不儲存就離開嗎？"},
};

export const ADMIN_COMMON_I18N: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(BASE_COMMON_I18N).map(([locale, values]) => {
    const builtIn = BUILT_IN_I18N[locale as keyof typeof BASE_COMMON_I18N];
    return [locale, { ...values, "Built-in": builtIn, ...DRAFT_RECOVERY_I18N[locale], ...CODE_WRAP_I18N[locale], ...LEAVE_GUARD_I18N[locale], ...LOAD_FAILURE_I18N[locale], ...Object.entries(COMMON_EXTRA_I18N).find(([extraLocale]) => extraLocale === locale)?.[1] }];
  }),
);
