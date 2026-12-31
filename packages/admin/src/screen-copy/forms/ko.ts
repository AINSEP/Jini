import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "속성", "e.g. Enter your work email": "예: 회사 이메일을 입력하세요", "Existing fields cannot be removed once created": "기존 필드는 생성 후 제거할 수 없습니다", "Loading submission…": "제출 내용을 불러오는 중…", "Loading submissions…": "제출 내용을 불러오는 중…", "Form sections": "양식 섹션", "Loading form…": "양식을 불러오는 중…", "Loading forms…": "양식을 불러오는 중…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "알 수 없는 필드",

    "Created / Updated": "생성 / 수정",
    "Created {created} · Updated {updated}": "생성 {created} · 수정 {updated}",
    "Created {date}": "생성 {date}",
    "Updated {date}": "수정 {date}",
    "Builder": "빌더",
    "HTML": "HTML",
    "Form authoring mode": "양식 작성 모드",
    "Form HTML": "양식 HTML",
    "Copy HTML embed": "HTML 삽입 코드 복사",
    "Copied!": "복사됨!",
    "Could not copy embed": "삽입 코드를 복사할 수 없습니다",
    "Send": "보내기",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "이 양식은 연 이후 변경되었습니다. 최신 버전을 보려면 다시 불러오세요.",
    "Reload form": "양식 다시 불러오기",
    "Reloading discards your unsaved changes.": "다시 불러오면 저장하지 않은 변경 사항이 삭제됩니다.",
    "Create form": "양식 만들기",
    Form: "양식",
    "Configure a new form's fields.": "새 양식의 필드을 구성하세요.",
    "Configure this form's fields, or review its submissions.": "이 양식의 필드을 구성하거나 제출 내용을 검토하세요.",
    Submissions: "제출 내용",
    "Back to forms": "양식으로 돌아가기",
    "Actions for form \"{name}\"": "양식 \"{name}\" 작업",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "휴지통으로 이동할까요?",
    "Move to trash": "휴지통으로 이동",
    Move: "선택한",
    "to trash? It will disappear from the site and from this list.": "항목을 휴지통으로 이동할까요? 사이트와 이 목록에서 사라집니다.",
    "Field attributes —": "필드 속성 —",
    "CSS classes": "CSS 클래스",
    "HTML attributes": "HTML 속성",
    Value: "값",
    Remove: "제거",
    "Add attribute": "속성 추가",
    ID: "ID",
    Type: "유형",
    Req: "필수",
    "Max length": "최대 길이",
    "Add field": "필드 추가",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "짧은 텍스트", "단락", "이메일", "전화", "웹사이트 주소", "숫자", "슬라이더", "날짜", "시간", "날짜 및 시간",
    "드롭다운", "다중 선택 목록", "라디오 버튼", "체크박스", "체크박스 그룹", "토글 스위치", "파일 업로드", "숨김 값",
    "텍스트", "선택 항목", "숫자 및 날짜", "기타",
    "필드 설정 —", "\"{name}\" 필드 설정", "CSS 클래스 및 HTML 속성", "필수", "설정", "자리표시자",
    "도움말", "필드 아래에 표시되며 화면 낭독기가 읽어 줍니다.", "옵션",
    "레이블은 방문자에게 보이는 내용입니다. 값은 제출 시 저장되며, 직접 수정하기 전까지 레이블을 따라갑니다.",
    "옵션 {n} 레이블", "옵션 {n} 값", "옵션 {n} 기본 선택", "옵션 {n} 위로 이동", "옵션 {n} 아래로 이동", "옵션 {n} 제거", "옵션 추가",
    "기본값", "기본으로 선택됨", "없음", "길이", "최소 길이", "최소", "최대", "패턴",
    "선택 사항. 답변 전체가 일치해야 합니다(예: 숫자만 허용하려면 [0-9]+). 그룹, | 및 두 번 이상의 반복은 지원되지 않습니다.",
    "범위", "단계", "파일", "모두 선택하지 않으면 안전한 모든 형식(이미지, 동영상, PDF)을 허용합니다.", "이미지", "동영상", "PDF", "최대 크기(MB)",
    "길이는 정수여야 합니다.", "최솟값은 최댓값보다 클 수 없습니다.", "지원되지 않는 패턴입니다.", "최소, 최대, 단계에 숫자를 입력하세요.",
    "단계는 0보다 커야 합니다.", "옵션을 하나 이상 추가하세요.", "각 옵션에는 레이블과 고유한 값이 필요합니다.", "기본값은 숫자여야 합니다.", "최대 크기는 10MB입니다.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["저장하지 않은 변경 사항을 버릴까요?", "이 양식의 변경 사항이 저장되지 않았습니다.", "변경 사항 버리기", "계속 편집",
    "클래스에는 제한이 없습니다(예: Tailwind md:col-span-2). 속성 이름은 aria-*, data-* 또는 안전한 레이아웃 속성이어야 하며, onclick 같은 이벤트 핸들러는 거부됩니다."];

export const FORMS_LIST_I18N = {
    Back: "뒤로",
    Content: "콘텐츠",
    Forms: "양식",
    "Manage the forms embedded across the site and their submissions.": "사이트 전체에 삽입된 양식과 제출 내용을 관리하세요.",
    "New form": "새 양식",
    "No forms yet.": "아직 양식이 없습니다.",
    "Create your first form to start collecting submissions.": "첫 번째 양식을 만들어 제출 수집을 시작하세요.",
    Slug: "슬러그",
    Fields: "필드",
    Notify: "알림",
    off: "꺼짐",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "답변이 전달되는 곳",
    "양식 공급자를 불러오는 중…",
    "답변은 이 사이트의 받은편지함에 저장됩니다.",
    "답변은 양식의 필드에 맞는지 확인됩니다.",
    "스팸 방지가 켜져 있습니다.",
    "봇과 반복 전송은 차단됩니다. 기본적으로 방문자는 한 양식을 1분에 최대 5번, 연 지 1초가 지난 뒤부터 보낼 수 있습니다.",
    "내보낸 페이지는 보호 수준이 낮을 수 있습니다. 삽입 코드를 직접 작성하는 경우 복사한 HTML의 숨김 필드를 그대로 두세요.",
    "이 설정을 바꿔도 필드와 이전 답변은 유지됩니다. 그런 다음 이 양식이 표시되는 모든 페이지를 다시 게시하세요.",
    "양식 공급자가 꺼져 있거나 오류가 있어 이 양식은 답변을 받을 수 없습니다. 플러그인에서 해당 플러그인을 켜거나 다른 양식 공급자를 선택하세요. 저장한 선택은 유지되며 다른 변경 사항은 계속 저장됩니다.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "제출 내용으로 돌아가기",
    "Submitted at": "제출 시각",
    "Schema hash": "스키마 해시",
    "Technical details": "기술 세부 정보",
    "Source IP": "발신 IP",
    "Delete submission": "제출 삭제",
    "Confirm delete": "삭제 확인",
    "Delete permanently?": "영구 삭제할까요?",
    "This cannot be undone.": "이 작업은 되돌릴 수 없습니다.",
    "It will disappear from this list. You can restore it from the Trash.": "이 목록에서 사라집니다. 휴지통에서 복원할 수 있습니다.",
    View: "보기",
    "Load more": "더 불러오기",
    "Loading…": "로딩 중…",
    "No submissions yet.": "아직 제출된 내용이 없습니다.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "ko": FIELD_SETTINGS_TRANSLATIONS } })["ko"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "ko": FORMS_LEAVE_GUARD_TRANSLATIONS } })["ko"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "ko": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["ko"],
};
