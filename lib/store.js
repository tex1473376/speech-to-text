'use strict';
/**
 * store.js — จัดเก็บสถานะงานลงดิสก์ (data/jobs/<id>/)
 * เขียนแบบ atomic (tmp + rename) เพื่อกันไฟล์เสียกลางคัน
 */
const fs = require('fs');
const path = require('path');

/**
 * หา root ที่เป็นพาธ ASCII
 * Node จะ realpath โมดูลหลัก → __dirname กลายเป็นพาธไทย แม้จะรันผ่าน junction
 * จึงต้องย้อนกลับไปใช้ชื่อ junction ที่เป็น ASCII เพื่อให้ ffmpeg/whisper ทำงานได้
 */
function resolveRoot() {
  const natural = path.resolve(__dirname, '..');
  const isThai = (p) => /[^\x00-\x7F]/.test(p);
  if (!isThai(natural)) return natural;

  const cands = [];
  if (process.env.OAG_ROOT) cands.push(process.env.OAG_ROOT);
  if (process.cwd()) cands.push(process.cwd());
  cands.push('C:\\oag_exp');

  let target = '';
  try { target = fs.realpathSync.native(natural).toLowerCase(); } catch { /* ignore */ }

  for (const c of cands) {
    if (!c || isThai(c)) continue;
    try {
      if (fs.realpathSync.native(c).toLowerCase() === target) return c;
    } catch { /* ignore */ }
  }
  return natural;
}

const ROOT = resolveRoot();
const DATA_DIR = path.join(ROOT, 'data', 'jobs');

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function newId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

function jobDir(id) {
  return path.join(DATA_DIR, id);
}

function jobPath(id, file) {
  return path.join(jobDir(id), file);
}

function writeJSON(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readJSON(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function createJob({ title, sourceName, ext }) {
  const id = newId();
  const dir = jobDir(id);
  ensureDir(dir);
  const meta = {
    id,
    title: title || sourceName || 'งานถอดเสียง',
    sourceName: sourceName || `audio${ext || ''}`,
    createdAt: new Date().toISOString(),
    status: 'queued', // queued | processing | done | error | canceled
    stage: 'รอคิว',
    percent: 0,
    etaSec: null,
    error: null,
    duration: 0,
    language: 'th',
    model: null,
    avgConfidence: null,
    speakerCount: 1,
    summaryModes: [],
    elapsedSec: 0
  };
  writeJSON(path.join(dir, 'meta.json'), meta);
  return meta;
}

function getMeta(id) {
  return readJSON(jobPath(id, 'meta.json'));
}

function saveMeta(meta) {
  writeJSON(jobPath(meta.id, 'meta.json'), meta);
  return meta;
}

function listJobs() {
  ensureDir(DATA_DIR);
  return fs
    .readdirSync(DATA_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => getMeta(d.name))
    .filter(Boolean)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function getTranscript(id) {
  return readJSON(jobPath(id, 'transcript.json'));
}

function saveTranscript(id, transcript) {
  writeJSON(jobPath(id, 'transcript.json'), transcript);
  return transcript;
}

function deleteJob(id) {
  fs.rmSync(jobDir(id), { recursive: true, force: true });
}

module.exports = {
  ROOT,
  DATA_DIR,
  ensureDir,
  newId,
  jobDir,
  jobPath,
  readJSON,
  writeJSON,
  createJob,
  getMeta,
  saveMeta,
  listJobs,
  getTranscript,
  saveTranscript,
  deleteJob
};
