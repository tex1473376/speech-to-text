# Project Memory: AI Speech-to-Text (OAG) — โฟลเดอร์ exp

> อัปเดตล่าสุด: 11 ธ.ค. 2569 — เพิ่มระบบหน้าเว็บ (Web UI) ครบวงจร

## 1. ภาพรวมและ Tech Stack
- **เป้าหมาย:** ทดลอง/พิสูจน์ความเป็นไปได้ของระบบถอดเสียงภาษาไทยสำหรับงานคดีของสำนักงานอัยการสูงสุด บนเครื่องเดี่ยว (Offline 100%)
- **Tech Stack ที่ใช้จริงใน exp:**
  - `whisper.cpp` v1.9.6 (build b5907, `whisper-cli.exe`, CPU x64)
  - โมเดล `ggml-large-v3-q5_0.bin` (1.03 GB, quantized q5_0) — ภาษาไทย, ความมั่นใจ ~91%
  - `ffmpeg` 9.1 (Gyan essentials) แปลงเสียงเป็น WAV 16 kHz mono
  - Node.js v24 — **ไม่มี dependency ภายนอกเลย** (ใช้ `node:http`, `fs`, `child_process`, `fetch`)
  - PowerShell 5.1 (สคริปต์ CLI เดิม)
  - Ollama + `qwen2.5:3b` (สรุปเชิงสร้างสรรค์ ภายในเครื่อง)
- **ฮาร์ดแวร์เครื่องทดลอง:** Windows 11, i5-14500 (14C), RAM 16 GB, ไม่มี GPU NVIDIA (Intel UHD 770)
- **คำสั่งสำคัญ:**
  - **หน้าเว็บ:** `cd C:\oag_exp && node server.js` → http://127.0.0.1:5173
  - **ทดสอบ API:** `node C:\oag_exp\scripts\smoke-test.js` (ผ่าน 28/28)
  - **CLI:** `.\scripts\transcribe.ps1 -InputPath .\input\sample01.mp3 -Summary`
  - **วัดความแม่นยำ:** `node scripts\evaluate.js <ref.txt> <hyp.txt>`

## 2. แผนผังไฟล์สำคัญ (Key File Map)

### หน้าเว็บ (ใหม่)
- `server.js` : HTTP server + router + SSE + upload + Range audio (bind 127.0.0.1:5173)
- `lib/store.js` : เก็บงานที่ `data/jobs/<id>/` (atomic write), `resolveRoot()` แก้ปัญหา Node realpath พาธไทย
- `lib/queue.js` : คิว sequential, ตำแหน่งคิว, ยกเลิก (AbortController), ETA จากความเร็วที่วัดได้
- `lib/pipeline.js` : ffmpeg → whisper-cli (`-oj -osrt -ovtt -otxt`) → normalize → diarize → summary
- `lib/diarize.js` : เดาผู้พูด (F0 autocorrelation + log-mel 16 แถบ + centroid/rolloff → k-means, silhouette)
- `lib/summary.js` : extractive (bigram scoring) + Ollama `/api/chat` streaming
- `lib/export.js` : txt/srt/vtt/json/md (+ พิมพ์ PDF ผ่านเบราว์เซอร์)
- `public/index.html|app.js|styles.css` : UI 4 แท็บ (ข้อความ/ผู้สนทนา/สรุป/ส่งออก)

### CLI เดิม
- `scripts/transcribe.ps1` : pipeline หลัก (ffmpeg → whisper-cli → postprocess) — ต้องบันทึกเป็น UTF-8 **with BOM**
- `scripts/postprocess.js` : whisper JSON → `.transcript.md` + `.segments.csv` (LOW_CONF = 0.60)
- `scripts/summarize.js` : สรุป 3 ระดับแบบ extractive → `.summary.md`
- `scripts/evaluate.js` : CER (ค่าเริ่มต้น) / WER (`--spaces`)
- `scripts/glossary.json` : ข้อเสนอแก้คำ (ไม่แก้ข้อความอัตโนมัติ)
- `scripts/lib/keywords.js` : สกัดคำสำคัญแบบ maximal repeated substring (ไม่ต้องตัดคำ)
- `scripts/smoke-test.js` : ทดสอบ API end-to-end (28 checks)
- `scripts/setup.ps1` : ติดตั้งครั้งแรก (โหลด ffmpeg/whisper/โมเดล + junction `C:\oag_exp`) — ข้อความ ASCII ทั้งไฟล์ ไม่ต้องใช้ BOM

### ข้อมูล/ไบนารี
- `bin/ffmpeg/bin/ffmpeg.exe|ffprobe.exe`, `bin/whisper/whisper-cli.exe` (portable)
- `models/ggml-large-v3-q5_0.bin`
- `input/`, `work/`, `output/`, `data/jobs/`, `logs/`, `_dl/` (ลบได้)
- `docs/prototype-report.md` : รายงานผลการทดลอง (อัปเดตหัวข้อ 4.4 Web UI แล้ว)

