# Claude for Zen

ส่วนขยาย sidebar สำหรับ Zen Browser / Firefox ให้ Claude อ่านและควบคุมแท็บที่คุณล็อกอินไว้ (คลิก พิมพ์ เลื่อน เปลี่ยนหน้า จับภาพหน้าจอ จัดการแท็บ)

## ติดตั้งแบบชั่วคราว (ทดลอง)
1. เปิด `about:debugging#/runtime/this-firefox` ใน Zen
2. กด **Load Temporary Add-on…** แล้วเลือกไฟล์ `manifest.json`
3. เปิดหน้า Settings ของส่วนขยาย ใส่ Anthropic API key
4. กด `Alt+Shift+C` หรือไอคอนบน toolbar เพื่อเปิด sidebar

(ต้องโหลดใหม่ทุกครั้งที่รีสตาร์ท)

## ติดตั้งถาวร
ส่วนขยายต้องมีลายเซ็น: อัปโหลด `claude-for-zen.zip` ที่ https://addons.mozilla.org/developers/ เป็น "On your own" (unlisted) จะได้ไฟล์ .xpi ที่เซ็นแล้ว ฟรี แล้วลากเข้า Zen

## ความปลอดภัย
- เนื้อหาหน้าเว็บที่ Claude อ่านจะถูกส่งไป api.anthropic.com
- ค่าเริ่มต้นจะถามก่อนคลิก/พิมพ์/เปลี่ยนหน้า (ปิดได้ใน Settings) ช่วยลดความเสี่ยง prompt injection จากหน้าเว็บ
- API key เก็บใน storage ของส่วนขยายแบบไม่เข้ารหัส แนะนำให้ตั้งวงเงินที่ key
- ข้อจำกัด: ใช้ไม่ได้บนหน้า about:, addons.mozilla.org, PDF viewer; ไม่รองรับ iframe ข้ามโดเมน; key event เป็น synthetic (บางเว็บอาจไม่ตอบสนอง)
