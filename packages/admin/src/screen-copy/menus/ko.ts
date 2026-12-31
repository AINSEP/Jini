
export const MENUS_LIST_I18N = {
    "Loading menus…": "메뉴 목록을 불러오는 중…",
    "Build navigation menus for your theme's header and footer.": "테마의 헤더와 푸터에 사용할 탐색 메뉴를 만드세요.",
    Content: "콘텐츠",
    Menus: "메뉴",
    "Add New": "새로 추가",
    "No menus yet.": "아직 메뉴가 없습니다.",
    "Create your first menu to get started.": "첫 번째 메뉴를 만들어 시작하세요.",
    Actions: "작업",
    "Move to trash?": "휴지통으로 이동할까요?",
    "Move to trash": "휴지통으로 이동",
    'Move "{title}" to trash?': "\"{title}\"을(를) 휴지통으로 이동할까요?",
    "This item changed since you loaded it. Reload and try again.": "이 항목은 불러온 이후 변경되었습니다. 새로고침 후 다시 시도하세요.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "메뉴를 불러오는 중…",
    "Menu slug": "메뉴 슬러그",
    Back: "뒤로",
    "New menu": "새 메뉴",
    "Edit menu": "메뉴 편집",
    "Build this menu's items and where each one links to.": "이 메뉴의 항목과 각 항목의 링크 대상을 설정하세요.",
    "Menu title": "메뉴 제목",
    URL: "URL",
    Route: "경로",
    Entry: "항목",
    Term: "용어",
    "+ child": "+ 하위 항목",
    "+ Add item": "+ 항목 추가",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "편집하는 동안 이 메뉴가 변경되었습니다. 편집한 내용은 여기에 남아 있습니다. 새로 고치기 전에 복사하세요.",
    "This menu is no longer available. Copy your edits before leaving.": "이 메뉴는 더 이상 사용할 수 없습니다. 나가기 전에 편집한 내용을 복사하세요.",
    "failed to load menu": "메뉴를 불러오지 못했습니다",
    "Remove \"{label}\"? This will also remove {count} nested item.": "\"{label}\"을(를) 제거할까요? 하위 항목 {count}개도 함께 제거됩니다.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "\"{label}\"을(를) 제거할까요? 하위 항목 {count}개도 함께 제거됩니다.",
    "this item": "이 항목",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "경로 이름",
    "route name": "경로 이름",
    "Entry ID": "항목 ID",
    "entry id": "항목 ID",
    "Term ID": "용어 ID",
    "term id": "용어 ID",
    "Taxonomy": "분류 체계",
    "taxonomy": "분류 체계",
    "Item label": "항목 레이블",
    "Link type": "링크 유형",
    "Move up": "위로 이동",
    "Move item up": "항목을 위로 이동",
    "Move down": "아래로 이동",
    "Move item down": "항목을 아래로 이동",
    "Add child item": "하위 항목 추가",
    "Remove item": "항목 제거",
    "Choose a parent": "상위 항목 선택",
    "Move to parent": "상위 항목 아래로 이동",
    "Move to top level": "최상위로 이동",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML 삽입 코드 복사",
    Options: "옵션",
    HTML: "HTML",
    "Menu HTML": "메뉴 HTML",
    "Menu editor mode": "메뉴 편집기 모드",
    "Copied!": "복사됨!",
    "Could not copy embed": "삽입 코드를 복사할 수 없습니다",
    Advanced: "고급",
    "CSS class": "CSS 클래스",
    Icon: "아이콘",
    Description: "설명",
    "Link rel": "링크 rel 속성",
    "Open in new tab": "새 탭에서 열기",
  };

export const PAGE_LINK_COPY = ["페이지","페이지 선택…","게시되지 않은 페이지"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
