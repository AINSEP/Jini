
export const COLLECTIONS_LIST_I18N = {
    Content: "เนื้อหา",
    Collections: "คอลเลกชัน",
    "Content types you define, each with its own set of entries.":
      "ประเภทเนื้อหาที่คุณกำหนดเอง แต่ละประเภทมีชุดรายการของตัวเอง",
    "New content type": "ประเภทเนื้อหาใหม่",
    Key: "คีย์",
    Fields: "ฟิลด์",
    "Queryable fields": "ฟิลด์ที่สามารถค้นหาได้",
    Entries: "รายการ",
    "Manage entries": "จัดการรายการ",
    "No Collections yet.": "ยังไม่มีคอลเลกชัน",
    "Create your first content type to start adding entries.": "สร้างประเภทเนื้อหาแรกของคุณเพื่อเริ่มเพิ่มรายการ",
    Deprecate: "ทำเครื่องหมายว่าเลิกใช้งาน",
    Delete: "ลบถาวร",
    Reactivate: "เปิดใช้งานอีกครั้ง",
    "Deprecate content type": "เลิกใช้ประเภทเนื้อหา",
    "Delete content type": "ลบประเภทเนื้อหาอย่างถาวร",
    "Actions for content type \"{label}\"": "การดำเนินการสำหรับประเภทเนื้อหา \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "ฟิลด์",
    Required: "จำเป็น",
    "Use for filtering and sorting": "ใช้สำหรับกรองและจัดเรียง",
    "Remove field": "นำฟิลด์ออก",
    "Add field": "เพิ่มฟิลด์",
    "Create content type": "สร้างประเภทเนื้อหา",
    "Edit fields —": "แก้ไขฟิลด์ —",
    "Save fields": "บันทึกฟิลด์",
    "Edit fields": "แก้ไขฟิลด์",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "รายการ \"{label}\" ทั้งหมดในคอลเลกชันนี้",
    "New entry": "รายการใหม่",
    "No entries yet in {label}.": "ยังไม่มีรายการใน {label}",
    "Edit {label} entry": "แก้ไขรายการ {label}",
    "New {label} entry": "รายการ {label} ใหม่",
    "Update this entry's title, fields, and body.": "อัปเดตชื่อเรื่อง ฟิลด์ และเนื้อหาของรายการนี้",
    "Entry title": "ชื่อเรื่องของรายการ",
    Publish: "เผยแพร่",
    Unpublish: "ยกเลิกการเผยแพร่",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "โหลดรายการไม่สำเร็จ",
    "failed to load content types": "โหลดประเภทเนื้อหาไม่สำเร็จ",
    "failed to load entry": "โหลดรายการไม่สำเร็จ",
    "save failed": "บันทึกไม่สำเร็จ",
    "Fix the invalid JSON before saving.": "แก้ไข JSON ที่ไม่ถูกต้องก่อนบันทึก",
    "Failed to create content type": "สร้างประเภทเนื้อหาไม่สำเร็จ",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "คีย์ต้องขึ้นต้นด้วยตัวอักษรพิมพ์เล็ก และมีได้เฉพาะตัวอักษรพิมพ์เล็ก ตัวเลข และขีดล่าง (สูงสุด 64 อักขระ)",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "ชื่อฟิลด์ต้องขึ้นต้นด้วยตัวอักษรพิมพ์เล็ก และมีได้เฉพาะตัวอักษรพิมพ์เล็ก ตัวเลข และขีดล่าง",
    "Label is required.": "ต้องระบุป้ายกำกับ",
    "At least one field is required.": "ต้องมีอย่างน้อยหนึ่งฟิลด์",
    "Failed to update fields": "อัปเดตฟิลด์ไม่สำเร็จ",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "การฝัง", "Copy embed code": "คัดลอกโค้ดฝัง", Copied: "คัดลอกแล้ว" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "กำลังโหลดรายการ…", 'Unknown content type "{contentTypeKey}".': 'ไม่รู้จักประเภทเนื้อหา "{contentTypeKey}"', "Entry slug": "สลักของรายการ", "Loading entry…": "กำลังโหลดรายการ…", "Entry not found.": "ไม่พบรายการ", Formatting: "การจัดรูปแบบ", "Choose only the fields you need to filter or sort by.": "เลือกเฉพาะฟิลด์ที่จำเป็นสำหรับการกรองหรือจัดเรียง", "e.g. {example}": "เช่น {example}", "e.g. Recipe": "เช่น สูตรอาหาร", "Remove this field from the new content type": "ลบฟิลด์นี้จากประเภทเนื้อหาใหม่", "Remove this field from this content type": "ลบฟิลด์นี้จากประเภทเนื้อหานี้", "Loading content types…": "กำลังโหลดประเภทเนื้อหา…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
