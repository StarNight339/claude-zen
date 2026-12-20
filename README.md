# Claude for Zen

ส่วนขยาย sidebar สำหรับ Zen Browser / Firefox 140+ ให้ Claude อ่านและควบคุมแท็บที่คุณล็อกอินไว้ (คลิก พิมพ์ เลื่อน เปลี่ยนหน้า จับภาพหน้าจอ จัดการแท็บ) รวมถึงเนื้อหาใน iframe

ต้องมี Anthropic API key จาก [Claude Console](https://platform.claude.com/) ค่าใช้จ่ายคิดตาม token ที่ใช้

## Build
ต้องมี Node.js 24
```
npm ci
npm run build      # สร้าง dist/
npm test
npm run lint
```

## ทดลองแบบชั่วคราว
1. รัน `npm run build`
2. เปิด `about:debugging#/runtime/this-firefox` ใน Zen กด **Load Temporary Add-on…** แล้วเลือก `dist/manifest.json`
3. ใส่ API key ในหน้า Settings ของส่วนขยาย
4. กด `Alt+Shift+C` หรือไอคอนบน toolbar เพื่อเปิด sidebar

ต้องโหลดใหม่ทุกครั้งที่เปิด Zen ใหม่

## ติดตั้งถาวร
ส่วนขยายต้องมีลายเซ็นจาก Mozilla แบบ unlisted (ไม่ขึ้นหน้าร้าน)

1. สร้าง API credentials ที่ https://addons.mozilla.org/developers/addon/api/key/
2. ตั้งค่าในเทอร์มินัลของคุณเอง แล้วเซ็น (PowerShell)
   ```
   $env:WEB_EXT_API_KEY = "user:..."
   $env:WEB_EXT_API_SECRET = "..."
   npm run sign
   ```
3. ลากไฟล์ `.xpi` จาก `artifacts/` เข้า Zen

หรือรัน `npm run package` แล้วอัปโหลดไฟล์ zip ใน `artifacts/` เองที่ https://addons.mozilla.org/developers/ โดยเลือก "On your own"

`sidebar.js` เป็นไฟล์ที่ bundle แล้ว Mozilla อาจขอซอร์สโค้ด ให้ส่ง repo นี้พร้อมขั้นตอน Build ด้านบน

**อัปเดตเวอร์ชัน:** เพิ่ม `version` ใน `package.json` (เวอร์ชันเดิมเซ็นซ้ำไม่ได้) แล้วเซ็นและติดตั้งใหม่ การตั้งค่าและแชทยังอยู่ ไม่มีการอัปเดตอัตโนมัติ

## สิทธิ์
- ค่าเริ่มต้นจะถามก่อนคลิก พิมพ์ หรือเปลี่ยนหน้า โดยอนุญาตได้ทีละครั้ง เฉพาะเว็บนั้นในงานนี้ หรือเว็บนั้นเสมอ
- ตั้งกฎรายเว็บได้ใน Settings เว็บที่ Block ไว้ Claude จะอ่าน จับภาพ หรือเปิดไม่ได้ กฎแยกตาม host เช่น `example.com` กับ `www.example.com` เป็นคนละเว็บ
- การอ่านแท็บอื่นนอกจากแท็บที่เริ่มงานจะถามก่อนเสมอ แต่ Claude เห็นชื่อและ URL ของแท็บในหน้าต่างเดียวกันได้ ยกเว้นเว็บที่ Block
- ไม่กรอกช่องที่ดูเป็นรหัสผ่าน รหัส OTP หรือบัตรเครดิต การตรวจนี้ดูจากชื่อและชนิดของช่อง จึงอาจพลาดได้ในบางเว็บ

## ข้อมูลและความปลอดภัย
- เนื้อหาหน้าเว็บและภาพหน้าจอที่ Claude อ่านจะถูกส่งไป api.anthropic.com
- API key และแชท 30 รายการล่าสุด (รวมเนื้อหาเว็บและภาพหน้าจอ) เก็บในโปรไฟล์เบราว์เซอร์แบบไม่เข้ารหัส ปิดการเก็บแชทได้ใน Settings และไม่เก็บแชทในหน้าต่างส่วนตัว แนะนำให้ตั้งวงเงินที่ key
- หน้าเว็บอาจมีข้อความหลอกให้ Claude ทำสิ่งที่คุณไม่ได้สั่ง (prompt injection) การขออนุญาตช่วยลดความเสี่ยง แต่ไม่ได้กันได้ทั้งหมด อ่านสิ่งที่ขอก่อนกด Allow

## ข้อจำกัด
- ใช้ไม่ได้บนหน้า `about:`, addons.mozilla.org และ PDF viewer
- การคลิกและพิมพ์เป็น event จำลอง บางเว็บอาจไม่ตอบสนอง
