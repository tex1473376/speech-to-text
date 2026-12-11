'use strict';
/**
 * server.js — เว็บเซิร์ฟเวอร์สำหรับระบบถอดเสียงอัตโนมัติ (zero dependency)
 * รัน:  node server.js   →  http://127.0.0.1:5173
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const store = require('./lib/store');
const { JobQueue } = require('./lib/queue');
const { processJob } = require('./lib/pipeline');
const summary = require('./lib/summary');
const exporter = require('./lib/export');
const { extractKeywords } = require('./scripts/lib/keywords');
const { diarize } = require('./lib/diarize');

const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = store.ROOT;
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_UPLOAD = 800 * 1024 * 1024;

const ALLOWED_EXT = new Set(['.mp3', '.wav', '.m4a', '.mp4', '.flac', '.ogg', '.opus', '.aac', '.wma', '.mov', '.mkv', '.webm', '.amr']);

const queue = new JobQueue(processJob);
const sseClients = new Map(); // jobId -> Set<res>
/** งานที่ถูกลบระหว่างประมวลผล — pipeline อาจเขียน meta กลับมา จึงต้องลบซ้ำและซ่อนจากรายการ */
const deletedIds = new Set();

/* ---------------- helpers ---------------- */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('ข้อมูลใหญ่เกินกำหนด'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('JSON ไม่ถูกต้อง')); }
    });
    req.on('error', reject);
  });
}

function broadcast(id, payload) {
  const set = sseClients.get(id);
  if (!set) return;
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try { res.write(data); } catch { /* ignore */ }
  }
}

queue.on('progress', (p) => {
  const { id, ...rest } = p;
  if (p.status === 'done' && p.elapsedSec) {
    const m = store.getMeta(id);
    if (m && m.duration) queue.recordSpeed(m.duration, p.elapsedSec);
  }
  // งานที่ถูกลบระหว่างประมวลผล: ลบไฟล์ที่ pipeline เพิ่งเขียนซ้ำ แล้วเลิกติดตาม
  if (deletedIds.has(id) && ['done', 'error', 'canceled'].includes(p.status)) {
    try { store.deleteJob(id); } catch { /* ignore */ }
    deletedIds.delete(id);
  }
  broadcast(id, { type: 'progress', id, ...rest });
});
queue.on('state', (s) => {
  for (const [id] of sseClients) broadcast(id, { type: 'queue', ...s });
});

/* --------------- งาน --------------- */
function jobPayload(id) {
  if (deletedIds.has(id)) return null;
  const meta = store.getMeta(id);
  if (!meta) return null;
  const transcript = store.getTranscript(id);
  const pos = queue.position(id);
  const eta = meta.status === 'queued' ? queue.etaFor(id, meta.duration || 600) : meta.etaSec;
  return { meta: { ...meta, queuePosition: pos, etaSec: eta }, transcript: transcript || null };
}

/* ---------------- การแก้คำผิด (corrections) ----------------
 * ต้นฉบับ (originalText) ไม่อันตรธาน: เก็บข้อความเดิมของแต่ละช่วงไว้ก่อนแก้แรกสุด
 * correction เก็บ snapshot ของช่วงที่กระทบ เพื่อ revert ได้แม่นตรง
 */
function countOccurrences(text, sub) {
  if (!sub) return 0;
  let n = 0;
  let idx = 0;
  while ((idx = text.indexOf(sub, idx)) >= 0) { n++; idx += sub.length; }
  return n;
}

function replaceOccurrences(text, from, to) {
  if (!from) return { text, count: 0 };
  let out = '';
  let idx = 0;
  let count = 0;
  let at;
  while ((at = text.indexOf(from, idx)) >= 0) {
    out += text.slice(idx, at) + to;
    idx = at + from.length;
    count++;
  }
  return { text: out + text.slice(idx), count };
}

/** ตรวจคู่คำที่ขอแก้: คืน {from,to} หรือ {error} */
function cleanPair(body) {
  const from = String((body && body.from) ?? '').trim();
  const to = String((body && body.to) ?? '').trim();
  if (!from) return { error: 'กรุณาระบุคำเดิมที่ต้องการแก้' };
  if (from === to) return { error: 'คำเดิมและคำใหม่เหมือนกัน ไม่มีอะไรให้แก้' };
  if (from.length > 200 || to.length > 200) return { error: 'คำยาวเกินไป (สูงสุด 200 ตัวอักษร)' };
  return { from, to };
}

