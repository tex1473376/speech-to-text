# AI Speech-to-Text Prototype (OAG) — สภาพแวดล้อมทดลอง

ชุดทดลองถอดเสียงภาษาไทยแบบ Offline ทั้งหมด (ไม่มีการส่งข้อมูลออกนอกเครื่อง) ด้วย
`whisper.cpp` (CPU) + `ffmpeg` + สคริปต์จัดรูปแบบผลลัพธ์ภาษาไทย

> ⚠️ นี่คือ **ห้องทดลอง (exp)** สำหรับพิสูจน์ความเป็นไปได้บนเครื่องเดี่ยว ไม่ใช่ระบบ production
> ระบบจริงตาม TOR ต้องรันบน GPU Server (VRAM ≥ 94 GB) เพื่อรองรับ 8,000 ชั่วโมง/เดือน

## โครงสร้างโฟลเดอร์

```
exp/
├─ server.js       เว็บเซิร์ฟเวอร์ + API (zero dependency, bind 127.0.0.1:5173)
├─ lib/            store · queue · pipeline · diarize · summary · export
├─ public/         index.html · app.js · styles.css (HTML/CSS/JS ล้วน)
├─ data/jobs/<id>/ ไฟล์เสียง + meta.json + transcript.json + summary.md แยกตามงาน
├─ bin/            ffmpeg.exe, whisper-cli.exe (portable ไม่ต้องติดตั้งลงระบบ)
├─ models/         ggml-large-v3-q5_0.bin (โมเดลถอดเสียง 1.03 GB)
├─ input/          ไฟล์เสียงต้นฉบับ
├─ work/           WAV 16kHz ที่แปลงแล้ว (ไฟล์กลาง)
├─ output/         .txt .json .srt .vtt .transcript.md .segments.csv .summary.md
├─ scripts/
│  ├─ setup.ps1            ติดตั้งครั้งแรก (โหลด ffmpeg/whisper/โมเดล + สร้าง junction)
│  ├─ transcribe.ps1     ตัวสั่งงานหลัก (ffmpeg → whisper → postprocess → summary)
│  ├─ postprocess.js     Metadata Block + Transcript + ข้อเสนอแก้คำจาก glossary
│  ├─ summarize.js       สรุป 3 รูปแบบ (Raw / Brief / Comprehensive)
│  ├─ evaluate.js        วัด CER/WER เทียบข้อความอ้างอิง
│  ├─ smoke-test.js      ทดสอบ API หน้าเว็บแบบ end-to-end (28 รายการ)
│  ├─ glossary.json      คลังคำศัพท์สำหรับ "ข้อเสนอการแก้ไข" (ไม่แก้ข้อความอัตโนมัติ)
│  └─ lib/keywords.js    สกัดคำสำคัญแบบไม่ต้องมีพจนานุกรมตัดคำ
├─ logs/                log ของ whisper แต่ละงาน
└─ _dl/                 ไฟล์ดาวน์โหลด (ลบได้)
```

> **หมายเหตุ:** `bin/`, `models/`, `data/jobs/`, `input/`, `work/`, `output/`, `logs/` และ `_dl/`
> **ไม่ได้อยู่ใน Git** (ดู `.gitignore`) — ติดตั้งผ่าน `scripts/setup.ps1` และข้อมูลงานจริง
> (ไฟล์เสียง/ข้อความถอดความ) จะไม่มีวันถูกส่งขึ้น repository

## การติดตั้ง (ครั้งแรก)

**ความต้องการ:** Windows 10/11 (64-bit) · Node.js 20+ (ทดสอบกับ 24.x — ดาวน์โหลดที่ nodejs.org) ·
PowerShell 5.1 (มีในตัว) · พื้นที่ว่าง ~1.5 GB · อินเทอร์เน็ต**เฉพาะตอนติดตั้ง** (ตอนใช้งาน offline ทั้งหมด) ·
ทางเลือก: Ollama (`ollama pull qwen2.5:3b`) สำหรับปุ่ม "สรุปด้วย AI ภายใน"

```powershell
git clone <repo-url>
cd <โฟลเดอร์โปรเจกต์>
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
cd C:\oag_exp          # junction ที่ setup สร้างให้ (จำเป็นถ้าพาธมีอักษรไทย อ่านหัวข้อถัดไป)
node server.js
# เปิด http://127.0.0.1:5173
```

