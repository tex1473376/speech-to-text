'use strict';
/**
 * smoke-test.js — ทดสอบ API ของเว็บเซิร์ฟเวอร์แบบ end-to-end (ใช้ภายในเครื่อง)
 * รัน:  node scripts/smoke-test.js [ไฟล์เสียง]
 * ค่าเริ่มต้นจะใช้ output ที่มีอยู่แล้ว ไม่ได้อัปโหลดใหม่
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:5173';

async function j(url, opts) {
  const res = await fetch(BASE + url, opts);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (name, ok, extra = '') => {
    if (ok) { pass++; console.log('  ✓ ' + name + (extra ? ' — ' + extra : '')); }
    else { fail++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
  };

  console.log('\n[1] สถานะระบบ');
  const st = await j('/api/status');
  check('GET /api/status', st.status === 200 && Array.isArray(st.data.models), `โมเดล ${st.data.models.length}, Ollama ${st.data.ollama.available}`);

  console.log('\n[2] รายการงาน');
  const list = await j('/api/jobs');
  check('GET /api/jobs', list.status === 200 && Array.isArray(list.data.jobs), `${list.data.jobs.length} งาน`);

  // หางานที่เสร็จแล้ว (หรืออัปโหลดใหม่ถ้าไม่มี)
  let id = (list.data.jobs.find((x) => x.status === 'done') || {}).id;
  if (!id) {
    const src = process.argv[2] || path.resolve(__dirname, '..', 'input', 'sample01.mp3');
    console.log('\n[2b] ไม่มีงานที่เสร็จแล้ว — อัปโหลด ' + src);
    const buf = fs.readFileSync(src);
    const up = await j('/api/jobs', {
      method: 'POST',
      headers: {
        'X-Filename': encodeURIComponent(path.basename(src)),
        'X-Title': encodeURIComponent(path.basename(src, path.extname(src))),
        'X-Language': 'th',
        'Content-Type': 'application/octet-stream'
      },
      body: buf
    });
    check('POST /api/jobs (upload)', up.status === 201, up.data && up.data.id);
    id = up.data.id;
    console.log('  … รอประมวลผล (อาจใช้เวลาหลายนาที)');
    for (let i = 0; i < 600; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const s = await j(`/api/jobs/${id}`);
      if (i % 15 === 0) console.log(`    ${s.data.meta.status} ${s.data.meta.percent}% ${s.data.meta.stage}`);
      if (['done', 'error', 'canceled'].includes(s.data.meta.status)) break;
    }
  }

  console.log(`\n[3] งาน ${id}`);
  const job = await j(`/api/jobs/${id}`);
  check('GET /api/jobs/:id', job.status === 200 && !!job.data.transcript);
  const t = job.data.transcript;
  check('มี segment', t.segments.length > 0, `${t.segments.length} ช่วง`);
  check('มีผู้พูด', Array.isArray(t.speakers) && t.speakers.length >= 1, `${t.speakers.length} คน`);
  check('มีคำสำคัญ', Array.isArray(t.keywords) && t.keywords.length > 0, `${t.keywords.length} คำ`);
  check('สรุปแบบสกัดข้อความ', !!job.data.summary && Array.isArray(job.data.summary.brief), `brief ${job.data.summary.brief.length} ข้อ`);

  console.log('\n[4] เดาผู้พูด');
  const auto = await j(`/api/jobs/${id}/diarize`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: 0 })
  });
  check('POST /diarize (auto)', auto.status === 200, `k=${auto.data.k} quality=${(auto.data.quality || 0).toFixed(3)}`);
  const f3 = await j(`/api/jobs/${id}/diarize`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: 4 })
  });
  check('POST /diarize (force 4)', f3.status === 200 && f3.data.k === 4, `k=${f3.data.k}`);
  const back = await j(`/api/jobs/${id}/diarize`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: 0 })
  });
  check('POST /diarize (กลับเป็น auto)', back.status === 200, `k=${back.data.k}`);

  console.log('\n[5] แก้ไขผู้พูด');
  const cur = (await j(`/api/jobs/${id}`)).data.transcript;
  const speakers = cur.speakers.map((s, i) => ({ id: s.id, name: i === 0 ? 'ผู้พูดทดสอบ ก' : s.name }));
  const segTarget = cur.segments[Math.min(1, cur.segments.length - 1)];
  const sp = await j(`/api/jobs/${id}/speakers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ speakers, segments: [{ i: segTarget.i, speaker: 0 }] })
  });
  check('POST /speakers', sp.status === 200 && sp.data.speakers[0].name === 'ผู้พูดทดสอบ ก', sp.data.speakers[0].name);

  console.log('\n[5b] ลบงาน (รวมขณะประมวลผล)');
  // สร้างไฟล์ WAV สั้น ๆ ขึ้นมาเองเพื่อทดสอบการลบโดยไม่ต้องพึ่งไฟล์ภายนอก
  const tiny = Buffer.alloc(44 + 16000);
  tiny.write('RIFF', 0); tiny.writeUInt32LE(36 + 16000, 4); tiny.write('WAVE', 8);
  tiny.write('fmt ', 12); tiny.writeUInt32LE(16, 16); tiny.writeUInt16LE(1, 20); tiny.writeUInt16LE(1, 22);
  tiny.writeUInt32LE(16000, 24); tiny.writeUInt32LE(32000, 28); tiny.writeUInt16LE(2, 32); tiny.writeUInt16LE(16, 34);
  tiny.write('data', 36); tiny.writeUInt32LE(16000, 40);
  const up2 = await j('/api/jobs', {
    method: 'POST',
    headers: {
      'X-Filename': encodeURIComponent('tiny.wav'),
      'X-Title': encodeURIComponent('งานทดสอบลบ'),
      'X-Language': 'th',
      'Content-Type': 'application/octet-stream'
    },
    body: tiny
  });
  check('สร้างงานทดสอบลบ', up2.status === 201 && !!up2.data.id, up2.data && up2.data.id);
  const delRes = await j(`/api/jobs/${up2.data.id}`, { method: 'DELETE' });
  check('DELETE งานขณะประมวลผล', delRes.status === 200, `status ${delRes.status}`);
  let gone = false;
  for (let i = 0; i < 10 && !gone; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const lst = (await j('/api/jobs')).data;
    gone = !lst.jobs.some((x) => x.id === up2.data.id);
  }
  check('งานหายจากรายการหลังลบ', gone);

  console.log('\n[5c] แก้คำผิด (preview/apply/revert + แก้ตรงช่วง)');
  const t0 = (await j(`/api/jobs/${id}`)).data.transcript;
  const seg0orig = t0.segments[0];
  const token = seg0orig.text.split(/\s+/).filter(Boolean)[0];
  const goodWord = token + 'ก';
  const prev = await j(`/api/jobs/${id}/corrections/preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: token, to: goodWord })
  });
  check('POST /corrections/preview', prev.status === 200 && prev.data.count >= 1, `${prev.data.count} จุด`);
  const badPair = await j(`/api/jobs/${id}/corrections/preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: token, to: token })
  });
  check('preview ปฏิเสธคำเดิม=คำใหม่', badPair.status === 400);
  const applied = await j(`/api/jobs/${id}/corrections`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: token, to: goodWord })
  });
  const seg0After = applied.data.segments && applied.data.segments.find((s) => s.i === seg0orig.i);
  check('POST /corrections (แทนทุกจุด)',
    applied.status === 200 && applied.data.correction.occurrences >= 1 && seg0After.text.includes(goodWord),
    `${applied.data.correction && applied.data.correction.occurrences} จุด`);
  check('เก็บ originalText ไว้', typeof seg0After.originalText === 'string' && seg0After.originalText.length > 0);
  const reverted = await j(`/api/jobs/${id}/corrections/${applied.data.correction.id}/revert`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  const seg0Back = reverted.data.segments && reverted.data.segments.find((s) => s.i === seg0orig.i);
  check('POST /corrections/:id/revert (คืนต้นฉบับ)',
    reverted.status === 200 && seg0Back.text === seg0orig.text);
  const edited = await j(`/api/jobs/${id}/segments/text`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ i: seg0orig.i, text: seg0orig.text + ' ทดสอบแก้คำ' })
  });
  check('POST /segments/text (แก้ตรงช่วง)', edited.status === 200 &&
    edited.data.segments.find((s) => s.i === seg0orig.i).text.endsWith('ทดสอบแก้คำ'));
  await j(`/api/jobs/${id}/segments/text`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ i: seg0orig.i, text: seg0orig.text })
  });

  console.log('\n[6] ส่งออก');
  for (const fmt of ['txt', 'srt', 'vtt', 'json', 'md']) {
    const r = await fetch(`${BASE}/api/jobs/${id}/export/${fmt}`);
    const body = await r.text();
    const ok = r.status === 200 && body.length > 100;
    check(`export/${fmt}`, ok, `${body.length} ไบต์`);
  }

  console.log('\n[7] ไฟล์เสียง (Range)');
  const r1 = await fetch(`${BASE}/api/jobs/${id}/audio`);
  check('GET audio', r1.status === 200, `${r1.headers.get('content-length')} ไบต์`);
  const r2 = await fetch(`${BASE}/api/jobs/${id}/audio`, { headers: { Range: 'bytes=0-1023' } });
  check('GET audio (Range)', r2.status === 206, r2.headers.get('content-range'));

  console.log('\n[8] สรุปด้วย AI (Ollama)');
  const aiRes = await fetch(`${BASE}/api/jobs/${id}/summary`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'ai' })
  });
  const aiText = await aiRes.text();
  const tokens = (aiText.match(/data: /g) || []).length;
  const done = aiText.includes('"type":"done"');
  check('POST /summary (ai stream)', aiRes.status === 200, `${tokens} event${done ? ', เสร็จสมบูรณ์' : ', ไม่มี done'}`);
  if (!done) console.log('    ' + aiText.slice(0, 300).replace(/[\r\n]+/g, ' '));

  console.log(`\n===== ผลรวม: ผ่าน ${pass} · ไม่ผ่าน ${fail} =====\n`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error('เกิดข้อผิดพลาด:', e.message);
  process.exit(1);
});