function recomputeKeywords(t) {
  try {
    t.keywords = extractKeywords(t.segments.map((s) => s.text).join(' '), { limit: 14 });
  } catch { /* คงคำสำคัญเดิมไว้ถ้าคำนวณพลาด */ }
}

/** แทนที่ from→to ในช่วงที่ระบุ (positions = index ในอาเรย์) หรือทุกช่วงถ้าไม่ระบุ */
function applyCorrection(t, from, to, positions, source) {
  const targets = positions && positions.length
    ? positions.filter((p) => Number.isInteger(p) && t.segments[p])
    : t.segments.map((_, p) => p);
  const snapshot = {};
  const affected = [];
  let occurrences = 0;
  for (const p of targets) {
    const seg = t.segments[p];
    if (!seg.text.includes(from)) continue;
    if (!seg.originalText) seg.originalText = seg.text;
    snapshot[p] = seg.text;
    const r = replaceOccurrences(seg.text, from, to);
    seg.text = r.text;
    occurrences += r.count;
    affected.push(p);
  }
  if (!occurrences) return null;
  const record = {
    id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    from,
    to,
    occurrences,
    segments: affected,
    snapshot,
    source: source === 'glossary' ? 'glossary' : 'manual',
    at: new Date().toISOString()
  };
  t.corrections = [...(t.corrections || []), record];
  recomputeKeywords(t);
  return record;
}

function publicRecord(r) {
  const { snapshot, ...rest } = r;
  return rest;
}

async function handleUpload(req, res) {
  const fileName = decodeURIComponent(req.headers['x-filename'] || 'audio');
  const title = decodeURIComponent(req.headers['x-title'] || '') || path.basename(fileName, path.extname(fileName));
  const language = (req.headers['x-language'] || 'th').toString();
  const ext = path.extname(fileName).toLowerCase();

  if (!ALLOWED_EXT.has(ext)) return json(res, 400, { error: `ไม่รองรับไฟล์ชนิด ${ext || '(ไม่ทราบ)'}` });
  const len = Number(req.headers['content-length'] || 0);
  if (len > MAX_UPLOAD) return json(res, 413, { error: 'ไฟล์ใหญ่เกิน 800 MB' });

  const meta = store.createJob({ title, sourceName: fileName, ext });
  meta.language = ['th', 'en', 'auto'].includes(language) ? language : 'th';
  store.saveMeta(meta);

  const dest = store.jobPath(meta.id, `upload${ext}`);
  const ws = fs.createWriteStream(dest);
  let received = 0;
  let aborted = false;

  req.on('data', (c) => { received += c.length; });
  req.on('aborted', () => { aborted = true; ws.destroy(); });

  ws.on('error', (e) => {
    meta.status = 'error';
    meta.error = 'เขียนไฟล์ไม่สำเร็จ: ' + e.message;
    store.saveMeta(meta);
    json(res, 500, { error: meta.error });
  });

  req.pipe(ws);
  ws.on('finish', () => {
    if (aborted) return;
    meta.duration = 0;
    meta.sizeBytes = received;
    store.saveMeta(meta);
    queue.add(meta.id);
    broadcast(meta.id, { type: 'progress', id: meta.id, status: 'queued', stage: 'รอคิว', percent: 0 });
    json(res, 201, { id: meta.id, meta });
  });
}

/* --------------- เสียง (รองรับ Range) --------------- */
function serveAudio(req, res, id) {
  const dir = store.jobDir(id);
  let file = null;
  try {
    const f = fs.readdirSync(dir).find((x) => x.startsWith('upload.'));
    if (f) file = path.join(dir, f);
  } catch { /* ignore */ }
  if (!file || !fs.existsSync(file)) return json(res, 404, { error: 'ไม่พบไฟล์เสียง' });

  const stat = fs.statSync(file);
  const range = req.headers.range;
  const type = file.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg';
  if (!range) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
    return fs.createReadStream(file).pipe(res);
  }
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m && m[1] ? parseInt(m[1], 10) : 0;
  let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
    return res.end();
  }
  end = Math.min(end, stat.size - 1);
  res.writeHead(206, {
    'Content-Type': type,
    'Content-Range': `bytes ${start}-${end}/${stat.size}`,
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1
  });
  fs.createReadStream(file, { start, end }).pipe(res);
}

