
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "ยังไม่มีอนุกรมวิธาน",
    "Copy HTML embed": "คัดลอกโค้ดฝัง HTML",
    "Copied!": "คัดลอกแล้ว!",
    "Could not copy embed": "ไม่สามารถคัดลอกโค้ดฝังได้",
    Content: "เนื้อหา",
    "Categories & Tags": "หมวดหมู่และแท็ก",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "จัดระเบียบเนื้อหาด้วยอนุกรมวิธานและคำศัพท์ — หมวดหมู่ แท็ก และลำดับชั้นแบบกำหนดเองใดๆ ที่คุณกำหนด",
    "New taxonomy": "อนุกรมวิธานใหม่",
    "+ Add term": "+ เพิ่มคำศัพท์",
    "New term in {name}": "คำศัพท์ใหม่ใน {name}",
    "Term name": "ชื่อคำศัพท์",
    "(top level)": "(ระดับบนสุด)",
    "Add term": "เพิ่มคำศัพท์",
    Hierarchical: "แบบลำดับชั้น",
    "Create taxonomy": "สร้างอนุกรมวิธาน",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "ผสานเข้ากับคำศัพท์อื่น",
    "Choose a term…": "เลือกคำศัพท์…",
    "Planning…": "กำลังวางแผน…",
    "Plan merge": "วางแผนการผสาน",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "การดำเนินการนี้จะย้าย {count} การกำหนดเนื้อหาที่ทับซ้อนกันไปยังคำศัพท์เป้าหมาย และจะผสานรวมกับ",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "การยืนยันจะออกโทเคนการดำเนินการแบบใช้ครั้งเดียว — ยังไม่มีการผสานรวมใดๆ",
    "Confirming…": "กำลังยืนยัน…",
    "Confirm merge": "ยืนยันการผสาน",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "ยืนยันแล้ว การดำเนินการจะผสานคำศัพท์ทันที การดำเนินการนี้ไม่สามารถย้อนกลับได้",
    "Merging…": "กำลังผสาน…",
    "Execute merge": "ดำเนินการผสาน",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "รายการหลัก",
    Version: "เวอร์ชัน",
    Rename: "เปลี่ยนชื่อ",
    "Delete term": "ลบคำศัพท์",
    "Delete taxonomy": "ลบอนุกรมวิธาน",
    "Move to trash?": "ย้ายไปถังขยะหรือไม่",
    "Move to trash": "ย้ายไปถังขยะ",
    'Move "{name}" to trash?': "ย้าย \"{name}\" ไปถังขยะหรือไม่",
    'Move "{name}" and its terms to trash?': "ย้าย \"{name}\" และคำศัพท์ของมันไปถังขยะหรือไม่",
    "No terms yet.": "ยังไม่มีคำศัพท์",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "ต้องระบุชื่อ",
    "Failed to create taxonomy": "สร้างอนุกรมวิธานไม่สำเร็จ",
    "Failed to create term": "สร้างคำศัพท์ไม่สำเร็จ",
    "Renamed.": "เปลี่ยนชื่อแล้ว",
    "Failed to rename term": "เปลี่ยนชื่อคำศัพท์ไม่สำเร็จ",
    "failed to load taxonomies": "โหลดอนุกรมวิธานไม่สำเร็จ",
    "Failed to delete term": "ลบคำศัพท์ไม่สำเร็จ",
    "Failed to delete taxonomy": "ลบอนุกรมวิธานไม่สำเร็จ",
    "Failed to plan the merge": "วางแผนการผสานไม่สำเร็จ",
    "Failed to confirm the merge": "ยืนยันการผสานไม่สำเร็จ",
    "Failed to execute the merge": "ดำเนินการผสานไม่สำเร็จ",
    "Actions for taxonomy \"{name}\"": "การดำเนินการสำหรับอนุกรมวิธาน \"{name}\"",
    "Actions for term \"{name}\"": "การดำเนินการสำหรับคำศัพท์ \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "ดูเพิ่มเติม", "Show less": "แสดงน้อยลง", "Search terms": "ค้นหาคำศัพท์" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "พิมพ์ชื่อ แล้วกด Enter" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "เลือกหมวดหมู่และแท็กที่เกี่ยวข้อง แล้วบันทึก", "Save categories & tags": "บันทึกหมวดหมู่และแท็ก", "Categories & tags saved.": "บันทึกหมวดหมู่และแท็กแล้ว", "Failed to save categories & tags": "บันทึกหมวดหมู่และแท็กไม่สำเร็จ", "Loading categories & tags…": "กำลังโหลดหมวดหมู่และแท็ก…", "Failed to load categories & tags": "โหลดหมวดหมู่และแท็กไม่สำเร็จ" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
