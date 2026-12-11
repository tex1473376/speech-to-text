'use strict';
/**
 * diarize.js — เดาผู้พูด (speaker diarization) แบบเบา ๆ บน CPU
 *
 * วิธี: ต่อ segment เป็น "turn" แล้วดึงคุณลักษณะเสียง (F0, spectral centroid, ZCR, พลังงาน)
 *      จากนั้นจัดกลุ่มด้วย k-means (เลือก k จาก silhouette สูงสุด, k = 1..4)
 *
 * ⚠️ เป็นการ "คาดการณ์" ไม่ใช่การระบุตัวบุคคล — ต้องให้เจ้าหน้าที่ตรวจทานเสมอ
 */
const fs = require('fs');

/* ---------------- WAV ---------------- */
function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('ไฟล์ไม่ใช่ WAV');
  }
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(body + size, buf.length));
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV ไม่สมบูรณ์');
  if (fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16) throw new Error('รองรับเฉพาะ PCM 16-bit');

  const n = Math.floor(data.length / 2 / fmt.channels);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // ผสมทุกช่องเป็น mono
    let v = 0;
    for (let c = 0; c < fmt.channels; c++) v += data.readInt16LE((i * fmt.channels + c) * 2);
    out[i] = v / fmt.channels / 32768;
  }
  return { samples: out, sampleRate: fmt.sampleRate };
}

/* ---------------- FFT (radix-2) ---------------- */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j];
        const ui = im[i + j];
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr;
        im[i + j + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/* ---------------- คุณลักษณะเสียง ---------------- */
function median(arr) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

/** ความถี่เสียงพูดพื้นฐาน (F0) ด้วย autocorrelation บนสัญญาณ 8 kHz */
function pitchOf(frame8k, sr = 8000) {
  const n = frame8k.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += frame8k[i] * frame8k[i];
  if (energy < 1e-5) return 0;

  const minLag = Math.floor(sr / 400); // 400 Hz
  const maxLag = Math.floor(sr / 60);  // 60 Hz
  const corrAt = (lag) => {
    let corr = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i + lag < n; i++) {
      corr += frame8k[i] * frame8k[i + lag];
      e1 += frame8k[i] * frame8k[i];
      e2 += frame8k[i + lag] * frame8k[i + lag];
    }
    return corr / (Math.sqrt(e1 * e2) || 1);
  };

  const maxL = Math.min(maxLag, n - 2);
  if (maxL <= minLag) return 0;
  const corrs = new Float64Array(maxL + 1);
  let best = 0;
  for (let lag = minLag; lag <= maxL; lag++) {
    const r = corrAt(lag);
    corrs[lag] = r;
    if (r > best) best = r;
  }
  if (best < 0.3) return 0;

  // เลือก "คาบที่สั้นที่สุด" ที่สหสัมพันธ์ใกล้เคียงค่าสูงสุด
  // (สัญญาณคาบเดียวจะให้ค่าสูงที่ทุกพหุคูณของคาบ — ถ้าเลือกพหุคูณจะได้ F0 ต่ำผิด)
  for (let lag = minLag; lag <= maxL; lag++) {
    if (corrs[lag] >= best * 0.9) return sr / lag;
  }
  return 0;
}

/**
 * ดึงคุณลักษณะของแต่ละ turn
 * @param {Float32Array} samples
 * @param {number} sr
 * @param {Array<{start:number,end:number}>} segments
 */
