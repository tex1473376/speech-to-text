'use strict';
/**
 * summary.js — สรุปรายงาน 2 โหมด
 *   1) extractive : สกัดประโยคสำคัญด้วยความถี่วลี (ไม่ใช้ LLM, ไม่ hallucinate)
 *   2) ai         : เรียก Ollama ภายในเครื่อง (abstractive) — ใช้เป็น "ร่าง" ต้องตรวจทาน
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:3b';

const pad = (n) => String(n).padStart(2, '0');
const hhmmss = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};

/** รวม segment เป็นหน่วยประโยค (เว้น < 1.2 วิ = ประโยคเดียวกัน) */
function toUnits(segments) {
  const units = [];
  for (const s of segments) {
    const u = units[units.length - 1];
    if (u && s.start - u.end < 1.2 && u.text.length < 160) {
      u.text += ' ' + s.text;
      u.end = s.end;
    } else {
      units.push({ start: s.start, end: s.end, text: s.text, speaker: s.speaker });
    }
  }
  return units;
}

/** ให้คะแนนด้วยความถี่ bigram ของตัวอักษร (ภาษาไทยไม่มีช่องว่างระหว่างคำ) */
function scoreUnits(units) {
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
  return units;
}

function pick(list, k) {
  return [...list].sort((a, b) => b.score - a.score).slice(0, k).sort((a, b) => a.start - b.start);
}

function extractive(transcript) {
  const segments = transcript.segments || [];
  const units = scoreUnits(toUnits(segments));
  const total = transcript.duration || (units.length ? units[units.length - 1].end : 0);

  const brief = pick(units, Math.max(5, Math.min(8, Math.round(units.length * 0.15))));
  const BLOCKS = 4;
  const size = total / BLOCKS || 1;
  const comprehensive = [];
  for (let b = 0; b < BLOCKS; b++) {
    const from = b * size;
    const to = (b + 1) * size;
    const inBlock = units.filter((u) => u.start >= from && u.start < to);
    if (!inBlock.length) continue;
    comprehensive.push({ from, to, points: pick(inBlock, 2) });
  }
  return {
    units,
    brief,
    comprehensive,
    stats: {
      units: units.length,
      segments: segments.length,
      duration: total,
      avgConfidence: transcript.avgConfidence
    }
  };
}

function buildMarkdown(transcript, ext, mode) {
  const sp = (i) => (transcript.speakers.find((s) => s.id === i) || { name: `ผู้พูด ${i + 1}` }).name;
  const L = [];
  L.push(`# สรุปรายงาน: ${transcript.title}`);
  L.push('');
  L.push('| รายการ | ค่า |');
  L.push('|---|---|');
  L.push(`| ไฟล์ต้นฉบับ | ${transcript.sourceName} |`);
  L.push(`| ความยาวเสียง | ${hhmmss(transcript.duration)} |`);
  L.push(`| จำนวนช่วงคำพูด | ${ext.stats.segments} |`);
  L.push(`| ผู้สนทนา (คาดการณ์) | ${transcript.speakers.map((s) => s.name).join(', ')} |`);
  L.push(`| ความมั่นใจของโมเดล | ${transcript.avgConfidence ? (transcript.avgConfidence * 100).toFixed(1) + '%' : 'n/a'} |`);
  L.push(`| คำสำคัญ | ${(transcript.keywords || []).map(([w, c]) => `${w} (${c})`).join(', ') || '-'} |`);
  L.push(`| วิธีสรุป | ${mode === 'ai' ? 'AI ภายใน (Ollama)' : 'สกัดข้อความ (extractive)'} |`);
  L.push('');
  L.push('## 1. Raw Transcript (ข้อความเต็ม)');
  L.push('');
  for (const s of transcript.segments) L.push(`- **[${hhmmss(s.start)}] [${sp(s.speaker)}]** ${s.text}`);
  L.push('');
  L.push('## 2. Brief Summary (สรุปย่อ)');
  L.push('');
  if (mode === 'ai') {
    L.push('*ดูข้อความสรุปจาก AI ด้านล่าง — ต้องตรวจทานก่อนใช้*');
  } else {
    for (const u of ext.brief) L.push(`- **[${hhmmss(u.start)}] [${sp(u.speaker)}]** ${u.text}`);
  }
  L.push('');
  L.push('## 3. Comprehensive Summary (สรุปเชิงลึก)');
  L.push('');
  for (let i = 0; i < ext.comprehensive.length; i++) {
    const b = ext.comprehensive[i];
    L.push(`### ช่วงที่ ${i + 1}: ${hhmmss(b.from)} – ${hhmmss(b.to)}`);
    L.push('');
    for (const u of b.points) L.push(`- **[${hhmmss(u.start)}] [${sp(u.speaker)}]** ${u.text}`);
    L.push('');
  }
  L.push('---');
  L.push('*สรุปด้วยวิธี extractive (ความถี่วลี) จากข้อความถอดความเท่านั้น — ไม่มีการตีความหรือเพิ่มข้อเท็จจริง*');
  L.push('*ต้องผ่านการตรวจทานของเจ้าหน้าที่ก่อนใช้ในสำนวน*');
  return L.join('\n');
}

