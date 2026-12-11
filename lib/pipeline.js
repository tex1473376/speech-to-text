'use strict';
/**
 * pipeline.js — กระบวนการถอดเสียงทั้งหมดของงานหนึ่ง ๆ
 *   อัปโหลด → ffmpeg (16k mono) → whisper.cpp → จัดโครงสร้าง → เดาผู้พูด → สรุป
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const store = require('./store');
const { diarize } = require('./diarize');
const summary = require('./summary');
const { extractKeywords } = require('../scripts/lib/keywords');

const ROOT = store.ROOT;
const FFMPEG = path.join(ROOT, 'bin', 'ffmpeg', 'bin', 'ffmpeg.exe');
const FFPROBE = path.join(ROOT, 'bin', 'ffmpeg', 'bin', 'ffprobe.exe');
const WHISPER = path.join(ROOT, 'bin', 'whisper', 'whisper-cli.exe');
const MODELS_DIR = path.join(ROOT, 'models');

function run(cmd, args, { onStdout, onStderr, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    const kill = () => { try { child.kill(); } catch { /* ignore */ } };
    if (signal) {
      if (signal.aborted) kill();
      signal.addEventListener('abort', kill, { once: true });
    }
    child.stdout.on('data', (d) => {
      const s = d.toString('utf8');
      out += s;
      if (onStdout) onStdout(s);
    });
    child.stderr.on('data', (d) => {
      const s = d.toString('utf8');
      err += s;
      if (onStderr) onStderr(s);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (signal && signal.aborted) return reject(Object.assign(new Error('ยกเลิกงาน'), { canceled: true }));
      if (code !== 0) return reject(new Error(`${path.basename(cmd)} exited ${code}\n${err.slice(-1500)}`));
      resolve({ out, err });
    });
  });
}