`setup.ps1` ทำอะไรบ้าง: ตรวจ Node → ดาวน์โหลด ffmpeg แบบ portable (BtbN), whisper.cpp b5907
และโมเดล `ggml-large-v3-q5_0.bin` (~1 GB) จากต้นทาง → สร้างโฟลเดอร์งาน → สร้าง junction `C:\oag_exp`
รันซ้ำได้ (ไฟล์ที่มีแล้วจะข้าม ยกเว้นใช้ `-Force`); อัปเดตโค้ดด้วย `git pull` แล้วรัน setup อีกครั้งถ้าต้องการ

| อาการ | วิธีแก้ |
|---|---|
| เปิดเว็บไม่ได้ / พอร์ต 5173 ไม่ว่าง | ตั้งพอร์ตอื่น: `$env:PORT=5174; node server.js` |
| ถอดเสียงไม่ได้ "ไม่พบโมเดล" | รัน `scripts\setup.ps1` อีกครั้ง (ตรวจไฟล์ใน `models\`) |
| whisper อ่านไฟล์ไม่พบ / พาธเพี้ยนเป็น `????` | ต้องรันจาก `C:\oag_exp` เท่านั้น (ดูหัวข้อถัดไป) |
| ปุ่มสรุป AI ใช้ไม่ได้ | ติดตั้ง Ollama และ `ollama pull qwen2.5:3b` — สรุปแบบสกัดข้อความยังใช้ได้ปกติ |
| ทดสอบระบบหลังติดตั้ง | `node C:\oag_exp\scripts\smoke-test.js` (ต้องมีงานที่ถอดเสร็จอยู่ก่อน หรืออัปโหลดผ่านเว็บก่อน) |

## สิ่งสำคัญ: พาธโครงการมีอักษรไทย

`whisper-cli.exe` และ PowerShell 5.1 ส่ง argument เป็น ANSI → **อ่านไฟล์ไม่พบ** เมื่อพาธมีอักษรไทย
จึงต้องรันผ่าน junction ที่เป็น ASCII (สร้างไว้แล้ว):

```powershell
cmd /c mklink /J C:\oag_exp "D:\โครงการ ai speech to text\exp"
```

แล้วเรียกสคริปต์จาก `C:\oag_exp\...` (ไฟล์จริงยังอยู่ที่เดิมทุกไฟล์)

## วิธีใช้

### 1) หน้าเว็บ (แนะนำ)

```powershell
cd C:\oag_exp
node server.js
# เปิด http://127.0.0.1:5173
```

หน้าเว็บทำงาน 100% ในเครื่อง (bind `127.0.0.1` เท่านั้น) — ลากไฟล์เสียงมาวาง กรอกชื่อเรื่อง
ระบบจะเข้าคิวและแสดงความคืบหน้าแบบเรียลไทม์ (SSE) จากนั้นแสดง:

- **แท็บข้อความ** — `[HH:MM:SS]` + ป้ายผู้สนทนา, คลิกเวลาเพื่อเล่นช่วงนั้น, ค้นหา, กรองเฉพาะช่วงที่ต้องตรวจทาน, **ดับเบิลคลิกข้อความเพื่อแก้คำ** (ระบบถามว่าจะแทนคำเดียวกันในทุกช่วงหรือไม่ และแสดงรายการคำที่แก้ทุกครั้ง — ต้นฉบับเก็บไว้ใน JSON และเลิกทำได้)
- **แท็บผู้สนทนา** — กด "เดาผู้พูดอัตโนมัติ" (k-means บน F0 + ลายเสียง) แล้วแก้ชื่อ/บทบาท/สีได้
- **แท็บสรุปเนื้อหา** — ข้อความเต็ม / สรุปย่อ / สรุปเชิงลึก (extractive) + ปุ่ม "สรุปด้วย AI ภายใน" (Ollama)
- **แท็บส่งออก** — TXT, SRT, VTT, JSON, Markdown, พิมพ์ PDF

ทดสอบ API ทั้งหมดแบบ end-to-end:

```powershell
node C:\oag_exp\scripts\smoke-test.js
```

> ป้ายผู้สนทนาเป็น **การคาดการณ์** จากคุณลักษณะเสียง ไม่ใช่การระบุตัวบุคคล — ต้องตรวจทานทุกช่วง
> สรุปด้วย AI เป็น **ร่าง** ที่สร้างจากข้อความถอดความเท่านั้น — ต้องตรวจทานก่อนใช้ในสำนวน

#### สถาปัตยกรรมหน้าเว็บ (zero dependency)

```
เบราว์เซอร์ (localhost)
   │  drag & drop / fetch
   ▼
server.js (node:http, bind 127.0.0.1:5173)
   ├─ POST /api/jobs                  รับไฟล์ไบนารีตรง ๆ (header X-Filename/X-Title/X-Language)
   ├─ GET  /api/jobs/:id/events       SSE ส่งความคืบหน้า {stage, percent}
   ├─ คิว sequential (lib/queue.js)    ประมวลผลทีละไฟล์ + ประมาณเวลาที่เหลือ
   ├─ lib/pipeline.js                 ffmpeg → whisper-cli → จัดโครงสร้าง → เดาผู้พูด → สรุป
   ├─ lib/diarize.js                  F0 + log-mel spectral envelope → k-means
   ├─ lib/summary.js                  extractive + Ollama (/api/chat แบบ stream)
   └─ lib/export.js                   txt / srt / vtt / json / md
```

- **ไม่ใช้ npm เลย** — ติดตั้งแบบ offline ได้ทันที ไม่มีความเสี่ยง supply chain
- ไฟล์งานแยกที่ `data/jobs/<id>/` (meta.json, transcript.json, summary*.md, audio)
- ข้อมูลไม่ออกจากเครื่อง: ไม่มี outbound connection ยกเว้น Ollama ที่ `127.0.0.1:11434`

#### วิธีเดาผู้พูด (และข้อจำกัดที่ต้องรู้)

1. แบ่งเสียงเป็นหน้าต่าง 1.6 วินาที (ก้าว 0.8 วินาที) เฉพาะช่วงที่มีเสียงพูด
2. ดึงคุณลักษณะ: **F0** (autocorrelation), **log-mel spectral envelope 16 แถบ**, spectral centroid/rolloff
3. จัดกลุ่มด้วย k-means (6 seeds) แล้วเลือก k จาก silhouette + เงื่อนไขว่า F0 ของแต่ละกลุ่มต่างกัน ≥ 25%
4. ให้คะแนนแต่ละ segment จากหน้าต่างที่ทับซ้อน แล้ว smooth ช่วงสั้นที่ถูกล้อมด้วยผู้พูดคนเดียวกัน
5. ถ้าหลักฐานไม่ชัด ระบบจะตอบ **1 ผู้พูด** ตามจริง (ไม่เดามั่ว) — ผู้ใช้สั่งบังคับ 2/3/4 คนได้จาก dropdown

> ข้อจำกัด: ใช้ไม่ได้ผลเมื่อเสียงซ้อนกัน มีดนตรีดัง หรือผู้พูดเพศเดียวกันเสียงคล้ายกัน
> และไม่ได้ระบุ "ตัวบุคคล" (ไม่มี speaker embedding model) — เป็นเพียงการจัดกลุ่มเสียง

### 2) Command line

```powershell
# ถอดเสียงทั้งไฟล์ + สรุปรายงาน 3 รูปแบบ
C:\oag_exp\scripts\transcribe.ps1 -InputPath C:\oag_exp\input\sample01.mp3 -Summary

# ตั้งชื่อผลลัพธ์ + ชื่อเรื่อง
C:\oag_exp\scripts\transcribe.ps1 -InputPath C:\oag_exp\input\a.m4a -Name khamhai_01 -Title "สอบปากคำพยาน"

# ทดสอบเฉพาะช่วง 2 นาทีแรก
C:\oag_exp\scripts\transcribe.ps1 -InputPath C:\oag_exp\input\sample01.mp3 -Start 0 -Duration 120 -Name test120

# วัดความแม่นยำเทียบข้อความที่ถอดด้วยคน
node C:\oag_exp\scripts\evaluate.js C:\oag_exp\input\ref.txt C:\oag_exp\output\sample01.txt
```

> หมายเหตุ: `-Prompt` รองรับเฉพาะ ASCII เพราะข้อจำกัดการส่ง argument ของ PowerShell 5.1
> (ถ้าต้องใช้ prompt ภาษาไทย ให้เปลี่ยนไปเรียกผ่าน `whisper-server.exe` ซึ่งรับ JSON แบบ UTF-8)

### ผลลัพธ์ที่ได้

| ไฟล์ | หน้าที่ |
|---|---|
| `<name>.txt` | ข้อความล้วน |
| `<name>.json` | ข้อมูลเต็ม (offsets, tokens, probability) สำหรับประมวลผลต่อ |
| `<name>.srt` / `.vtt` | คำบรรยายใต้ภาพ |
| `<name>.transcript.md` | เอกสารพร้อมใช้: Metadata Block + Transcript `[HH:MM:SS] [ผู้พูด 1]` + ธง `[ตรวจสอบความถูกต้อง]` + ข้อเสนอแก้คำ |
| `<name>.segments.csv` | ตาราง segment (start/end/confidence/text) สำหรับ indexing & full-text search |
| `<name>.summary.md` | สรุปรายงาน 3 รูปแบบ (Raw / Brief / Comprehensive) |

## ผลทดสอบจริง (เครื่อง i5-14500, RAM 16 GB, ไม่มี GPU)

| รายการ | ค่า |
|---|---|
| โมเดล | large-v3 q5_0 (1.03 GB) |
| ไฟล์ทดสอบ | เสียงข่าว/การประชุมภาษาไทย 12:25 นาที (175 ช่วงคำพูด) |
| ความเร็วทั้งไฟล์ | 0.76x realtime (16.4 นาที) |
| ความเร็วช่วงทดสอบ 2 นาทีแรก | 0.97x realtime (120 วิ ใช้ 124 วิ, 12 threads) |
| ความมั่นใจเฉลี่ยของโมเดล | 91.3% (ทั้งไฟล์) / 89.3% (2 นาทีแรก) |
| ผ่านหน้าเว็บ (อัปโหลด → ผลลัพธ์) | 2:00 นาที ใช้ 2:27 นาที (รวมแปลงเสียง) |
| ผู้สนทนา (เดาอัตโนมัติ) | 2 กลุ่ม (silhouette 44%, F0 ต่างกัน 1.39×) |
| ข้อผิดพลาดที่พบ | ชื่อเฉพาะ/คำย่อ (`บอร์ด` → `บอด`), คำทับศัพท์, ไม่มีเครื่องหมายวรรคตอน |

## ข้อจำกัดที่ทราบ (ต้องแก้ในเฟสถัดไป)

1. **Speaker Diarization**: ต้นแบบใช้การวิเคราะห์เสียงเชิงสัญญาณ (F0 + ลายเสียง) ไม่ใช่ speaker embedding model
   → แม่นยำปานกลาง ใช้ไม่ได้เมื่อเสียงซ้อน/มีดนตรี/เสียงคล้ายกัน และ **ไม่ได้ระบุตัวบุคคล**
   ระบบจริงควรใช้ `pyannote.audio` / `NeMo` บน GPU (ต้องมี HF token + ดาวน์โหลดโมเดลล่วงหน้าแบบ offline)
2. **ความเร็วบน CPU**: เสียงที่มีดนตรี/เสียงรบกวนทำให้ช้าลงหลายเท่า (fallback หลายรอบ) — ระบบจริงต้องใช้ GPU
3. **ไม่มีเครื่องหมายวรรคตอน/การตัดประโยค**: ต้องเพิ่ม punctuation model หรือใช้ LLM ภายในช่วยจัดรูปแบบ
4. **ศัพท์กฎหมายเฉพาะ**: ใช้ `scripts/glossary.json` เป็นข้อเสนอแก้คำ + ควรวัด CER จริงก่อนอ้าง WER ตาม TOR
5. **ไม่มีการเข้ารหัส/จัดเก็บถาวร**: ไฟล์ใน `work/`, `output/`, `data/jobs/` เป็น plaintext ต้องลบเมื่อทดสอบเสร็จ
6. **สรุปด้วย LLM**: ใช้ `qwen2.5:3b` (เล็ก) — เป็น "ร่าง" คุณภาพจำกัด ระบบจริงควรใช้โมเดล 13B ตาม TOR
7. **ไม่มีระบบล็อกอิน/RBAC/audit trail**: หน้าเว็บ bind localhost เท่านั้น ยังไม่มีผู้ใช้หลายคน

## ข้อกำหนดฮาร์ดแวร์สำหรับระบบจริง (อ้างอิง TOR)

- GPU VRAM ≥ 94 GB, Memory bandwidth ≥ 3.9 TB/s
- RAM ≥ 256 GB, Xeon Gold ≥ 24 core × 2
- Throughput เป้าหมาย 8,000 ชม./เดือน ≈ 11 ชม./ชม. → ต้องใช้ GPU หลายตัว + batching