function writeMarkdown(id, transcript, ext, mode, aiText) {
  const dir = store.jobDir(id);
  const base = mode === 'ai' ? 'summary-ai.md' : 'summary.md';
  let md = buildMarkdown(transcript, ext, mode);
  if (mode === 'ai' && aiText) {
    md += `\n\n---\n\n## 4. AI Summary (ร่าง)\n\n> สร้างโดย ${OLLAMA_MODEL} จากข้อความถอดความ — **ต้องตรวจทานก่อนใช้ในสำนวน**\n\n${aiText}\n`;
  }
  fs.writeFileSync(path.join(dir, base), md, 'utf8');
  return path.join(dir, base);
}

/* ---------------- Ollama (abstractive) ---------------- */
const SYSTEM_PROMPT = `คุณเป็นเจ้าหน้าที่ธุรการคดีของสำนักงานอัยการสูงสุด หน้าที่คือสรุปบันทึกเสียงเป็นภาษาไทยทางการ
กติกาเด็ดขาด:
1. ใช้ข้อมูลจากข้อความที่ให้เท่านั้น ห้ามเพิ่มข้อเท็จจริง ความเห็น หรือข้อกฎหมายที่ไม่มีในข้อความ
2. คงชื่อบุคคล หน่วยงาน ตัวเลข วันที่ และเวลาตามต้นฉบับ หากได้ยินไม่ชัดให้เขียน [ไม่ชัดเจน]
3. ห้ามวินิจฉัยชี้ขาดหรือสรุปผลทางคดี ให้สรุปเฉพาะสิ่งที่พูด
4. ตอบเป็นหัวข้อย่อย: ประเด็นหลัก, รายละเอียดสำคัญ, ผู้เกี่ยวข้อง, ข้อตกลง/มติ (ถ้ามี), ประเด็นที่ต้องตรวจสอบ
5. ความยาวไม่เกิน 15 บรรทัด กระชับ ตรงประเด็น`;

function buildPrompt(transcript, maxChars = 14000) {
  const sp = (i) => (transcript.speakers.find((s) => s.id === i) || { name: `ผู้พูด ${i + 1}` }).name;
  let body = '';
  for (const s of transcript.segments) {
    const line = `[${hhmmss(s.start)}] [${sp(s.speaker)}] ${s.text}\n`;
    if (body.length + line.length > maxChars) break;
    body += line;
  }
  return `ข้อความถอดความจากไฟล์เสียง (ความยาวรวม ${hhmmss(transcript.duration)}):\n\n${body}\nจงสรุปตามกติกาที่กำหนด`;
}

/**
 * สร้างสรุปด้วย Ollama แบบ streaming
 * @param {object} transcript
 * @param {(chunk:string)=>void} onToken
 * @returns {Promise<string>} ข้อความเต็ม
 */
async function ai(transcript, onToken) {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      stream: true,
      options: { temperature: 0.2, num_predict: 700 },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildPrompt(transcript) }
      ]
    })
  });
  if (!res.ok) throw new Error(`Ollama ตอบกลับ ${res.status}: ${(await res.text()).slice(0, 300)}`);

  let full = '';
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        const piece = (obj.message && obj.message.content) || '';
        if (piece) {
          full += piece;
          if (onToken) onToken(piece);
        }
        if (obj.error) throw new Error(obj.error);
      } catch (e) {
        if (e.message && e.message.startsWith('Ollama')) throw e;
      }
    }
  }
  return full.trim();
}

async function aiStatus() {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { available: false };
    const j = await r.json();
    const models = (j.models || []).map((m) => m.name);
    return { available: true, models, model: OLLAMA_MODEL, hasModel: models.some((m) => m.startsWith(OLLAMA_MODEL.split(':')[0])) };
  } catch {
    return { available: false };
  }
}

module.exports = { extractive, writeMarkdown, ai, aiStatus, hhmmss, OLLAMA_MODEL };