function probeDuration(file) {
  return new Promise((resolve) => {
    const child = spawn(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('close', () => resolve(Number.parseFloat(out.trim()) || 0));
    child.on('error', () => resolve(0));
  });
}

const SPEAKER_COLORS = ['#1f4e79', '#8a6d1f', '#2e6b4f', '#7a3b52', '#3d5a80', '#6b4423'];

function normalizeSegments(json) {
  const segs = json.transcription || json.segments || [];
  return segs
    .map((s, i) => {
      const probs = (s.tokens || []).map((t) => t.p).filter((p) => typeof p === 'number');
      const conf = probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : null;
      return {
        i,
        start: s.offsets ? s.offsets.from / 1000 : 0,
        end: s.offsets ? s.offsets.to / 1000 : 0,
        text: (s.text || '').replace(/\s+/g, ' ').trim(),
        conf: conf === null ? null : Number(conf.toFixed(3)),
        flag: conf !== null && conf < 0.6,
        speaker: 0
      };
    })
    .filter((s) => s.text);
}

/**
 * ประมวลผลงานหนึ่งรายการ
 * @param {string} id
 * @param {{onProgress:Function, signal:AbortSignal}} ctx
 */
async function processJob(id, ctx) {
  const meta = store.getMeta(id);
  if (!meta) throw new Error('ไม่พบงาน ' + id);
  const dir = store.jobDir(id);
  const started = Date.now();

  let whisperStart = null;

  const update = (patch) => {
    Object.assign(meta, patch);
    if (meta.percent === 8 && meta.stage === 'ถอดเสียงด้วย AI' && !whisperStart) {
      whisperStart = Date.now();
    }
    // ---------- ประมาณเวลาที่เหลือ (ETA) จากความคืบหน้าจริง ----------
    if (meta.status === 'processing') {
      const pct = meta.percent || 0;
      let eta = null;
      if (whisperStart && pct >= 8 && pct <= 88) {
        const elapsed = (Date.now() - whisperStart) / 1000;
        const frac = (pct - 8) / 80;
        // ต้องมีข้อมูลพอ (≥3%) ไม่งั้นตัวเลขจะแกว่งมาก
        if (frac >= 0.03) eta = elapsed / frac - elapsed + 12;
      } else if (pct > 88) {
        eta = 10;
      } else if (meta.duration) {
        eta = meta.duration * 1.6 + 15;
      }
      meta.etaSec = eta === null ? null : Math.max(0, Math.round(eta));
    }
    store.saveMeta(meta);
    ctx.onProgress({ ...patch, etaSec: meta.etaSec });
  };

  try {
    update({ status: 'processing', stage: 'เตรียมไฟล์เสียง', percent: 1, error: null });

    // ---------- 1) หาไฟล์ต้นฉบับ ----------
    const upload = fs.readdirSync(dir).find((f) => f.startsWith('upload.'));
    if (!upload) throw new Error('ไม่พบไฟล์เสียงที่อัปโหลด');
    const source = store.jobPath(id, upload);
    const wav = store.jobPath(id, 'audio.wav');

    const duration = meta.duration || (await probeDuration(source));
    update({ duration: Math.round(duration), stage: 'แปลงเสียงเป็น 16 kHz', percent: 3, etaSec: null });

    // ---------- 2) ffmpeg ----------
    await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { signal: ctx.signal });
    update({ stage: 'ถอดเสียงด้วย AI', percent: 8 });

    // ---------- 3) whisper ----------
    const outPrefix = store.jobPath(id, 'out');
    const model = meta.model || process.env.WHISPER_MODEL || 'ggml-large-v3-q5_0.bin';
    const modelPath = path.join(MODELS_DIR, model);
    if (!fs.existsSync(modelPath)) throw new Error('ไม่พบโมเดล: ' + model);

    const threads = Math.max(4, require('os').cpus().length - 2);
    let lastPct = -1;
    await run(
      WHISPER,
      ['-m', modelPath, '-f', wav, '-l', meta.language || 'th', '-t', String(threads),
        '-oj', '-ojf', '-osrt', '-ovtt', '-otxt', '-of', outPrefix, '-mc', '0', '-pp'],
      {
        signal: ctx.signal,
        onStderr: (chunk) => {
          const m = [...chunk.matchAll(/progress\s*=\s*(\d+)%/g)];
          for (const hit of m) {
            const p = Number(hit[1]);
            if (p !== lastPct) {
              lastPct = p;
              update({ percent: Math.min(88, Math.round(8 + p * 0.8)), stage: 'ถอดเสียงด้วย AI' });
            }
          }
        }
      }
    );

    const raw = JSON.parse(fs.readFileSync(`${outPrefix}.json`, 'utf8').replace(/^\uFEFF/, ''));
    const segments = normalizeSegments(raw);
    if (!segments.length) throw new Error('ไม่พบข้อความในไฟล์เสียง (อาจไม่มีเสียงพูด)');

    const allProbs = segments.map((s) => s.conf).filter((c) => typeof c === 'number');
    const avgConfidence = allProbs.length ? allProbs.reduce((a, b) => a + b, 0) / allProbs.length : null;

    update({ stage: 'วิเคราะห์ผู้สนทนา', percent: 90 });

    // ---------- 4) เดาผู้พูด ----------
    let diar = { labels: [], k: 1, quality: 0, meta: {} };
    try {
      diar = diarize(wav, segments.map((s) => ({ start: s.start, end: s.end })));
    } catch (e) {
      diar.meta = { error: e.message };
    }
    const k = Math.max(1, diar.k || 1);
    segments.forEach((s, i) => { s.speaker = diar.labels[i] || 0; });

    const speakers = Array.from({ length: k }, (_, i) => ({
      id: i,
      name: `ผู้พูด ${i + 1}`,
      color: SPEAKER_COLORS[i % SPEAKER_COLORS.length],
      role: ''
    }));

    update({ stage: 'สร้างสรุป', percent: 95 });

    const transcript = {
      jobId: id,
      title: meta.title,
      sourceName: meta.sourceName,
      language: meta.language,
      model: (raw.model && raw.model.type) || model,
      duration: Math.round(duration),
      createdAt: new Date().toISOString(),
      avgConfidence: avgConfidence === null ? null : Number(avgConfidence.toFixed(3)),
      keywords: extractKeywords(segments.map((s) => s.text).join(' '), { limit: 14 }),
      speakers,
      diarization: { k, quality: Number(diar.quality.toFixed(3)), ...diar.meta },
      segments
    };

    store.saveTranscript(id, transcript);

    // ---------- 5) สรุปแบบสกัดข้อความ ----------
    const ext = summary.extractive(transcript);
    summary.writeMarkdown(id, transcript, ext, 'extractive');

    const elapsed = Math.round((Date.now() - started) / 1000);
    Object.assign(meta, {
      status: 'done',
      stage: 'เสร็จสิ้น',
      percent: 100,
      etaSec: 0,
      speakerCount: k,
      avgConfidence: transcript.avgConfidence,
      elapsedSec: elapsed,
      summaryModes: ['extractive']
    });
    store.saveMeta(meta);
    ctx.onProgress({ status: 'done', stage: 'เสร็จสิ้น', percent: 100, elapsedSec: elapsed });
    return meta;
  } catch (err) {
    const canceled = err.canceled || (ctx.signal && ctx.signal.aborted);
    Object.assign(meta, {
      status: canceled ? 'canceled' : 'error',
      stage: canceled ? 'ยกเลิกแล้ว' : 'เกิดข้อผิดพลาด',
      error: canceled ? null : String(err.message || err).slice(0, 800),
      percent: canceled ? 0 : meta.percent
    });
    store.saveMeta(meta);
    ctx.onProgress({ status: meta.status, stage: meta.stage, error: meta.error });
    if (!canceled) throw err;
  }
}

module.exports = { processJob, probeDuration };