/* --------------- static --------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: 'forbidden' });
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    if (!path.extname(file)) return serveStatic(req, res, '/index.html');
    return json(res, 404, { error: 'not found' });
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

/* --------------- router --------------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  try {
    // ---- upload ----
    if (p === '/api/jobs' && req.method === 'POST') return await handleUpload(req, res);

    // ---- list ----
    if (p === '/api/jobs' && req.method === 'GET') {
      const jobs = store.listJobs().filter((j) => !deletedIds.has(j.id));
      return json(res, 200, { jobs, queue: queue.state });
    }

    // ---- status ----
    if (p === '/api/status') {
      const ai = await summary.aiStatus();
      const models = fs.existsSync(path.join(ROOT, 'models'))
        ? fs.readdirSync(path.join(ROOT, 'models')).filter((f) => f.endsWith('.bin'))
        : [];
      return json(res, 200, { ollama: ai, models, queue: queue.state, model: summary.OLLAMA_MODEL });
    }

    // ---- job scoped ----
    const m = /^\/api\/jobs\/([\w-]+)(\/.*)?$/.exec(p);
    if (m) {
      const id = m[1];
      const sub = m[2] || '';
      const meta = store.getMeta(id);
      if (!meta) return json(res, 404, { error: 'ไม่พบงาน' });

      if (sub === '' && req.method === 'GET') {
        const payload = jobPayload(id);
        if (!payload) return json(res, 404, { error: 'ไม่พบงาน' });
        if (payload.transcript && !payload.summary) {
          payload.summary = summary.extractive(payload.transcript);
        }
        return json(res, 200, payload);
      }

      if (sub === '/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.write(`data: ${JSON.stringify({ type: 'hello', id, meta })}\n\n`);
        if (!sseClients.has(id)) sseClients.set(id, new Set());
        sseClients.get(id).add(res);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
        req.on('close', () => {
          clearInterval(ping);
          const set = sseClients.get(id);
          if (set) set.delete(res);
        });
        return;
      }

      if (sub === '/audio' && req.method === 'GET') return serveAudio(req, res, id);

      if (sub === '/cancel' && req.method === 'POST') {
        queue.cancel(id);
        if (!queue.state.running || queue.state.running !== id) {
          meta.status = 'canceled';
          meta.stage = 'ยกเลิกแล้ว';
          store.saveMeta(meta);
        }
        return json(res, 200, { ok: true });
      }

      if (sub === '' && req.method === 'DELETE') {
        // ถ้างานกำลังทำอยู่ ต้องสั่งยกเลิกก่อน ไม่งั้น pipeline จะเขียนไฟล์กลับมาใหม่
        queue.cancel(id);
        deletedIds.add(id);
        store.deleteJob(id);
        broadcast(id, { type: 'deleted', id });
        const set = sseClients.get(id);
        if (set) {
          for (const r of set) { try { r.end(); } catch { /* ignore */ } }
          sseClients.delete(id);
        }
        return json(res, 200, { ok: true });
      }

      if (sub === '/speakers' && req.method === 'POST') {
        const body = await readBody(req);
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        if (Array.isArray(body.speakers)) {
          for (const s of body.speakers) {
            const cur = t.speakers.find((x) => x.id === s.id);
            if (cur) {
              if (typeof s.name === 'string' && s.name.trim()) cur.name = s.name.trim().slice(0, 60);
              if (typeof s.role === 'string') cur.role = s.role.slice(0, 60);
              if (typeof s.color === 'string' && /^#[0-9a-f]{6}$/i.test(s.color)) cur.color = s.color;
            }
          }
        }
        if (Array.isArray(body.segments)) {
          for (const s of body.segments) {
            const seg = t.segments.find((x) => x.i === s.i || x.i === s.index);
            if (seg && Number.isInteger(s.speaker)) seg.speaker = s.speaker;
          }
        }
        store.saveTranscript(id, t);
        meta.speakerCount = t.speakers.length;
        store.saveMeta(meta);
        return json(res, 200, { ok: true, speakers: t.speakers });
      }

      if (sub === '/corrections/preview' && req.method === 'POST') {
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        const body = await readBody(req);
        const pair = cleanPair(body);
        if (pair.error) return json(res, 400, { error: pair.error });
        const exclude = Number.isInteger(body.exclude) ? body.exclude : -1;
        let count = 0;
        const segs = [];
        t.segments.forEach((s, p) => {
          if (s.i === exclude) return;
          const c = countOccurrences(s.text, pair.from);
          if (c > 0) { count += c; segs.push({ i: s.i, start: s.start, count: c }); }
        });
        return json(res, 200, { from: pair.from, to: pair.to, count, segments: segs });
      }

      if (sub === '/corrections' && req.method === 'POST') {
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        const body = await readBody(req);
        const pair = cleanPair(body);
        if (pair.error) return json(res, 400, { error: pair.error });
        let positions = null;
        if (Array.isArray(body.segments) && body.segments.length) {
          positions = [];
          for (const si of body.segments) {
            const p = t.segments.findIndex((s) => s.i === si);
            if (p >= 0) positions.push(p);
          }
          if (!positions.length) return json(res, 400, { error: 'ไม่พบช่วงข้อความที่ระบุ' });
        }
        const record = applyCorrection(t, pair.from, pair.to, positions, body.source);
        if (!record) return json(res, 400, { error: `ไม่พบคำ "${pair.from}" ในข้อความ` });
        store.saveTranscript(id, t);
        return json(res, 200, {
          ok: true,
          correction: publicRecord(record),
          corrections: (t.corrections || []).map(publicRecord),
          segments: t.segments,
          keywords: t.keywords
        });
      }

      if (sub.startsWith('/corrections/') && sub.endsWith('/revert') && req.method === 'POST') {
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        const cid = sub.slice('/corrections/'.length, -'/revert'.length);
        const list = t.corrections || [];
        const idx = list.findIndex((c) => c.id === cid);
        if (idx < 0) return json(res, 404, { error: 'ไม่พบรายการคำที่แก้' });
        const [record] = list.splice(idx, 1);
        for (const [p, text] of Object.entries(record.snapshot || {})) {
          const seg = t.segments[Number(p)];
          if (seg) seg.text = text;
        }
        t.corrections = list;
        recomputeKeywords(t);
        store.saveTranscript(id, t);
        return json(res, 200, {
          ok: true,
          reverted: publicRecord(record),
          corrections: list.map(publicRecord),
          segments: t.segments,
          keywords: t.keywords
        });
      }

      if (sub === '/segments/text' && req.method === 'POST') {
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        const body = await readBody(req);
        const text = String(body.text ?? '').trim();
        if (!text) return json(res, 400, { error: 'ข้อความว่างเปล่า บันทึกไม่ได้' });
        if (text.length > 5000) return json(res, 400, { error: 'ข้อความยาวเกินไป' });
        let seg = t.segments.find((s) => s.i === body.i);
        if (!seg && Number.isInteger(body.i)) seg = t.segments[body.i];
        if (!seg) return json(res, 404, { error: 'ไม่พบช่วงข้อความ' });
        if (seg.text !== text) {
          if (!seg.originalText) seg.originalText = seg.text;
          seg.text = text;
          recomputeKeywords(t);
          store.saveTranscript(id, t);
        }
        return json(res, 200, { ok: true, segments: t.segments, keywords: t.keywords, corrections: (t.corrections || []).map(publicRecord) });
      }

      if (sub === '/diarize' && req.method === 'POST') {
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        const wav = store.jobPath(id, 'audio.wav');
        if (!fs.existsSync(wav)) return json(res, 400, { error: 'ไม่พบไฟล์ WAV สำหรับวิเคราะห์' });
        const body = await readBody(req);
        const forceK = Math.max(0, Math.min(4, Number(body.k) || 0));
        const r = diarize(wav, t.segments.map((s) => ({ start: s.start, end: s.end })), { forceK });
        const k = Math.max(1, r.k);
        t.segments.forEach((s, i) => { s.speaker = Math.min(k - 1, r.labels[i] || 0); });
        const colors = ['#1f4e79', '#8a6d1f', '#2e6b4f', '#7a3b52'];
        const old = t.speakers || [];
        t.speakers = Array.from({ length: k }, (_, i) => ({
          id: i,
          name: (old[i] && old[i].name) || `ผู้พูด ${i + 1}`,
          role: (old[i] && old[i].role) || '',
          color: (old[i] && old[i].color) || colors[i % colors.length]
        }));
        t.diarization = { k, quality: r.quality, ...r.meta };
        store.saveTranscript(id, t);
        return json(res, 200, { ok: true, k, quality: r.quality, meta: r.meta, speakers: t.speakers, segments: t.segments });
      }

      if (sub === '/summary' && req.method === 'POST') {
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        const body = await readBody(req);
        const mode = body.mode === 'ai' ? 'ai' : 'extractive';
        const ext = summary.extractive(t);

        if (mode === 'extractive') {
          summary.writeMarkdown(id, t, ext, 'extractive');
          if (!meta.summaryModes.includes('extractive')) meta.summaryModes.push('extractive');
          store.saveMeta(meta);
          return json(res, 200, { mode, summary: ext });
        }

        // ---- AI: stream ผ่าน text/event-stream ----
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* ignore */ } };
        send({ type: 'start', model: summary.OLLAMA_MODEL });
        try {
          let full = '';
          const text = await summary.ai(t, (chunk) => {
            full += chunk;
            send({ type: 'token', text: chunk });
          });
          summary.writeMarkdown(id, t, ext, 'ai', text);
          if (!meta.summaryModes.includes('ai')) meta.summaryModes.push('ai');
          store.saveMeta(meta);
          send({ type: 'done', text });
        } catch (e) {
          send({ type: 'error', error: String(e.message || e) });
        }
        res.end();
        return;
      }

      if (sub.startsWith('/export/') && req.method === 'GET') {
        const fmt = sub.replace('/export/', '').replace(/[^a-z]/g, '');
        const t = store.getTranscript(id);
        if (!t) return json(res, 404, { error: 'ยังไม่มีผลลัพธ์' });
        let out;
        try { out = exporter.build(t, fmt); } catch (e) { return json(res, 400, { error: e.message }); }
        const name = exporter.filename(t, out.ext);
        res.writeHead(200, {
          'Content-Type': out.type,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
        });
        return res.end(out.body);
      }

      return json(res, 404, { error: 'ไม่พบเส้นทาง' });
    }

    if (req.method === 'GET') return serveStatic(req, res, p);
    return json(res, 405, { error: 'method not allowed' });
  } catch (err) {
    console.error('[error]', err);
    if (!res.headersSent) json(res, 500, { error: String(err.message || err) });
    else try { res.end(); } catch { /* ignore */ }
  }
});

