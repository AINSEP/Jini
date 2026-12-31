import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "แอตทริบิวต์", "e.g. Enter your work email": "เช่น ป้อนอีเมลที่ทำงานของคุณ", "Existing fields cannot be removed once created": "ไม่สามารถลบฟิลด์ที่มีอยู่หลังจากสร้างแล้ว", "Loading submission…": "กำลังโหลดการส่ง…", "Loading submissions…": "กำลังโหลดการส่ง…", "Form sections": "ส่วนของแบบฟอร์ม", "Loading form…": "กำลังโหลดแบบฟอร์ม…", "Loading forms…": "กำลังโหลดแบบฟอร์ม…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "ฟิลด์ที่ไม่รู้จัก",

    "Created / Updated": "สร้าง / อัปเดต",
    "Created {created} · Updated {updated}": "สร้าง {created} · อัปเดต {updated}",
    "Created {date}": "สร้าง {date}",
    "Updated {date}": "อัปเดต {date}",
    "Builder": "ตัวสร้าง",
    "HTML": "HTML",
    "Form authoring mode": "โหมดแก้ไขแบบฟอร์ม",
    "Form HTML": "HTML ของแบบฟอร์ม",
    "Copy HTML embed": "คัดลอกโค้ดฝัง HTML",
    "Copied!": "คัดลอกแล้ว!",
    "Could not copy embed": "ไม่สามารถคัดลอกโค้ดฝังได้",
    "Send": "ส่ง",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "ฟอร์มนี้มีการเปลี่ยนแปลงหลังจากที่คุณเปิด โหลดใหม่เพื่อดูเวอร์ชันล่าสุด",
    "Reload form": "โหลดฟอร์มใหม่",
    "Reloading discards your unsaved changes.": "การโหลดใหม่จะทิ้งการเปลี่ยนแปลงที่ยังไม่ได้บันทึก",
    "Create form": "สร้างแบบฟอร์ม",
    Form: "แบบฟอร์ม",
    "Configure a new form's fields.": "กำหนดค่าฟิลด์ของแบบฟอร์มใหม่",
    "Configure this form's fields, or review its submissions.": "กำหนดค่าฟิลด์ของแบบฟอร์มนี้ หรือตรวจสอบข้อมูลที่ส่ง",
    Submissions: "ข้อมูลที่ส่ง",
    "Back to forms": "กลับไปที่แบบฟอร์ม",
    "Actions for form \"{name}\"": "การดำเนินการสำหรับแบบฟอร์ม \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "ย้ายไปถังขยะหรือไม่",
    "Move to trash": "ย้ายไปถังขยะ",
    Move: "ย้าย",
    "to trash? It will disappear from the site and from this list.": "ไปถังขยะหรือไม่ จะหายไปจากเว็บไซต์และรายการนี้",
    "Field attributes —": "แอตทริบิวต์ของฟิลด์ —",
    "CSS classes": "คลาส CSS",
    "HTML attributes": "แอตทริบิวต์ HTML",
    Value: "ค่า",
    Remove: "นำออก",
    "Add attribute": "เพิ่มแอตทริบิวต์",
    ID: "ID",
    Type: "ประเภท",
    Req: "จำเป็น",
    "Max length": "ความยาวสูงสุด",
    "Add field": "เพิ่มฟิลด์",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "ข้อความสั้น", "ย่อหน้า", "อีเมล", "โทรศัพท์", "ที่อยู่เว็บไซต์", "ตัวเลข", "แถบเลื่อน", "วันที่", "เวลา", "วันที่และเวลา",
    "ดรอปดาวน์", "รายการเลือกหลายรายการ", "ปุ่มตัวเลือก", "ช่องทำเครื่องหมาย", "ช่องทำเครื่องหมายหลายช่อง", "สวิตช์เปิดปิด", "อัปโหลดไฟล์", "ค่าที่ซ่อนไว้",
    "ข้อความ", "ตัวเลือก", "ตัวเลขและวันที่", "อื่นๆ",
    "การตั้งค่าฟิลด์ —", "การตั้งค่าฟิลด์ \"{name}\"", "คลาส CSS และแอตทริบิวต์ HTML", "จำเป็น", "การตั้งค่า", "ข้อความตัวอย่าง",
    "ข้อความช่วยเหลือ", "แสดงใต้ฟิลด์และโปรแกรมอ่านหน้าจอจะอ่านออกเสียง", "ตัวเลือก",
    "ป้ายกำกับคือสิ่งที่ผู้เยี่ยมชมเห็น ค่าคือสิ่งที่บันทึกในการส่ง และจะตามป้ายกำกับจนกว่าคุณจะแก้ไข",
    "ป้ายกำกับตัวเลือก {n}", "ค่าตัวเลือก {n}", "ตัวเลือก {n} ถูกเลือกเป็นค่าเริ่มต้น", "ย้ายตัวเลือก {n} ขึ้น", "ย้ายตัวเลือก {n} ลง", "ลบตัวเลือก {n}", "เพิ่มตัวเลือก",
    "ค่าเริ่มต้น", "ทำเครื่องหมายไว้ตามค่าเริ่มต้น", "ไม่มี", "ความยาว", "ความยาวขั้นต่ำ", "ต่ำสุด", "สูงสุด", "รูปแบบ",
    "ไม่บังคับ คำตอบทั้งหมดต้องตรงกัน เช่น [0-9]+ สำหรับตัวเลขเท่านั้น ไม่รองรับกลุ่ม | และการทำซ้ำมากกว่าหนึ่งครั้ง",
    "ช่วง", "ขั้น", "ไฟล์", "ไม่ต้องเลือกเลยเพื่อรับไฟล์ปลอดภัยทุกประเภท: รูปภาพ วิดีโอ และ PDF", "รูปภาพ", "วิดีโอ", "PDF", "ขนาดสูงสุด (MB)",
    "ความยาวต้องเป็นจำนวนเต็ม", "ค่าต่ำสุดต้องไม่เกินค่าสูงสุด", "ไม่รองรับรูปแบบนี้", "ป้อนตัวเลขสำหรับต่ำสุด สูงสุด และขั้น",
    "ขั้นต้องมากกว่า 0", "เพิ่มตัวเลือกอย่างน้อยหนึ่งรายการ", "ทุกตัวเลือกต้องมีป้ายกำกับและค่าที่ไม่ซ้ำกัน", "ค่าเริ่มต้นต้องเป็นตัวเลข", "ขนาดสูงสุดคือ 10 MB",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["ทิ้งการเปลี่ยนแปลงที่ยังไม่บันทึกไหม", "การเปลี่ยนแปลงในฟอร์มนี้ยังไม่ได้บันทึก", "ทิ้งการเปลี่ยนแปลง", "แก้ไขต่อ",
    "คลาสไม่มีข้อจำกัด เช่น Tailwind md:col-span-2 ชื่อแอตทริบิวต์ต้องเป็น aria-*, data-* หรือแอตทริบิวต์เลย์เอาต์ที่ปลอดภัย ตัวจัดการเหตุการณ์อย่าง onclick จะถูกปฏิเสธ"];

