'use strict';
/**
 * export.js — แปลงผลลัพธ์เป็นไฟล์ดาวน์โหลดรูปแบบต่าง ๆ
 */
const path = require('path');

const pad = (n, w = 2) => String(n).padStart(w, '0');
const hhmmss = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};
function stamp(sec, sep) {
  const ms = Math.round(sec * 1000);
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor((ms % 3600000) / 60000))}:${pad(Math.floor((ms % 60000) / 1000))}${sep}${pad(ms % 1000, 3)}`;
}

function speakerName(t, id) {
  const s = (t.speakers || []).find((x) => x.id === id);
  return s ? s.name : `ผู้พูด ${id + 1}`;
}

function toTxt(t) {
  return t.segments.map((s) => `[${hhmmss(s.start)}] [${speakerName(t, s.speaker)}] ${s.text}`).join('\n') + '\n';
}

function toSrt(t) {
  return t.segments
    .map((s, i) => `${i + 1}\n${stamp(s.start, ',')} --> ${stamp(s.end, ',')}\n[${speakerName(t, s.speaker)}] ${s.text}\n`)
    .join('\n');
}

function toVtt(t) {
  return `WEBVTT\n\n${t.segments
    .map((s) => `${stamp(s.start, '.')} --> ${stamp(s.end, '.')}\n<v ${speakerName(t, s.speaker)}>${s.text}\n`)
    .join('\n')}`;
}

function toMarkdown(t) {
  const L = [];
  L.push(`# บันทึกการถอดความ: ${t.title}`);
  L.push('');
  L.push('## Metadata & Indexing Block');
  L.push('');
  L.push('| รายการ | ค่า |');
  L.push('|---|---|');
  L.push(`| ไฟล์ต้นฉบับ | ${t.sourceName} |`);
  L.push(`| ความยาวไฟล์ | ${hhmmss(t.duration)} |`);
  L.push(`| ภาษา | ${t.language} |`);
  L.push(`| โมเดล | ${t.model} |`);
  L.push(`| ความมั่นใจเฉลี่ย | ${t.avgConfidence ? (t.avgConfidence * 100).toFixed(1) + '%' : 'n/a'} |`);
  L.push(`| ผู้สนทนา (คาดการณ์) | ${(t.speakers || []).map((s) => s.name).join(', ')} |`);
  L.push(`| คุณภาพการแยกผู้พูด | ${((t.diarization && t.diarization.quality) || 0) * 100}% |`);
  L.push(`| คำสำคัญ | ${(t.keywords || []).map(([w, c]) => `${w} (${c})`).join(', ') || '-'} |`);
  if ((t.corrections || []).length) {
    L.push(`| คำที่แก้ไขโดยผู้ใช้ | ${t.corrections.map((c) => `${c.from}→${c.to} ×${c.occurrences}`).join(', ')} |`);
  }
  L.push('');
  L.push('## Verbatim / Structured Transcript');
  L.push('');
  for (const s of t.segments) {
    const flag = s.flag ? ' `[ตรวจสอบความถูกต้อง]`' : '';
    L.push(`**[${hhmmss(s.start)}] [${speakerName(t, s.speaker)}]**${flag}`);
    L.push('');
    L.push(s.text);
    L.push('');
  }
  L.push('---');
  L.push('*สร้างด้วยระบบถอดเสียงอัตโนมัติ — ต้องผ่านการตรวจทานโดยเจ้าหน้าที่ก่อนใช้ในสำนวน*');
  return L.join('\n');
}

function build(t, fmt) {
  switch (fmt) {
    case 'txt': return { body: toTxt(t), type: 'text/plain; charset=utf-8', ext: 'txt' };
    case 'srt': return { body: toSrt(t), type: 'application/x-subrip; charset=utf-8', ext: 'srt' };
    case 'vtt': return { body: toVtt(t), type: 'text/vtt; charset=utf-8', ext: 'vtt' };
    case 'md': return { body: toMarkdown(t), type: 'text/markdown; charset=utf-8', ext: 'md' };
    case 'json': return { body: JSON.stringify(t, null, 2), type: 'application/json; charset=utf-8', ext: 'json' };
    default: throw new Error('ไม่รองรับรูปแบบ ' + fmt);
  }
}

function filename(t, ext) {
  const safe = String(t.title || 'transcript').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  return `${safe}.${ext}`;
}

module.exports = { build, filename, hhmmss, toMarkdown };