/* ---------------- start ---------------- */
if (ROOT.match(/[^\x00-\x7F]/)) {
  console.warn('\n[คำเตือน] พาธโปรเจกต์มีอักษรไทย — whisper-cli จะอ่านไฟล์ไม่พบ');
  console.warn('          กรุณารันผ่าน junction:  cmd /c mklink /J C:\\oag_exp "' + ROOT + '"');
  console.warn('          แล้วรัน:  cd C:\\oag_exp && node server.js\n');
}

/* ---------------- กู้คืนงานที่ค้างจากการรีสตาร์ท ---------------- */
function recoverOrphans() {
  const orphans = store.listJobs().filter((j) => j.status === 'processing' || j.status === 'queued');
  for (const j of orphans) {
    const dir = store.jobDir(j.id);
    let hasUpload = false;
    try {
      hasUpload = fs.readdirSync(dir).some((f) => f.startsWith('upload.'));
    } catch { hasUpload = false; }

    if (!hasUpload) {
      Object.assign(j, { status: 'error', stage: 'เกิดข้อผิดพลาด', error: 'ไม่พบไฟล์เสียงของงานนี้' });
      store.saveMeta(j);
      continue;
    }
    Object.assign(j, { status: 'queued', stage: 'รอคิว (กู้คืนหลังรีสตาร์ท)', percent: 0, etaSec: null, error: null });
    store.saveMeta(j);
    queue.add(j.id);
    console.log(`  กู้คืนงาน: ${j.title} (${j.id})`);
  }
  return orphans.length;
}

recoverOrphans();

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ระบบถอดเสียงอัตโนมัติ (AI Speech-to-Text) — OAG Prototype');
  console.log('  ─────────────────────────────────────────────────────');
  console.log(`  เปิดใช้งานที่ : http://${HOST}:${PORT}`);
  console.log(`  โฟลเดอร์ข้อมูล: ${store.DATA_DIR}`);
  console.log(`  AI สรุป (Ollama): ${summary.OLLAMA_MODEL}`);
  console.log('');
  const st = queue.state;
  if (st.running) console.log(`  กำลังประมวลผล: ${st.running} (รออีก ${st.pending.length})`);
  console.log('');
});
