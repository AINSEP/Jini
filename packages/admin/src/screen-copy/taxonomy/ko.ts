
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "아직 분류가 없습니다",
    "Copy HTML embed": "HTML 삽입 코드 복사",
    "Copied!": "복사됨!",
    "Could not copy embed": "삽입 코드를 복사할 수 없습니다",
    Content: "콘텐츠",
    "Categories & Tags": "카테고리 및 태그",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "택소노미와 용어로 콘텐츠를 구성하세요 — 카테고리, 태그, 그리고 직접 정의하는 사용자 지정 계층 구조입니다.",
    "New taxonomy": "새 택소노미",
    "+ Add term": "+ 용어 추가",
    "New term in {name}": "{name}에 새 용어 추가",
    "Term name": "용어 이름",
    "(top level)": "(최상위)",
    "Add term": "용어 추가",
    Hierarchical: "계층형",
    "Create taxonomy": "택소노미 만들기",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "다른 용어와 병합",
    "Choose a term…": "용어 선택…",
    "Planning…": "계획 중…",
    "Plan merge": "병합 계획",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "이 작업은 겹치는 콘텐츠 할당 {count}개를 대상 용어로 이동하고, ",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "와(과) 병합합니다. 확인하면 일회용 실행 토큰이 발급됩니다 — 아직 병합되지 않았습니다.",
    "Confirming…": "확인 중…",
    "Confirm merge": "병합 확인",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "확인되었습니다. 실행하면 용어가 즉시 병합됩니다 — 이 작업은 되돌릴 수 없습니다.",
    "Merging…": "병합 중…",
    "Execute merge": "병합 실행",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "상위",
    Version: "버전",
    Rename: "이름 바꾸기",
    "Delete term": "용어 삭제",
    "Delete taxonomy": "택소노미 삭제",
    "Move to trash?": "휴지통으로 이동할까요?",
    "Move to trash": "휴지통으로 이동",
    'Move "{name}" to trash?': "\"{name}\"을(를) 휴지통으로 이동할까요?",
    'Move "{name}" and its terms to trash?': "\"{name}\"과(와) 그 용어를 휴지통으로 이동할까요?",
    "No terms yet.": "아직 용어가 없습니다.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "이름은 필수입니다.",
    "Failed to create taxonomy": "택소노미를 만들지 못했습니다",
    "Failed to create term": "용어를 만들지 못했습니다",
    "Renamed.": "이름이 변경되었습니다.",
    "Failed to rename term": "용어 이름을 변경하지 못했습니다",
    "failed to load taxonomies": "택소노미를 불러오지 못했습니다",
    "Failed to delete term": "용어를 삭제하지 못했습니다",
    "Failed to delete taxonomy": "택소노미를 삭제하지 못했습니다",
    "Failed to plan the merge": "병합을 계획하지 못했습니다",
    "Failed to confirm the merge": "병합을 확인하지 못했습니다",
    "Failed to execute the merge": "병합을 실행하지 못했습니다",
    "Actions for taxonomy \"{name}\"": "택소노미 \"{name}\" 작업",
    "Actions for term \"{name}\"": "용어 \"{name}\" 작업",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "더 보기", "Show less": "간략히 보기", "Search terms": "용어 검색" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "이름을 입력한 뒤 Enter 키를 누르세요" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "해당하는 카테고리와 태그를 선택한 뒤 저장하세요.", "Save categories & tags": "카테고리 및 태그 저장", "Categories & tags saved.": "카테고리 및 태그를 저장했습니다.", "Failed to save categories & tags": "카테고리 및 태그를 저장하지 못했습니다", "Loading categories & tags…": "카테고리 및 태그 불러오는 중…", "Failed to load categories & tags": "카테고리 및 태그를 불러오지 못했습니다" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
