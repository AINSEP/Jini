
export const MENUS_LIST_I18N = {
    "Loading menus…": "กำลังโหลดเมนู…",
    "Build navigation menus for your theme's header and footer.": "สร้างเมนูนำทางสำหรับส่วนหัวและส่วนท้ายของธีมของคุณ",
    Content: "เนื้อหา",
    Menus: "เมนู",
    "Add New": "เพิ่มใหม่",
    "No menus yet.": "ยังไม่มีเมนู",
    "Create your first menu to get started.": "สร้างเมนูแรกของคุณเพื่อเริ่มต้นใช้งาน",
    Actions: "การดำเนินการ",
    "Move to trash?": "ย้ายไปถังขยะหรือไม่",
    "Move to trash": "ย้ายไปถังขยะ",
    'Move "{title}" to trash?': "ย้าย \"{title}\" ไปถังขยะหรือไม่",
    "This item changed since you loaded it. Reload and try again.": "รายการนี้มีการเปลี่ยนแปลงหลังจากที่คุณโหลดไว้ โปรดโหลดใหม่แล้วลองอีกครั้ง",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "กำลังโหลดเมนู…",
    "Menu slug": "สลักเมนู",
    Back: "ย้อนกลับ",
    "New menu": "เมนูใหม่",
    "Edit menu": "แก้ไขเมนู",
    "Build this menu's items and where each one links to.": "สร้างรายการของเมนูนี้และกำหนดลิงก์ปลายทางของแต่ละรายการ",
    "Menu title": "ชื่อเมนู",
    URL: "URL",
    Route: "เส้นทาง",
    Entry: "รายการ",
    Term: "คำศัพท์",
    "+ child": "+ รายการย่อย",
    "+ Add item": "+ เพิ่มรายการ",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "เมนูนี้ถูกเปลี่ยนระหว่างที่คุณแก้ไข การแก้ไขของคุณยังอยู่ที่นี่ คัดลอกไว้ก่อนโหลดใหม่",
    "This menu is no longer available. Copy your edits before leaving.": "เมนูนี้ไม่พร้อมใช้งานแล้ว คัดลอกการแก้ไขของคุณก่อนออกจากหน้านี้",
    "failed to load menu": "โหลดเมนูไม่สำเร็จ",
    "Remove \"{label}\"? This will also remove {count} nested item.": "ลบ \"{label}\" ใช่ไหม รายการย่อย {count} รายการจะถูกลบด้วย",
    "Remove \"{label}\"? This will also remove {count} nested items.": "ลบ \"{label}\" ใช่ไหม รายการย่อย {count} รายการจะถูกลบด้วย",
    "this item": "รายการนี้",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "ชื่อเส้นทาง",
    "route name": "ชื่อเส้นทาง",
    "Entry ID": "รหัสรายการ",
    "entry id": "รหัสรายการ",
    "Term ID": "รหัสคำศัพท์",
    "term id": "รหัสคำศัพท์",
    "Taxonomy": "อนุกรมวิธาน",
    "taxonomy": "อนุกรมวิธาน",
    "Item label": "ป้ายกำกับรายการ",
    "Link type": "ประเภทลิงก์",
    "Move up": "เลื่อนขึ้น",
    "Move item up": "เลื่อนรายการขึ้น",
    "Move down": "เลื่อนลง",
    "Move item down": "เลื่อนรายการลง",
    "Add child item": "เพิ่มรายการย่อย",
    "Remove item": "นำรายการออก",
    "Choose a parent": "เลือกรายการหลัก",
    "Move to parent": "ย้ายไปใต้รายการหลัก",
    "Move to top level": "ย้ายไประดับบนสุด",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "คัดลอกโค้ดฝัง HTML",
    Options: "ตัวเลือก",
    HTML: "HTML",
    "Menu HTML": "HTML ของเมนู",
    "Menu editor mode": "โหมดตัวแก้ไขเมนู",
    "Copied!": "คัดลอกแล้ว!",
    "Could not copy embed": "ไม่สามารถคัดลอกโค้ดฝังได้",
    Advanced: "ขั้นสูง",
    "CSS class": "คลาส CSS",
    Icon: "ไอคอน",
    Description: "คำอธิบาย",
    "Link rel": "แอตทริบิวต์ rel ของลิงก์",
    "Open in new tab": "เปิดในแท็บใหม่",
  };

export const PAGE_LINK_COPY = ["หน้า","เลือกหน้า…","หน้ายังไม่ได้เผยแพร่"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
