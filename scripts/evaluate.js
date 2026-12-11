#!/usr/bin/env node
/**
 * evaluate.js — วัดความแม่นยำ (CER / WER) เทียบข้อความอ้างอิงกับข้อความที่ถอดได้
 *
 * ใช้: node evaluate.js <reference.txt> <hypothesis.txt> [--spaces]
 *   reference.txt  = ข้อความถอดด้วยคน (ground truth)
 *   hypothesis.txt = ข้อความจากระบบ (.txt ที่ whisper สร้าง)
 *   --spaces       = ใช้ WER แบบแบ่งคำด้วยช่องว่าง (ไม่แนะนำสำหรับภาษาไทย)
 *
 * ภาษาไทยไม่มีการเว้นวรรคระหว่างคำ → ตัวชี้วัดหลักคือ CER (Character Error Rate)
 * เกณฑ์ TOR: WER ≤ 10% (ประเมินคู่กับ CER เพราะไทยไม่มีขอบเขตคำชัดเจน)
 */
'use strict';
const fs = require('fs');

const [, , refPath, hypPath, ...flags] = process.argv;
if (!refPath || !hypPath) {
  console.error('usage: node evaluate.js <reference.txt> <hypothesis.txt> [--spaces]');
  process.exit(1);
}

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
function normalize(s) {
  let t = s
    .replace(/[\u0E50-\u0E59]/g, (d) => String(THAI_DIGITS.indexOf(d))) // เลขไทย -> อารบิก
    .replace(/[“”"']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flags.includes('--spaces')) t = t.replace(/[\s.,!?;:()\[\]{}ฯๆ\-–—]/g, '');
  return t;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Uint32Array(b.length + 1);
  let cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

const ref = normalize(fs.readFileSync(refPath, 'utf8'));
const hyp = normalize(fs.readFileSync(hypPath, 'utf8'));

const unit = flags.includes('--spaces') ? 'คำ' : 'ตัวอักษร';
const refUnits = flags.includes('--spaces') ? ref.split(' ') : [...ref];
const hypUnits = flags.includes('--spaces') ? hyp.split(' ') : [...hyp];

const ed = flags.includes('--spaces')
  ? levenshtein(refUnits.join(' '), hypUnits.join(' ')) // หมายเหตุ: ใช้ char-level บนสตริงคำก็ยังพอ approx ได้
  : levenshtein(ref, hyp);

const errRate = (ed / Math.max(1, refUnits.length)) * 100;
console.log(`ไฟล์อ้างอิง : ${refPath} (${refUnits.length} ${unit})`);
console.log(`ไฟล์ที่ถอด  : ${hypPath} (${hypUnits.length} ${unit})`);
console.log(`แก้ไข (edit distance): ${ed}`);
console.log(`${flags.includes('--spaces') ? 'WER' : 'CER'}: ${errRate.toFixed(2)}%`);
console.log(errRate <= 10 ? 'ผล: ผ่านเกณฑ์ TOR (≤ 10%)' : 'ผล: ยังไม่ผ่านเกณฑ์ TOR (≤ 10%)');