function featuresFor(samples, sr, segments) {
  // ประมาณระดับเสียงรบกวนพื้นฐาน
  const rmsAll = [];
  const step = Math.round(sr * 0.02);
  for (let i = 0; i + step < samples.length; i += step * 5) {
    let e = 0;
    for (let j = 0; j < step; j++) e += samples[i + j] * samples[i + j];
    rmsAll.push(Math.sqrt(e / step));
  }
  rmsAll.sort((a, b) => a - b);
  const noiseFloor = rmsAll[Math.floor(rmsAll.length * 0.15)] || 0.002;
  const speechThreshold = Math.max(0.006, noiseFloor * 2.5);

  const hop = Math.round(sr * 0.1);      // วิเคราะห์ทุก 100 ms
  const win = 512;                        // 32 ms @16k สำหรับสเปกตรัม
  const win8 = 512;                       // 64 ms @8k สำหรับ F0
  const downsample = Math.max(1, Math.round(sr / 8000));
  const sr8 = sr / downsample;

  // แถบความถี่แบบ log (100 Hz – 4 kHz) ใช้เป็น "ลายเสียง" (spectral envelope)
  const NB = 16;
  const edges = [];
  for (let b = 0; b <= NB; b++) {
    const f = 100 * Math.pow(4000 / 100, b / NB);
    edges.push(Math.min(win / 2 - 1, Math.max(1, Math.round((f * win) / sr))));
  }

  const out = [];
  for (const seg of segments) {
    const f0s = [];
    const cents = [];
    const zcrs = [];
    const rmss = [];
    const melAcc = new Float64Array(NB);
    let melFrames = 0;
    const t0 = Math.max(0, Math.floor(seg.start * sr));
    const t1 = Math.min(samples.length, Math.ceil(seg.end * sr));

    for (let s = t0; s + win < t1; s += hop) {
      // พลังงาน
      let e = 0;
      for (let i = 0; i < win; i++) e += samples[s + i] * samples[s + i];
      const rms = Math.sqrt(e / win);
      if (rms < speechThreshold) continue;
      rmss.push(Math.log10(rms + 1e-6));

      // สเปกตรัม
      const re = new Float64Array(win);
      const im = new Float64Array(win);
      for (let i = 0; i < win; i++) re[i] = samples[s + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (win - 1)));
      fft(re, im);
      let sumMag = 0;
      let sumF = 0;
      const mags = new Float64Array(win / 2);
      for (let k = 1; k < win / 2; k++) {
        const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        mags[k] = m;
        sumMag += m;
        sumF += m * ((k * sr) / win);
      }
      if (sumMag > 1e-6) {
        cents.push(sumF / sumMag);
        // rolloff 85%
        let acc = 0;
        let k85 = 1;
        for (let k = 1; k < win / 2; k++) {
          acc += mags[k];
          if (acc >= sumMag * 0.85) { k85 = k; break; }
        }
        zcrs.push((k85 * sr) / win);

        // ลายเสียง: พลังงานเฉลี่ยต่อแถบ (log)
        for (let b = 0; b < NB; b++) {
          let sum = 0;
          for (let k = edges[b]; k <= edges[b + 1]; k++) sum += mags[k] || 0;
          melAcc[b] += Math.log(sum + 1e-6);
        }
        melFrames++;
      }

      // F0 (เฉพาะบางช่วงเพื่อความเร็ว)
      if ((s - t0) % (hop * 2) < hop) {
        const start8 = Math.floor(s / downsample);
        const frame8 = new Float32Array(win8);
        for (let i = 0; i < win8; i++) frame8[i] = samples[start8 + i * downsample] || 0;
        const f0 = pitchOf(frame8, sr8);
        if (f0 >= 60 && f0 <= 400) f0s.push(f0);
      }
    }

    if (!rmss.length || f0s.length < 2) {
      out.push(null);
      continue;
    }
    const mel = Array.from(melAcc, (v) => (melFrames ? v / melFrames : 0));
    // ตัดค่าเฉลี่ย (CMN) เพื่อลดผลของช่องสัญญาณ/ไมโครโฟน
    const melMean = mel.reduce((a, b) => a + b, 0) / NB;
    out.push({
      f0: median(f0s),
      centroid: mean(cents),
      rolloff: mean(zcrs),
      rms: mean(rmss),
      speechRatio: rmss.length / Math.max(1, Math.round((t1 - t0) / hop)),
      mel: mel.map((v) => v - melMean)
    });
  }
  return out;
}

/* ---------------- k-means ---------------- */
function normalize(vectors) {
  const d = vectors[0].length;
  const mu = Array(d).fill(0);
  const sd = Array(d).fill(0);
  for (const v of vectors) for (let i = 0; i < d; i++) mu[i] += v[i];
  for (let i = 0; i < d; i++) mu[i] /= vectors.length;
  for (const v of vectors) for (let i = 0; i < d; i++) sd[i] += (v[i] - mu[i]) ** 2;
  for (let i = 0; i < d; i++) sd[i] = Math.sqrt(sd[i] / vectors.length) || 1;
  return vectors.map((v) => v.map((x, i) => (x - mu[i]) / sd[i]));
}

function dist2(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return s;
}

