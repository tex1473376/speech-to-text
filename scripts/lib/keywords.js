'use strict';
/**
 * keywords.js — สกัดคำสำคัญภาษาไทยโดยไม่ต้องมีพจนานุกรมตัดคำ
 * วิธี: หา "วลีซ้ำที่ยาวที่สุด" (maximal repeated substring) จากคลังข้อความ
 * เหมาะกับภาษาไทยซึ่งไม่มีการเว้นวรรคระหว่างคำ
 */

function countOf(corpus, s) {
  if (!s) return 0;
  let c = 0;
  let i = corpus.indexOf(s);
  while (i >= 0) {
    c++;
    i = corpus.indexOf(s, i + s.length);
  }
  return c;
}

/** ขยายวลีไปทางซ้าย/ขวา ตราบใดที่จำนวนครั้งที่พบยังเท่าเดิม = ได้วลีที่ยาวที่สุด */
function extend(corpus, seed, count) {
  let s = seed;
  for (let guard = 0; guard < 40; guard++) {
    const at = corpus.indexOf(s);
    if (at < 0) break;
    const next = at + s.length < corpus.length ? corpus[at + s.length] : '';
    if (next && countOf(corpus, s + next) === count) { s += next; continue; }
    const prev = at > 0 ? corpus[at - 1] : '';
    if (prev && countOf(corpus, prev + s) === count) { s = prev + s; continue; }
    break;
  }
  return s;
}

/**
 * @param {string} text ข้อความรวม
 * @param {{minCount?:number, limit?:number, minLen?:number}} opt
 * @returns {Array<[string, number]>} [[คำ/วลี, จำนวนครั้ง], ...] เรียงจากสำคัญมากไปน้อย
 */
function extractKeywords(text, opt = {}) {
  const { minCount = 3, limit = 12, minLen = 5 } = opt;
  const corpus = String(text).replace(/[\s.,!?;:()\[\]{}"“”'’\-–—๐-๙0-9]/g, '');
  if (corpus.length < minLen * 2) return [];

  const seeds = new Set();
  for (let n = minLen; n <= Math.min(6, corpus.length); n++) {
    for (let i = 0; i + n <= corpus.length; i++) {
      const g = corpus.substr(i, n);
      if (countOf(corpus, g) >= minCount) seeds.add(g);
    }
  }

  const found = new Map(); // phrase -> count
  for (const seed of seeds) {
    const c = countOf(corpus, seed);
    const p = extend(corpus, seed, c);
    if (p.length >= minLen) found.set(p, Math.max(found.get(p) || 0, c));
  }

  const ranked = [...found.entries()]
    .map(([g, c]) => ({ g, c, score: c * g.length * g.length }))
    .sort((a, b) => b.score - a.score);

  const out = [];
  for (const k of ranked) {
    if (out.some((o) => o.g.includes(k.g) || k.g.includes(o.g))) continue;
    // ตัดวลีที่ทับซ้อนกันสูง (เช่น "นประกันส" กับ "ประกันสังคม") ออก
    const windows = (s) => new Set([...Array(Math.max(0, s.length - 3)).keys()].map((i) => s.substr(i, 4)));
    const kw = windows(k.g);
    const overlap = out.some((o) => {
      const ow = windows(o.g);
      let hit = 0;
      for (const w of kw) if (ow.has(w)) hit++;
      return hit >= Math.min(3, kw.size);
    });
    if (overlap) continue;
    out.push(k);
    if (out.length >= limit) break;
  }
  return out.map((k) => [k.g, k.c]);
}

module.exports = { extractKeywords };
