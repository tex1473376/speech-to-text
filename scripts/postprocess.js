#!/usr/bin/env node
/**
 * postprocess.js — แปลงผลลัพธ์ JSON ของ whisper.cpp เป็นเอกสารพร้อมใช้
 *
 * ใช้: node postprocess.js <whisper.json> <outDir> <prefix> [ชื่อเรื่อง]
 * สร้าง:
 *   <prefix>.transcript.md   ข้อความถอดความแบบมี [HH:MM:SS] + Metadata Block
 *   <prefix>.segments.csv    ตาราง segment สำหรับ indexing / full-text search
 */
'use strict';
const { extractKeywords } = require('./lib/keywords');
const fs = require('fs');
const path = require('path');

const [, , jsonPath, outDir, prefix, titleArg, sourceArg] = process.argv;
if (!jsonPath || !outDir || !prefix) {
  console.error('usage: node postprocess.js <whisper.json> <outDir> <prefix> [title] [source]');
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/, ''));
const segs = raw.transcription || raw.segments || [];
if (!segs.length) {
  console.error('ไม่พบ segment ในไฟล์ JSON');
  process.exit(2);
}

const LOW_CONF = 0.60; // เกณฑ์ความมั่นใจของโมเดล (เฉลี่ยต่อ segment)

const pad = (n, w = 2) => String(n).padStart(w, '0');
function hhmmss(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function srtTime(sec, sep = ',') {
  const ms = Math.round(sec * 1000);
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor((ms % 3600000) / 60000))}:${pad(Math.floor((ms % 60000) / 1000))}${sep}${pad(ms % 1000, 3)}`;
}

// ---- จัดกลุ่ม segment เป็นย่อหน้า (เว้นวรรคเมื่อหยุดพูดนาน หรือข้อความยาวเกิน) ----
const paras = [];
let cur = null;
for (const s of segs) {
  const text = (s.text || '').replace(/\s+/g, ' ').trim();
  if (!text) continue;
  const from = s.offsets ? s.offsets.from / 1000 : 0;
  const to = s.offsets ? s.offsets.to / 1000 : from;
  const probs = (s.tokens || []).map((t) => t.p).filter((p) => typeof p === 'number');
  const conf = probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : null;

  if (cur && from - cur.end < 2.5) {
    cur.text += ' ' + text;
    cur.end = to;
    cur.conf = cur.conf === null || conf === null ? cur.conf : (cur.conf * cur.n + conf) / (cur.n + 1);
    cur.n += 1;
  } else {
    if (cur) paras.push(cur);
    cur = { start: from, end: to, text, conf, n: 1 };
  }
  if (cur.text.length > 600) { paras.push(cur); cur = null; }
}
if (cur) paras.push(cur);

const totalDur = Math.max(...segs.map((s) => (s.offsets ? s.offsets.to : 0))) / 1000;
const allProbs = segs.flatMap((s) => (s.tokens || []).map((t) => t.p)).filter((p) => typeof p === 'number');
const avgConf = allProbs.length ? allProbs.reduce((a, b) => a + b, 0) / allProbs.length : null;
const lowSegs = segs.filter((s) => {
  const p = (s.tokens || []).map((t) => t.p).filter((x) => typeof x === 'number');
  return p.length && p.reduce((a, b) => a + b, 0) / p.length < LOW_CONF;
});
const lang = (raw.result && raw.result.language) || (raw.params && raw.params.language) || 'th';
const modelName = (raw.model && (raw.model.type || raw.model.path)) || path.basename(jsonPath);

// ---- คำสำคัญ (วลีซ้ำที่ยาวที่สุด จาก lib/keywords.js) ----
const keywords = extractKeywords(segs.map((s) => s.text || '').join(' '));

// ---- เขียน transcript.md ----
const title = titleArg || path.basename(jsonPath).replace(/\.json$/, '');
const L = [];
L.push(`# บันทึกการถอดความ: ${title}`);
L.push('');
L.push('## 1. Metadata & Indexing Block');
L.push('');
L.push('| รายการ | ค่า |');
L.push('|---|---|');
L.push(`| ไฟล์ต้นฉบับ | \`${raw._source || sourceArg || path.basename(jsonPath)}\` |`);
L.push(`| ประเภทเนื้อหา | เสียงสนทนา / การประชุม (ตรวจสอบและระบุประเภทจริงอีกครั้ง) |`);
L.push(`| ความยาวไฟล์ | ${hhmmss(totalDur)} (${totalDur.toFixed(1)} วินาที) |`);
L.push(`| ภาษาที่ตรวจพบ | ${lang} |`);
L.push(`| โมเดลที่ใช้ | ${modelName} |`);
L.push(`| ระดับความชัดเจนโดยรวม | ${avgConf === null ? 'n/a' : (avgConf * 100).toFixed(1) + '% (ค่าเฉลี่ยความมั่นใจของโมเดล)'} |`);
L.push(`| จำนวนช่วงคำพูด (segments) | ${segs.length} |`);
L.push(`| ช่วงที่ต้องตรวจทานซ้ำ | ${lowSegs.length} ช่วง (ความมั่นใจ < ${LOW_CONF * 100}%) |`);
L.push(`| ผู้พูดที่ตรวจพบ | ผู้พูด 1 (ยังไม่ได้ทำ Speaker Diarization) |`);
L.push(`| คำสำคัญที่ปรากฏในเสียง | ${keywords.length ? keywords.map(([w, c]) => `${w} (${c})`).join(', ') : '-'} |`);
L.push('');
L.push('## 2. Verbatim / Structured Transcript');
L.push('');
for (const p of paras) {
  const flag = p.conf !== null && p.conf < LOW_CONF ? ' `[ตรวจสอบความถูกต้อง]`' : '';
  L.push(`**[${hhmmss(p.start)}] [ผู้พูด 1]**${flag}`);
  L.push('');
  L.push(p.text);
  L.push('');
}
// ---- ข้อเสนอการแก้ไขคำจาก glossary (ไม่แก้ข้อความจริง) ----
let glossaryLines = [];
try {
  const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'glossary.json'), 'utf8').replace(/^\uFEFF/, ''));
  for (const r of g.replacements || []) {
    if (!r.from || r.from === r.to) continue;
    const hits = [];
    for (const s of segs) {
      const idx = (s.text || '').indexOf(r.from);
      if (idx >= 0) hits.push(s.offsets ? s.offsets.from / 1000 : 0);
    }
    if (hits.length) {
      const times = hits.slice(0, 5).map((t) => hhmmss(t)).join(', ') + (hits.length > 5 ? ` และอีก ${hits.length - 5} จุด` : '');
      glossaryLines.push(`- "${r.from}" → **"${r.to}"** พบ ${hits.length} ครั้ง (เวลา ${times})${r.note ? ` — ${r.note}` : ''}`);
    }
  }
} catch (e) {
  glossaryLines = [];
}
if (glossaryLines.length) {
  L.push('## 3. ข้อเสนอการแก้ไขคำ (Glossary Suggestions)');
  L.push('');
  L.push('> ระบบ **ไม่แก้ข้อความอัตโนมัติ** เพื่อรักษาความถูกต้องของคำให้การ — เจ้าหน้าที่ต้องตรวจสอบและแก้ด้วยตนเอง');
  L.push('');
  L.push(...glossaryLines);
  L.push('');
}