## 3. สถานะปัจจุบัน (Current Status)

- **กำลังทำอยู่ (In Progress):** ไม่มีงานค้าง — push ขึ้น GitHub เรียบร้อย (repo ปัจจุบันเป็น Public ผู้ใช้พิจารณาตั้งเป็น Private เองถ้าต้องการ)
- **สิ่งที่ทำเสร็จแล้วล่าสุด (Recently Completed):**
  - [x] อ่านและสรุป TOR (WER ≤10%, 8,000 ชม./เดือน, Diarization, Summary 3 ระดับ, Web Portal, 10.45 ลบ., 270 วัน)
  - [x] ติดตั้ง ffmpeg + whisper-cli + โมเดล large-v3-q5_0 (portable, offline)
  - [x] ถอดเสียงจริง: 2 นาที (0.97x RT, conf 88.8%) และทั้งไฟล์ 12:25 (0.76x RT, 175 segments, conf 91.3%)
  - [x] สคริปต์ postprocess / summarize / evaluate / glossary / keywords
  - [x] **Web UI ครบวงจร**: อัปโหลด → คิว+SSE → ข้อความ+player → ผู้สนทนา → สรุป (extractive + Ollama) → ส่งออก
  - [x] Speaker diarization เชิงสัญญาณ (F0 + log-mel + k-means) พร้อม forceK 2–4 และคำเตือนใน UI
  - [x] `scripts/smoke-test.js` ผ่าน 28/28 (upload/diarize/speakers/delete-while-running/corrections/export/audio-range/AI summary)
  - [x] ตรวจ UI จริงในเบราว์เซอร์ (แก้บั๊ก `[hidden]` ถูก `display:flex` ทับ, toolbar ตกบรรทัด)
  - [x] งานไฟล์เต็มผ่านเว็บครบ: `bkvv` 746 วิ ใน 1,055 วิ (0.71x RT, 175 segments, conf 90.9%, diar k=2 q=0.576, F0 sep 1.62×) และ `uxea` 949 วิ
  - [x] ETA คำนวณจาก % จริงของ whisper (`lib/pipeline.js`) + บันทึกความเร็วงานที่เสร็จเพื่อประมาณคิว (`queue.recordSpeed`)
  - [x] แก้บั๊ก route DELETE (`sub === '/'` ต้องเป็น `''`) — ปุ่มลบงานเคยใช้ไม่ได้เลย; เพิ่มกลไกลบงานขณะประมวลผล (`deletedIds` ใน server.js) และคืนค่า `meta` ใน response ของ `/diarize`
  - [x] **แก้คำผิด**: ดับเบิลคลิกแก้ข้อความตรงช่วง → diff หาคู่คำ (แตกสตริงย่อยหลายระดับสำหรับไทย) → ถามแทนทุกจุดแบบเลือกได้ (radio รายกลุ่ม) → แผง "รายการคำที่แก้ไข" + ไฮไลต์ + เลิกทำ (snapshot) · API `/corrections/preview|apply|revert` + `/segments/text` · เก็บ `originalText` ทุกช่วงที่แก้, JSON export มีประวัติครบ · ทดสอบ UI จริงครบวงจร
  - [x] **เตรียม GitHub**: ติดตั้ง Git 2.56 + GitHub CLI 2.106 ผ่าน winget ให้แล้ว · `git init` + commit แรกในเครื่อง (`main`) · `.gitignore` กันข้อมูลงาน/ไฟล์เสียง/ไบนารี/โมเดลทุกชนิด (จับได้ว่าเคยมี MP3 ต้นฉบับ 11 MB ที่ root ถูก stage — ถอดออกและเพิ่มกฎ `/*.mp3` ฯลฯ แล้ว) · `scripts/setup.ps1` + README ส่วนติดตั้ง · จำลอง clone ไปTemp: ไม่มีข้อมูลติดไป, เซิร์ฟเวอร์จาก clone ถอดไฟล์ 20 วิสำเร็จ · push ขึ้น repo จริงของผู้ใช้แล้ว (ดูรายการถัดไป)
  - [x] Push ขึ้น GitHub แล้วที่ `https://github.com/tex1473376/speech-to-text.git` (branch `main`, HEAD `721ea35` ตรงกับโลคอล) ผ่าน Git Credential Manager — **repo ตอนนี้เป็น Public** (ตรวจแบบไม่ล็อกอินตอบ 200) เนื้อหาใน repo สแกนแล้วไม่มีข้อมูลงานจริง แต่ถ้าต้องการ Private ให้เปลี่ยนใน Settings ของ repo เอง