export const FORMS_LIST_I18N = {
    Back: "ย้อนกลับ",
    Content: "เนื้อหา",
    Forms: "แบบฟอร์ม",
    "Manage the forms embedded across the site and their submissions.":
      "จัดการแบบฟอร์มที่ฝังอยู่ทั่วทั้งเว็บไซต์และข้อมูลที่ส่ง",
    "New form": "แบบฟอร์มใหม่",
    "No forms yet.": "ยังไม่มีแบบฟอร์ม",
    "Create your first form to start collecting submissions.": "สร้างแบบฟอร์มแรกของคุณเพื่อเริ่มรวบรวมข้อมูลที่ส่ง",
    Slug: "ชื่อ URL",
    Fields: "ฟิลด์",
    Notify: "แจ้งเตือน",
    off: "ปิด",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "คำตอบจะถูกส่งไปที่ใด",
    "กำลังโหลดผู้ให้บริการแบบฟอร์ม…",
    "คำตอบจะบันทึกไว้ในกล่องขาเข้าของเว็บไซต์นี้",
    "คำตอบจะได้รับการตรวจสอบตามช่องในแบบฟอร์มของคุณ",
    "การป้องกันสแปมเปิดอยู่",
    "บอทและการส่งซ้ำจะถูกบล็อก โดยค่าเริ่มต้นผู้เยี่ยมชมส่งแบบฟอร์มได้ไม่เกิน 5 ครั้งต่อนาที และส่งได้หลังเปิดแบบฟอร์มอย่างน้อย 1 วินาที",
    "หน้าที่คุณส่งออกอาจได้รับการป้องกันน้อยกว่า หากคุณเขียนโค้ดฝังเอง ให้คงช่องที่ซ่อนอยู่ใน HTML ที่คัดลอกไว้",
    "หากเปลี่ยนค่านี้ ช่องและคำตอบก่อนหน้าจะยังอยู่ จากนั้นให้เผยแพร่ทุกหน้าที่แสดงแบบฟอร์มนี้อีกครั้ง",
    "แบบฟอร์มนี้รับคำตอบไม่ได้เพราะผู้ให้บริการแบบฟอร์มปิดอยู่หรือทำงานผิดพลาด ให้เปิดใช้ปลั๊กอินในหน้าปลั๊กอินหรือเลือกผู้ให้บริการรายอื่น ตัวเลือกที่บันทึกไว้จะยังอยู่ และการเปลี่ยนแปลงอื่นยังบันทึกได้",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "กลับไปที่ข้อมูลที่ส่ง",
    "Submitted at": "ส่งเมื่อ",
    "Schema hash": "แฮชของโครงสร้าง",
    "Technical details": "รายละเอียดทางเทคนิค",
    "Source IP": "IP ต้นทาง",
    "Delete submission": "ลบข้อมูลที่ส่ง",
    "Confirm delete": "ยืนยันการลบ",
    "Delete permanently?": "ลบอย่างถาวรหรือไม่",
    "This cannot be undone.": "การกระทำนี้ไม่สามารถย้อนกลับได้",
    "It will disappear from this list. You can restore it from the Trash.": "จะหายไปจากรายการนี้ คุณสามารถกู้คืนได้จากถังขยะ",
    View: "ดู",
    "Load more": "โหลดเพิ่มเติม",
    "Loading…": "กำลังโหลด…",
    "No submissions yet.": "ยังไม่มีข้อมูลที่ส่ง",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "th": FIELD_SETTINGS_TRANSLATIONS } })["th"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "th": FORMS_LEAVE_GUARD_TRANSLATIONS } })["th"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "th": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["th"],
};