L.push('---');
L.push(`*สร้างด้วย whisper.cpp (${modelName}) + postprocess.js — ข้อความต้องผ่านการตรวจทานโดยเจ้าหน้าที่ก่อนใช้ในสำนวน*`);

fs.mkdirSync(outDir, { recursive: true });
const mdPath = path.join(outDir, `${prefix}.transcript.md`);
fs.writeFileSync(mdPath, L.join('\n'), 'utf8');

// ---- เขียน segments.csv ----
const csv = ['index,start,end,start_sec,duration_sec,confidence,text'];
segs.forEach((s, i) => {
  const from = s.offsets ? s.offsets.from / 1000 : 0;
  const to = s.offsets ? s.offsets.to / 1000 : from;
  const p = (s.tokens || []).map((t) => t.p).filter((x) => typeof x === 'number');
  const c = p.length ? (p.reduce((a, b) => a + b, 0) / p.length).toFixed(3) : '';
  const txt = (s.text || '').replace(/\s+/g, ' ').trim().replace(/"/g, '""');
  csv.push(`${i},${srtTime(from, '.')},${srtTime(to, '.')},${from.toFixed(2)},${(to - from).toFixed(2)},${c},"${txt}"`);
});
const csvPath = path.join(outDir, `${prefix}.segments.csv`);
fs.writeFileSync(csvPath, '\uFEFF' + csv.join('\n'), 'utf8');

console.log(`[ok] ${mdPath}`);
console.log(`[ok] ${csvPath}`);
console.log(`[stats] duration=${hhmmss(totalDur)} segments=${segs.length} lowConf=${lowSegs.length} avgConf=${avgConf === null ? 'n/a' : (avgConf * 100).toFixed(1) + '%'}`);