function kmeans(pts, k, seed = 1) {
  let rnd = seed;
  const rand = () => {
    rnd = (rnd * 1103515245 + 12345) & 0x7fffffff;
    return rnd / 0x7fffffff;
  };
  const centers = [pts[Math.floor(rand() * pts.length)].slice()];
  while (centers.length < k) {
    const d = pts.map((p) => Math.min(...centers.map((c) => dist2(p, c))));
    const total = d.reduce((a, b) => a + b, 0) || 1;
    let r = rand() * total;
    let idx = 0;
    for (let i = 0; i < d.length; i++) {
      r -= d[i];
      if (r <= 0) { idx = i; break; }
    }
    centers.push(pts[idx].slice());
  }
  let assign = new Array(pts.length).fill(0);
  for (let iter = 0; iter < 25; iter++) {
    let changed = false;
    for (let i = 0; i < pts.length; i++) {
      let best = 0;
      let bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = dist2(pts[i], centers[c]);
        if (d < bd) { bd = d; best = c; }
      }
      if (assign[i] !== best) { assign[i] = best; changed = true; }
    }
    const sums = Array.from({ length: k }, () => Array(pts[0].length).fill(0));
    const counts = Array(k).fill(0);
    for (let i = 0; i < pts.length; i++) {
      counts[assign[i]]++;
      for (let d = 0; d < pts[0].length; d++) sums[assign[i]][d] += pts[i][d];
    }
    for (let c = 0; c < k; c++) {
      if (!counts[c]) {
        // กลุ่มว่าง: ย้ายศูนย์กลางไปยังจุดที่ไกลจากศูนย์ของตัวเองที่สุด
        let far = 0;
        let fd = -1;
        for (let i = 0; i < pts.length; i++) {
          const d = dist2(pts[i], centers[assign[i]] || centers[0]);
          if (d > fd) { fd = d; far = i; }
        }
        centers[c] = pts[far].slice();
        changed = true;
        continue;
      }
      for (let d = 0; d < pts[0].length; d++) centers[c][d] = sums[c][d] / counts[c];
    }
    if (!changed) break;
  }
  return assign;
}

function silhouette(pts, assign, k) {
  if (k < 2) return 0;
  const clusters = Array.from({ length: k }, () => []);
  assign.forEach((c, i) => clusters[c].push(i));
  // กลุ่มที่เล็กเกินไป (เช่น มีจุดเดียว) ไม่ถือว่าเป็นผลลัพธ์ที่ใช้ได้
  const minSize = Math.max(2, Math.round(pts.length * 0.02));
  if (clusters.some((c) => c.length < minSize)) return -1;
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const own = clusters[assign[i]].filter((j) => j !== i);
    if (!own.length) { total += 0; continue; }
    const a = mean(own.map((j) => Math.sqrt(dist2(pts[i], pts[j]))));
    let b = Infinity;
    for (let c = 0; c < k; c++) {
      if (c === assign[i]) continue;
      const other = clusters[c];
      if (!other.length) continue;
      b = Math.min(b, mean(other.map((j) => Math.sqrt(dist2(pts[i], pts[j])))));
    }
    const s = (b - a) / Math.max(a, b);
    total += Number.isFinite(s) ? s : 0;
  }
  return total / pts.length;
}

/* ---------------- ตัวหลัก ---------------- */
/**
 * วิเคราะห์ทั้งไฟล์เป็น "หน้าต่างเวลา" (window) แล้วจัดกลุ่ม
 * เพราะ segment ของ whisper ต่อเนื่องกันจนแยกขอบเขตผู้พูดจากช่องว่างไม่ได้
 * @param {string} wavPath ไฟล์ WAV 16 kHz mono
 * @param {Array<{start:number,end:number}>} segments
 * @param {{winSec?:number, hopSec?:number, maxK?:number}} [opt]
 */
