import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "属性", "e.g. Enter your work email": "例如：输入您的工作邮箱", "Existing fields cannot be removed once created": "现有字段创建后无法删除", "Loading submission…": "正在加载提交内容…", "Loading submissions…": "正在加载提交内容…", "Form sections": "表单部分", "Loading form…": "正在加载表单…", "Loading forms…": "正在加载表单…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "未知字段",

    "Created / Updated": "创建 / 更新",
    "Created {created} · Updated {updated}": "创建于 {created} · 更新于 {updated}",
    "Created {date}": "创建于 {date}",
    "Updated {date}": "更新于 {date}",
    "Builder": "构建器",
    "HTML": "HTML",
    "Form authoring mode": "表单编写模式",
    "Form HTML": "表单 HTML",
    "Copy HTML embed": "复制 HTML 嵌入代码",
    "Copied!": "已复制！",
    "Could not copy embed": "无法复制嵌入代码",
    "Send": "发送",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "此表单在你打开后已被更改。请重新加载以查看最新版本。",
    "Reload form": "重新加载表单",
    "Reloading discards your unsaved changes.": "重新加载将丢弃你未保存的更改。",
    "Create form": "创建表单",
    Form: "表单",
    "Configure a new form's fields.": "配置新表单的字段。",
    "Configure this form's fields, or review its submissions.": "配置此表单的字段,或查看其提交内容。",
    Submissions: "提交内容",
    "Back to forms": "返回表单",
    "Actions for form \"{name}\"": "表单\"{name}\"的操作",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "移到回收站？",
    "Move to trash": "移到回收站",
    Move: "将",
    "to trash? It will disappear from the site and from this list.": "移到回收站？它将从网站和此列表中消失。",
    "Field attributes —": "字段属性 —",
    "CSS classes": "CSS 类",
    "HTML attributes": "HTML 属性",
    Value: "值",
    Remove: "移除",
    "Add attribute": "添加属性",
    ID: "ID",
    Type: "类型",
    Req: "必填",
    "Max length": "最大长度",
    "Add field": "添加字段",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "短文本", "段落", "电子邮件", "电话", "网址", "数字", "滑块", "日期", "时间", "日期和时间",
    "下拉列表", "多选列表", "单选按钮", "复选框", "复选框组", "开关", "文件上传", "隐藏值",
    "文本", "选项类", "数字和日期", "其他",
    "字段设置 —", "字段“{name}”的设置", "CSS 类和 HTML 属性", "必填", "设置", "占位文字",
    "帮助文字", "显示在字段下方，并由屏幕阅读器朗读。", "选项",
    "标签是访客看到的内容。值是提交时保存的内容；在你编辑之前，它会跟随标签变化。",
    "选项 {n} 的标签", "选项 {n} 的值", "默认选中选项 {n}", "上移选项 {n}", "下移选项 {n}", "移除选项 {n}", "添加选项",
    "默认值", "默认勾选", "无", "长度", "最小长度", "最小", "最大", "格式规则",
    "可选。整个回答必须匹配，例如 [0-9]+ 表示仅限数字。不支持分组、| 和多次重复。",
    "范围", "步长", "文件", "全部不勾选即接受所有安全类型：图片、视频和 PDF。", "图片", "视频", "PDF", "最大大小（MB）",
    "长度必须是整数。", "最小值不能大于最大值。", "不支持该格式规则。", "请为最小值、最大值和步长输入数字。",
    "步长必须大于 0。", "请至少添加一个选项。", "每个选项都需要标签和唯一的值。", "默认值必须是数字。", "最大大小为 10 MB。",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["放弃未保存的更改？", "此表单的更改尚未保存。", "放弃更改", "继续编辑",
    "类不受限制，例如 Tailwind md:col-span-2。属性名称必须是 aria-*、data-* 或安全的布局属性；onclick 等事件处理程序会被拒绝。"];

export const FORMS_LIST_I18N = {
    Back: "返回",
    Content: "内容",
    Forms: "表单",
    "Manage the forms embedded across the site and their submissions.": "管理站点中嵌入的表单及其提交内容。",
    "New form": "新建表单",
    "No forms yet.": "暂无表单。",
    "Create your first form to start collecting submissions.": "创建您的第一个表单以开始收集提交内容。",
    Slug: "别名",
    Fields: "字段",
    Notify: "通知",
    off: "关闭",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "回答发送到哪里",
    "正在加载表单提供商…",
    "回答保存在本站点的收件箱中。",
    "回答会按照表单字段进行检查。",
    "垃圾信息防护已开启。",
    "会拦截机器人和重复提交。默认情况下,访问者每分钟最多可提交某个表单 5 次,且打开表单至少 1 秒后才能提交。",
    "导出的页面防护可能较弱。如果您自己编写嵌入代码,请保留所复制 HTML 中的隐藏字段。",
    "更改此项后,字段和已有回答会保留。之后请重新发布所有显示此表单的页面。",
    "此表单无法收集回答,因为其表单提供商已关闭或出现故障。请在“插件”中启用其插件,或选择其他表单提供商。已保存的选择会保留,其他更改仍可保存。",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "返回提交内容",
    "Submitted at": "提交时间",
    "Schema hash": "架构哈希值",
    "Technical details": "技术详情",
    "Source IP": "来源 IP",
    "Delete submission": "删除提交内容",
    "Confirm delete": "确认删除",
    "Delete permanently?": "永久删除？",
    "This cannot be undone.": "此操作无法撤销。",
    "It will disappear from this list. You can restore it from the Trash.": "它将从此列表中消失。你可以从回收站恢复它。",
    View: "查看",
    "Load more": "加载更多",
    "Loading…": "加载中…",
    "No submissions yet.": "暂无提交内容。",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "zh-CN": FIELD_SETTINGS_TRANSLATIONS } })["zh-CN"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "zh-CN": FORMS_LEAVE_GUARD_TRANSLATIONS } })["zh-CN"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "zh-CN": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["zh-CN"],
};
