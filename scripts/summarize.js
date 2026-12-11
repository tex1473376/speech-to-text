#!/usr/bin/env node
/**
 * summarize.js — สรุปรายงาน 3 รูปแบบจากผลลัพธ์ whisper.cpp (ทำงานแบบ offline, ไม่เรียก LLM)
 *
 * ใช้: node summarize.js <whisper.json> <outDir> <prefix> [title]
 * สร้าง: <prefix>.summary.md  ประกอบด้วย Raw Transcript / Brief Summary / Comprehensive Summary
 *
 * หมายเหตุ: เป็นการสรุปแบบ "สกัดข้อความ" (extractive) ด้วยการจัดอันดับความถี่คำ
 * ยังไม่ใช่การสรุปเชิงสร้างสรรค์ (abstractive) ซึ่งต้องใช้ LLM ภายใน (Ollama/Thai LLM) ในเฟสถัดไป
 */
'use strict';
const { extractKeywords } = require('./lib/keywords');
const fs = require('fs');
const path = require('path');

const [, , jsonPath, outDir, prefix, titleArg] = process.argv;
if (!jsonPath || !outDir || !prefix) {
  console.error('usage: node summarize.js <whisper.json> <outDir> <prefix> [title]');
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/, ''));
const segs = (raw.transcription || raw.segments || []).filter((s) => (s.text || '').trim());
if (!segs.length) { console.error('ไม่พบข้อความ'); process.exit(2); }

const pad = (n) => String(n).padStart(2, '0');
const hhmmss = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};
const off = (s) => (s.offsets ? s.offsets.from / 1000 : 0);
const endOff = (s) => (s.offsets ? s.offsets.to / 1000 : off(s));
const totalDur = Math.max(...segs.map(endOff));

// ---- รวม segment เป็นหน่วยประโยค (เว้นช่วง < 1.2 วินาที = ประโยคเดียวกัน) ----
const units = [];
for (const s of segs) {
  const t = (s.text || '').replace(/\s+/g, ' ').trim();
  if (!t) continue;
  const u = units[units.length - 1];
  if (u && off(s) - u.end < 1.2 && u.text.length < 160) {
    u.text += ' ' + t;
    u.end = endOff(s);
  } else {
    units.push({ start: off(s), end: endOff(s), text: t });
  }
}

// ---- ให้คะแนนด้วยความถี่ bigram ของตัวอักษร (เหมาะกับภาษาไทยที่ไม่มีช่องว่างระหว่างคำ) ----
const STOP = /^(ที่|และ|ของ|ใน|การ|ความ|ให้|ได้|จะ|ก็|ไม่|เป็น|มี|ว่า|กับ|จาก|โดย|ต้อง|นี้|นั้น|ครับ|ค่ะ|นะ|เลย|คือ|แต่|หรือ|แล้ว|อยู่|ไป|มา|กัน|เรา|เขา|มัน|มาก|น้อย|หนึ่ง|สอง)$/;
const freq = new Map();
for (const u of units) {
  const chars = [...u.text.replace(/[\s.,!?;:()\[\]{}"“”'’\-–—]/g, '')];
  for (let i = 0; i < chars.length - 1; i++) {
    const bg = chars[i] + chars[i + 1];
    freq.set(bg, (freq.get(bg) || 0) + 1);
  }
}
for (const u of units) {
  const chars = [...u.text.replace(/[\s.,!?;:()\[\]{}"“”'’\-–—]/g, '')];
  let sc = 0;
  for (let i = 0; i < chars.length - 1; i++) sc += Math.log(1 + (freq.get(chars[i] + chars[i + 1]) || 0));
  u.score = sc / Math.sqrt(Math.max(8, chars.length));
}

const pick = (list, k) => [...list].sort((a, b) => b.score - a.score).slice(0, k).sort((a, b) => a.start - b.start);

// ---- คำสำคัญ (วลีซ้ำที่ยาวที่สุด จาก lib/keywords.js) ----
const keywords = extractKeywords(units.map((u) => u.text).join(' '));

// ---- เขียนรายงาน ----
const allProbs = segs.flatMap((s) => (s.tokens || []).map((t) => t.p)).filter((p) => typeof p === 'number');
const avgConf = allProbs.length ? (allProbs.reduce((a, b) => a + b, 0) / allProbs.length) * 100 : null;
const title = titleArg || prefix;
const L = [];

L.push(`# สรุปรายงาน: ${title}`);
L.push('');
L.push(`| รายการ | ค่า |`);
L.push(`|---|---|`);
L.push(`| ความยาวเสียง | ${hhmmss(totalDur)} |`);
L.push(`| จำนวนช่วงคำพูด | ${segs.length} |`);
L.push(`| จำนวนหน่วยประโยค | ${units.length} |`);
L.push(`| ความมั่นใจเฉลี่ยของโมเดล | ${avgConf === null ? 'n/a' : avgConf.toFixed(1) + '%'} |`);
L.push(`| คำสำคัญ | ${keywords.length ? keywords.map(([w, c]) => `${w} (${c})`).join(', ') : '-'} |`);
L.push('');

L.push('## 1. Raw Transcript (ข้อความเต็ม)');
L.push('');
for (const u of units) L.push(`- **[${hhmmss(u.start)}]** ${u.text}`);
L.push('');

L.push('## 2. Brief Summary (สรุปย่อ)');
L.push('');
L.push('> สรุปแบบสกัดข้อความจากหน่วยประโยคที่มีความหนาแน่นของคำสำคัญสูงสุด 5 อันดับ (เรียงตามลำดับเวลา)');
L.push('');
for (const u of pick(units, 5)) L.push(`- **[${hhmmss(u.start)}]** ${u.text}`);
L.push('');

L.push('## 3. Comprehensive Summary (สรุปเชิงลึก แบ่งตามช่วงเวลา)');
L.push('');
const BLOCKS = 4;
const blockSize = totalDur / BLOCKS;
for (let b = 0; b < BLOCKS; b++) {
  const from = b * blockSize;
  const to = (b + 1) * blockSize;
  const inBlock = units.filter((u) => u.start >= from && u.start < to);
  if (!inBlock.length) continue;
  L.push(`### ช่วงที่ ${b + 1}: ${hhmmss(from)} – ${hhmmss(to)}`);
  L.push('');
  L.push(...pick(inBlock, 2).map((u) => `- **[${hhmmss(u.start)}]** ${u.text}`));
  L.push('');
}

L.push('---');
L.push('*สรุปด้วยวิธี extractive (ความถี่คำ) จากข้อความถอดความเท่านั้น — ไม่มีการตีความหรือเพิ่มข้อเท็จจริง*');
L.push('*ต้องผ่านการตรวจทานของเจ้าหน้าที่ก่อนใช้ในสำนวน การสรุปเชิงสร้างสรรค์ต้องใช้ LLM ภายในองค์กร*');

fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `${prefix}.summary.md`);
fs.writeFileSync(out, L.join('\n'), 'utf8');
console.log(`[ok] ${out}`);
console.log(`[stats] units=${units.length} keywords=${keywords.length} duration=${hhmmss(totalDur)}`);