function diarize(wavPath, segments, opt = {}) {
  const { samples, sampleRate } = readWav(wavPath);
  const total = samples.length / sampleRate;
  const winSec = opt.winSec || 1.6;
  const hopSec = opt.hopSec || 0.8;
  const maxK = Math.max(2, Math.min(4, opt.maxK || 4));
  const forceK = Math.max(0, Math.min(4, opt.forceK || 0));

  // ---- 1) สร้างหน้าต่างวิเคราะห์ ----
  const windows = [];
  for (let t = 0; t + winSec * 0.6 <= total; t += hopSec) {
    windows.push({ start: t, end: Math.min(total, t + winSec) });
  }
  const feats = featuresFor(samples, sampleRate, windows);
  const valid = [];
  feats.forEach((f, i) => {
    if (f && f.speechRatio >= 0.25) valid.push(i);
  });

  const labels = segments.map(() => 0);
  if (valid.length < 4) {
    return { labels, k: 1, quality: 0, meta: { reason: 'เสียงพูดน้อยเกินกว่าจะจัดกลุ่ม' } };
  }

  // ---- 2) จัดกลุ่มหน้าต่าง ----
  // ให้ F0 เป็นตัวชี้ขาด (แยกเพศ/โทนเสียง) และใช้ลายเสียง/สีเสียงเป็นตัวเสริม
  const raw = valid.map((i) => {
    const f = feats[i];
    return [...f.mel, f.f0 / 100, f.centroid / 1000, f.rolloff / 2000];
  });
  const norm = normalize(raw).map((v) => v.map((x, j) => x * (j < 16 ? 0.15 : j === 16 ? 2.5 : 0.4)));

  let best = { k: 1, assign: new Array(valid.length).fill(0), score: 0 };

  /** อัตราส่วน F0 ระหว่างกลุ่มที่สูงสุด/ต่ำสุด — ใช้กันการแยกผู้พูดคนเดียวออกเป็นหลายคน */
  const f0Spread = (assign, k) => {
    const means = [];
    for (let c = 0; c < k; c++) {
      const vals = [];
      assign.forEach((a, j) => { if (a === c) vals.push(feats[valid[j]].f0); });
      if (vals.length) means.push(vals.reduce((x, y) => x + y, 0) / vals.length);
    }
    if (means.length < 2) return 1;
    return Math.max(...means) / Math.min(...means);
  };

  const fitFor = (kk) => {
    let lb = null;
    for (let seed = 1; seed <= 6; seed++) {
      const assign = kmeans(norm, kk, seed * 7919);
      const sc = silhouette(norm, assign, kk);
      if (!lb || sc > lb.score) lb = { k: kk, assign, score: sc };
    }
    return lb;
  };

  if (forceK >= 2 && valid.length >= forceK * 2) {
    best = fitFor(forceK);
  } else {
    for (let kk = 2; kk <= Math.min(maxK, Math.floor(valid.length / 3)); kk++) {
      const cand = fitFor(kk);
      // ต้องแยกกลุ่มได้ชัดจริง: silhouette ≥ 0.35 และเสียงพื้นฐานต่างกัน ≥ 25%
      if (!cand || cand.score < 0.35 || f0Spread(cand.assign, kk) < 1.25) continue;
      if (!best || best.k === 1 || cand.score > best.score) best = cand;
    }
  }
  if (best.k === 1 || (!forceK && (best.score < 0.24 || f0Spread(best.assign, best.k) < 1.25))) {
    best = { k: 1, assign: new Array(valid.length).fill(0), score: 0 };
  }

  const winLabel = new Array(feats.length).fill(-1);
  valid.forEach((w, j) => { winLabel[w] = best.assign[j]; });

  // ---- 3) ให้คะแนนแต่ละ segment จากหน้าต่างที่ทับซ้อน (ถ่วงด้วยระยะเวลาทับ) ----
  segments.forEach((s, si) => {
    const tally = new Map();
    let bestOverlap = 0;
    let bestLabel = -1;
    for (let w = 0; w < windows.length; w++) {
      const lb = winLabel[w];
      if (lb < 0) continue;
      const ov = Math.min(s.end, windows[w].end) - Math.max(s.start, windows[w].start);
      if (ov <= 0) continue;
      tally.set(lb, (tally.get(lb) || 0) + ov);
      if (ov > bestOverlap) { bestOverlap = ov; bestLabel = lb; }
    }
    let win = -1;
    let wv = -1;
    for (const [lb, v] of tally) if (v > wv) { wv = v; win = lb; }
    labels[si] = win >= 0 ? win : Math.max(0, bestLabel);
  });

  // ---- 4) smooth: เปลี่ยนเฉพาะ segment สั้นที่ถูกล้อมด้วยผู้พูดคนเดียวกัน ----
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < labels.length - 1; i++) {
      if (segments[i].end - segments[i].start > 3) continue;
      if (labels[i - 1] === labels[i + 1] && labels[i] !== labels[i - 1]) labels[i] = labels[i - 1];
    }
  }

  // ---- 5) เรียงหมายเลขผู้พูดตามลำดับการปรากฏ ----
  const order = new Map();
  let next = 0;
  for (const l of labels) if (!order.has(l)) order.set(l, next++);

  return {
    labels: labels.map((l) => order.get(l)),
    k: Math.max(1, next),
    quality: Math.max(0, Math.min(1, best.score)),
    meta: {
      windows: windows.length,
      analyzedWindows: valid.length,
      f0Separation: Number(f0Spread(best.assign, best.k).toFixed(2)),
      method: 'F0 + log-mel spectral envelope + centroid/rolloff → k-means (silhouette)'
    }
  };
}

module.exports = { diarize, readWav };
