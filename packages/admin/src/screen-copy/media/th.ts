
export const MEDIA_ADDONS_I18N = {
    Close: "ปิด", "Previous asset": "ไฟล์ก่อนหน้า", "Next asset": "ไฟล์ถัดไป", Media: "สื่อ", "Loading media…": "กำลังโหลดสื่อ…", "Remote image URL": "URL รูปภาพระยะไกล", "Import from URL": "นำเข้าจาก URL", "Importing…": "กำลังนำเข้า…", "Imported image alt text (optional)": "ข้อความแทนรูปภาพที่นำเข้า (ไม่บังคับ)", "Could not import media.": "ไม่สามารถนำเข้าสื่อได้",
    "Created by": "สร้างโดย", Unknown: "ไม่ทราบ", Provider: "ผู้ให้บริการ", Model: "โมเดล", "Upload image": "อัปโหลดรูปภาพ", Import: "นำเข้า", "Enter an https:// image URL.": "ป้อน URL รูปภาพที่ขึ้นต้นด้วย https://",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "รายการที่ย้ายไปถังขยะตอนนี้จะถูกลบถาวรหลังจาก {days} วัน รายการที่ย้ายก่อนหน้านี้ยังคงใช้วันที่ที่แสดงในแถวของตน", "Kept until deleted": "เก็บไว้จนกว่าจะลบ", "{days} days left": "เหลือ {days} วัน", "Trash is empty.": "ถังขยะว่างเปล่า", "Media you trash appears here.": "สื่อที่คุณย้ายไปถังขยะจะแสดงที่นี่", Restore: "กู้คืน", "failed to restore": "กู้คืนไม่สำเร็จ", "Long image": "รูปภาพยาว",
    "That media item wasn't found.": "ไม่พบรายการสื่อนั้น", "Extra large": "ใหญ่พิเศษ", "Size": "ขนาด", "Small": "เล็ก", "Medium": "กลาง", "Large": "ใหญ่", "Upload video": "อัปโหลดวิดีโอ", "Upload image or video": "อัปโหลดรูปภาพหรือวิดีโอ",
    "Video captions": "คำบรรยายวิดีโอ", "WebVTT file": "ไฟล์ WebVTT", "No captions": "ไม่มีคำบรรยาย", "Could not load caption files.": "ไม่สามารถโหลดไฟล์คำบรรยายได้", "Caption language": "ภาษาของคำบรรยาย", "Caption label": "ป้ายกำกับคำบรรยาย", "This file is too large to upload here. The limit is {limit} MiB.": "ไฟล์นี้ใหญ่เกินกว่าจะอัปโหลดที่นี่ ขีดจำกัดคือ {limit} MiB", "more media could not be loaded": "ไม่สามารถโหลดสื่อเพิ่มเติมได้",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "ลบอย่างถาวรหรือไม่",
    "Delete permanently": "ลบอย่างถาวร",
    "Permanently delete": "ลบอย่างถาวร",
    "This cannot be undone.": "การกระทำนี้ไม่สามารถย้อนกลับได้",
    "Close editing": "ปิดการแก้ไข",
    "Edit metadata": "แก้ไขข้อมูลเมตา",
    Trash: "ถังขยะ",
    Edit: "แก้ไข",
    Replace: "แทนที่",
    Remove: "นำออก",
    "Media unavailable": "สื่อไม่พร้อมใช้งาน",
    "Broken media reference": "การอ้างอิงสื่อเสียหาย",
    "Edit this instance": "แก้ไขอินสแตนซ์นี้",
    "Actions for \"{title}\"": "การดำเนินการสำหรับ \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "กำลังแก้ไข",
    Title: "ชื่อเรื่อง",
    Alt: "ข้อความอื่น",
    Slug: "ชื่อ URL",
    Caption: "คำบรรยายภาพ",
    Credit: "เครดิต",
    "Width (px)": "ความกว้าง (px)",
    "Height (px)": "ความสูง (px)",
    "CSS class (optional)": "คลาส CSS (ไม่บังคับ)",
    "File URL": "URL ไฟล์",
    "Embed code": "โค้ดฝัง",
    sha256: "sha256",
    Copied: "คัดลอกแล้ว",
    Copy: "คัดลอก",
    "Saving…": "กำลังบันทึก…",
    Save: "บันทึก",
    Cancel: "ยกเลิก",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "เลือก {title}",
    "{count} selected": "เลือกแล้ว {count} รายการ",
    "Move to Trash": "ย้ายไปที่ถังขยะ",
    "failed to load media": "โหลดสื่อไม่สำเร็จ",
    "upload failed": "อัปโหลดไม่สำเร็จ",
    "delete failed": "ลบไม่สำเร็จ",
    "failed to save media metadata": "บันทึกข้อมูลเมตาของสื่อไม่สำเร็จ",
    "Drop the file to upload": "วางไฟล์เพื่ออัปโหลด",
    "This file type can't be uploaded here.": "ไม่สามารถอัปโหลดไฟล์ประเภทนี้ที่นี่ได้",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "แอตทริบิวต์ HTML (ไม่บังคับ)",
    "Event handler attributes like '{attribute}' are not allowed.": "ไม่อนุญาตแอตทริบิวต์ตัวจัดการเหตุการณ์ เช่น '{attribute}'",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' ใช้ค่า javascript: ไม่ได้",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' ใช้ค่าสไตล์ที่ไม่ปลอดภัยไม่ได้",
    "Could not parse HTML attributes near '{fragment}'.": "ไม่สามารถแยกวิเคราะห์แอตทริบิวต์ HTML ใกล้ '{fragment}'",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' ไม่ใช่แอตทริบิวต์ HTML ที่อนุญาต",
  };

export const MEDIA_LIBRARY_I18N = {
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
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "แก้ไข “{title}”",
    "View \"{title}\" larger": "ดู “{title}” แบบขยาย",
    "native": "ขนาดต้นฉบับ",
    "failed to read file": "ไม่สามารถอ่านไฟล์ได้",
    "File to upload": "ไฟล์ที่จะอัปโหลด",
    "Choose file": "เลือกไฟล์",
    "No file chosen": "ไม่ได้เลือกไฟล์",
    "Alt text (optional)": "ข้อความอื่น (ไม่บังคับ)",
    "Uploading…": "กำลังอัปโหลด…",
    Upload: "อัปโหลด",
    "No media uploaded yet.": "ยังไม่มีการอัปโหลดสื่อ",
    "Use Upload image above to add your first file.": "ใช้ปุ่มอัปโหลดรูปภาพด้านบนเพื่อเพิ่มไฟล์แรกของคุณ",
    "Preview not available": "ไม่มีตัวอย่างให้แสดง",
    "Untitled asset": "สื่อไม่มีชื่อ",
    "Download original": "ดาวน์โหลดต้นฉบับ",
  };

export const copy = {
  ...MEDIA_LIBRARY_I18N,
  ...MEDIA_TOOLBAR_BASE_I18N,
  ...MEDIA_EDIT_PANEL_I18N,
  ...MEDIA_HTML_ATTRIBUTES_I18N,
  ...MEDIA_DIALOGS_BASE_I18N,
  ...MEDIA_HOOKS_I18N,
  ...MEDIA_ADDONS_I18N,
};