- **งานถัดไป (Next Steps):**
  - [ ] สร้างข้อความอ้างอิง (ground truth) 10–20 นาที แล้ววัด CER จริงเทียบเกณฑ์ ≤10%
  - [ ] ขยาย `scripts/glossary.json` ด้วยศัพท์จากสำนวนจริง (ชื่อมาตรา, หน่วยงาน, คำเรียกคู่ความ)
  - [ ] ลอง `faster-whisper` (CTranslate2) เทียบความเร็วบน CPU
  - [ ] เพิ่ม VAD (Voice Activity Detection) ตัดช่วงเงียบ/ดนตรี ลดเวลาและ hallucination
  - [ ] ระบบจริง: GPU Server (VRAM ≥94 GB), pyannote/NeMo, OpenSearch, RBAC + audit trail, AES-256 at rest

## 4. กฎเหล็กและข้อควรระวัง (สำคัญมาก)

1. **ต้องรันผ่าน junction `C:\oag_exp`** — PowerShell 5.1 และ whisper-cli ส่ง argument เป็น ANSI
   ทำให้พาธอักษรไทยกลายเป็น `D:\??????? ...` แล้วอ่านไฟล์ไม่พบ (มี guard ใน transcribe.ps1 และ server.js)
2. **Node จะ realpath โมดูลหลัก** → `__dirname` กลายเป็นพาธไทยแม้รันจาก junction
   แก้แล้วด้วย `resolveRoot()` ใน `lib/store.js` (เลือก process.cwd() ที่เป็น ASCII)
3. **ไฟล์ `.ps1` ต้องเป็น UTF-8 with BOM** ไม่งั้น PowerShell 5.1 parse ผิด ("Unexpected token")
4. **`$ErrorActionPreference='Stop'` + `2>&1` บน native command** ทำให้เกิด `NativeCommandError` — อ่าน duration ด้วย `ffprobe` แทน
5. **ห้ามส่งข้อมูลเสียง/ข้อความออกนอกเครื่อง** — ยกเว้น Ollama ที่ `127.0.0.1:11434` เท่านั้น
6. **ห้ามแก้ข้อความถอดความอัตโนมัติ** — glossary เป็นเพียง "ข้อเสนอ"; ข้อความหลักต้องคงสัทลักษณ์ (verbatim)
7. **ห้ามสรุปแบบแต่งเติม** — สรุปต้องมาจากข้อความถอดความเท่านั้น และติดป้าย "ต้องตรวจทาน" เสมอ
8. **`[hidden]` ใน CSS** — ต้องมี `[hidden]{display:none!important}` เพราะ `display:flex` ทับ attribute
9. **ห้ามรัน server ด้วย `Start-Process` ใน shell tool** — process จะถูกฆ่าเมื่อคำสั่งจบ ต้องใช้ `background: true`
10. **Speaker diarization ไม่ใช่การระบุตัวบุคคล** — ต้องมีคำเตือนใน UI และให้แก้ด้วยมือได้ทุกช่วง
11. **k-means: กลุ่มว่าง/กลุ่มเล็ก** — `silhouette()` ตัดสินว่า k ไม่ valid ถ้ากลุ่มเล็กกว่า 2% ของจุด
12. ไฟล์ใน `work/`, `output/`, `data/jobs/` เป็น plaintext ไม่เข้ารหัส → ต้องลบเมื่อเลิกทดสอบ
13. Python ในเครื่องเป็น 3.15 (ใหม่เกินไป) → หลีกเลี่ยง torch/pyannote บนเครื่องนี้ ใช้ Node/PowerShell แทน
14. **Routing ใน server.js:** regex จับ `sub` เป็น `''` สำหรับ `/api/jobs/:id` (ไม่ใช่ `'/'`) — DELETE เคยพังเงียบเพราะจุดนี้ ต้องทดสอบด้วย smoke-test เสมอเมื่อแก้ route
15. **งานค้างใน data/jobs:** ตอนนี้มีงานซ้ำจากทดสอบจริง (`uxea` done, `83mj` canceled, ไฟล์เสียงไฟล์เดียวกัน) — ลบผ่านปุ่ม "ลบงานนี้" ในเว็บได้เลย ไม่ต้องลบโฟลเดอร์เอง
16. **Git:** origin = `https://github.com/tex1473376/speech-to-text.git`, branch `main` track origin แล้ว · identity ของ 2 commits แรกเป็นแบบชั่วคราว (`oag-prototype@localhost`) — ถ้าต้องการชื่อจริงให้ตั้ง `git config user.name/email` ไว้ใช้กับ commits ถัดไป (แก้ย้อนหลังต้อง force-push) · repo ตอนนี้ **Public** ระวังอย่า commit ข้อมูลงานจริงลงไป แม้จะ private ในอนาคตก็ตาม · ไฟล์ MP3 ที่ root โปรเจกต์ยังวางอยู่ (ถูก ignore แล้ว ไม่เข้า repo) ย้ายเข้า `input/` หรือลบได้ตามสะดวก · ตรวจ `git status` ทุกครั้งก่อน commit ห้ามมีสื่อ/data ปน
