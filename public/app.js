'use strict';
/**
 * app.js — ตัวควบคุมหน้าเว็บ (vanilla JS ไม่มี dependency)
 */
(() => {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  const state = {
    file: null,
    job: null,          // meta
    transcript: null,
    summary: null,
    summaryMode: 'brief',
    aiText: '',
    aiBusy: false,
    currentTime: 0,
    search: '',
    flagOnly: false,
    playingIndex: -1
  };

  /* ---------------- utilities ---------------- */
  const hhmmss = (sec) => {
    const s = Math.max(0, Math.floor(sec || 0));
    const p = (n) => String(n).padStart(2, '0');
    return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
  };
  const fmtBytes = (n) => {
    if (!n) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const fmtDuration = (sec) => {
    const s = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(s / 60);
    return m > 0 ? `${m} นาที ${s % 60} วินาที` : `${s} วินาที`;
  };

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, opts);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  }

  /* ---------------- upload ---------------- */
  const dz = $('#dropzone');
  const fileInput = $('#fileInput');

  function setFile(file) {
    if (!file) return;
    state.file = file;
    $('#fileSummary').hidden = false;
    $('#fileName').textContent = file.name;
    $('#fileSize').textContent = fmtBytes(file.size);
    if (!$('#titleInput').value.trim()) {
      $('#titleInput').value = file.name.replace(/\.[^.]+$/, '');
    }
    $('#startBtn').disabled = false;
    $('#dropzone').hidden = true;
  }

  function clearFile() {
    state.file = null;
    fileInput.value = '';
    $('#fileSummary').hidden = true;
    $('#dropzone').hidden = false;
    $('#startBtn').disabled = true;
  }

  dz.addEventListener('click', () => fileInput.click());
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener('change', () => setFile(fileInput.files[0]));
  $('#clearFile').addEventListener('click', clearFile);

  ['dragenter', 'dragover'].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragover'); })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragover'); })
  );
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) setFile(f);
  });

  $('#startBtn').addEventListener('click', () => upload());

  async function upload() {
    if (!state.file) return;
    const btn = $('#startBtn');
    btn.disabled = true;
    btn.textContent = 'กำลังอัปโหลด…';
    const prog = $('#uploadProgress');
    prog.hidden = false;
    const bar = prog.querySelector('i');
    const pct = prog.querySelector('.upload-pct');

    try {
      const name = encodeURIComponent(state.file.name);
      const title = encodeURIComponent($('#titleInput').value.trim());
      const lang = $('#languageInput').value;

      // อัปโหลดผ่าน XHR เพื่อแสดง % ได้
      const id = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/jobs');
        xhr.setRequestHeader('X-Filename', name);
        xhr.setRequestHeader('X-Title', title);
        xhr.setRequestHeader('X-Language', lang);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) {
            const p = Math.round((e.loaded / e.total) * 100);
            bar.style.width = p + '%';
            pct.textContent = p + '%';
          }
        };
        xhr.onload = () => {
          try {
            const j = JSON.parse(xhr.responseText);
            if (xhr.status >= 200 && xhr.status < 300) resolve(j.id);
            else reject(new Error(j.error || `HTTP ${xhr.status}`));
          } catch { reject(new Error('คำตอบจากเซิร์ฟเวอร์ไม่ถูกต้อง')); }
        };
        xhr.onerror = () => reject(new Error('การเชื่อมต่อล้มเหลว'));
        xhr.send(state.file);
      });

      clearFile();
      bar.style.width = '0%';
      pct.textContent = '0%';
      prog.hidden = true;
      toast('อัปโหลดสำเร็จ — เริ่มคิวประมวลผล');
      await loadJobs();
      openJob(id);
    } catch (e) {
      toast('อัปโหลดไม่สำเร็จ: ' + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'เริ่มถอดเสียง';
    }
  }

  /* ---------------- job list ---------------- */
  const STATUS_TH = {
    queued: 'รอคิว',
    processing: 'กำลังประมวลผล',
    done: 'เสร็จสิ้น',
    error: 'ผิดพลาด',
    canceled: 'ยกเลิก'
  };

  async function loadJobs() {
    try {
      const data = await api('/api/jobs');
      const list = $('#jobList');
      const jobs = data.jobs || [];
      if (!jobs.length) {
        list.innerHTML = '<li class="empty">ยังไม่มีงาน</li>';
      } else {
        list.innerHTML = jobs
          .map((j) => {
            const active = state.job && state.job.id === j.id ? ' active' : '';
            return `<li class="job-item${active}" data-id="${esc(j.id)}">
              <span class="jt">${esc(j.title)}</span>
              <span class="jm"><span class="badge ${esc(j.status)}">${STATUS_TH[j.status] || j.status}</span><span>${j.duration ? hhmmss(j.duration) : ''}</span></span>
            </li>`;
          })
          .join('');
        $$('.job-item').forEach((el) =>
          el.addEventListener('click', () => openJob(el.dataset.id))
        );
      }
      const q = data.queue || {};
      const chip = $('#chipQueue');
      if (q.running) {
        chip.textContent = `คิว: กำลังทำงาน 1 · รอ ${(q.pending || []).length}`;
        chip.className = 'chip warn';
      } else {
        chip.textContent = 'คิว: ว่าง';
        chip.className = 'chip ok';
      }
    } catch (e) {
      console.error(e);
    }
  }

  $('#refreshJobs').addEventListener('click', loadJobs);

  /* ---------------- status chips ---------------- */
  async function loadStatus() {
    try {
      const s = await api('/api/status');
      const modelChip = $('#chipModel');
      const aiChip = $('#chipAi');
      modelChip.textContent = s.models && s.models.length ? `โมเดล: ${s.models[0].replace(/^ggml-|\.bin$/g, '')}` : 'โมเดล: ไม่พบ';
      if (s.ollama && s.ollama.available) {
        aiChip.textContent = `AI สรุป: พร้อม (${s.model})`;
        aiChip.className = 'chip ok';
      } else {
        aiChip.textContent = 'AI สรุป: ปิดใช้งาน';
        aiChip.className = 'chip';
      }
    } catch (e) {
      console.error(e);
    }
  }

  /* ---------------- open job + SSE ---------------- */
  let sse = null;
  let sseJobId = null;

  function closeSSE() {
    if (sse) { sse.close(); sse = null; sseJobId = null; }
  }

  function subscribe(id) {
    closeSSE();
    sseJobId = id;
    sse = new EventSource(`/api/jobs/${id}/events`);
    sse.onmessage = (ev) => {
      let d;
      try { d = JSON.parse(ev.data); } catch { return; }
      if (sseJobId !== id) return;
      if (d.type === 'progress' || d.type === 'hello') {
        if (d.meta) Object.assign(state.job, d.meta);
        if (d.status) state.job.status = d.status;
        if (d.stage) state.job.stage = d.stage;
        if (typeof d.percent === 'number') state.job.percent = d.percent;
        if (d.error !== undefined) state.job.error = d.error;
        if (typeof d.elapsedSec === 'number') state.job.elapsedSec = d.elapsedSec;
        renderProgress();
        if (d.status === 'done') finishJob(id);
        if (d.status === 'error' || d.status === 'canceled') {
          renderProgress();
          loadJobs();
          closeSSE();
        }
      }
    };
    sse.onerror = () => {
      // EventSource จะ retry เอง — ถ้างานจบแล้วให้ปิด
      if (state.job && ['done', 'error', 'canceled'].includes(state.job.status)) closeSSE();
    };
  }

  async function finishJob(id) {
    closeSSE();
    await loadJob(id);
    loadJobs();
  }

  async function openJob(id) {
    if (state.job && state.job.id === id && state.transcript) {
      showView();
      return;
    }
    await loadJob(id);
    loadJobs();
  }

  async function loadJob(id) {
    try {
      const data = await api(`/api/jobs/${id}`);
      state.job = data.meta;
      state.transcript = data.transcript || null;
      state.summary = data.summary || null;
      state.aiText = '';
      state.aiBusy = false;
      state.search = '';
      state.flagOnly = false;
      state.playingIndex = -1;

      if (['done', 'error', 'canceled'].includes(state.job.status) || state.transcript) showView();
      else showProgressView();

      if (state.job.status === 'queued' || state.job.status === 'processing') subscribe(id);
      else closeSSE();
    } catch (e) {
      toast('เปิดงานไม่สำเร็จ: ' + e.message);
    }
  }

  function showProgressView() {
    $('#emptyState').hidden = true;
    $('#jobView').hidden = false;
    $('#playerCard').hidden = true;
    $('#tabs').hidden = true;
    $('#tabPanels').hidden = true;
    setPlayerSource(false);
    $('#cancelBtn').hidden = false;
    $('#deleteBtn').hidden = false;
    $('#jobTitle').textContent = state.job.title || '—';
    $('#metaChips').innerHTML = `<span>${esc(state.job.sourceName || '')}</span><span>${esc(STATUS_TH[state.job.status] || state.job.status)}</span>`;
    renderProgress();
  }

  function showView() {
    $('#emptyState').hidden = true;
    $('#jobView').hidden = false;
    $('#deleteBtn').hidden = false;

    const done = state.job.status === 'done' && !!state.transcript;
    $('#cancelBtn').hidden = !(state.job.status === 'queued' || state.job.status === 'processing');
    $('#progressCard').hidden = done || state.job.status === 'canceled';
    $('#playerCard').hidden = !done;
    $('#tabs').hidden = !done;
    $('#tabPanels').hidden = !done;

    $('#jobTitle').textContent = state.job.title || '—';
    renderMetaChips();
    renderProgress();
    setPlayerSource(done);

    if (!done) {
      if (state.job.error) {
        $('#stageText').textContent = 'เกิดข้อผิดพลาด';
        $('#etaText').textContent = state.job.error;
      }
      return;
    }

    renderTranscript();
    renderSpeakers();
    renderSummary();
    buildExportLinks();
    if (!state.summary) refreshExtractive();
  }

  function renderMetaChips() {
    const t = state.transcript;
    const m = state.job;
    const chips = [
      t.sourceName,
      hhmmss(t.duration),
      `${(t.speakers || []).length} ผู้พูด (คาดการณ์)`,
      t.avgConfidence != null ? `ความมั่นใจ ${(t.avgConfidence * 100).toFixed(1)}%` : null,
      `ใช้เวลา ${fmtDuration(m.elapsedSec || 0)}`
    ].filter(Boolean);
    $('#metaChips').innerHTML = chips.map((c) => `<span>${esc(c)}</span>`).join('');
  }

  function renderProgress() {
    const m = state.job;
    if (!m) return;
    const finished = m.status === 'done' || m.status === 'canceled';
    $('#progressCard').hidden = finished;
    if (finished) { $('#cancelBtn').hidden = true; return; }
    $('#stageText').textContent = m.stage || STATUS_TH[m.status] || '';
    const pct = Math.max(0, Math.min(100, m.percent || 0));
    $('#pctText').textContent = pct + '%';
    $('#progressBar').style.width = pct + '%';
    const eta = m.etaSec;
    if (m.status === 'done') {
      $('#etaText').textContent = `เสร็จสิ้น ใช้เวลา ${fmtDuration(m.elapsedSec || 0)}`;
    } else if (m.status === 'error') {
      $('#etaText').textContent = m.error || 'เกิดข้อผิดพลาด';
    } else if (m.status === 'canceled') {
      $('#etaText').textContent = 'งานนี้ถูกยกเลิก';
    } else if (m.queuePosition > 0) {
      $('#etaText').textContent = `อยู่ในคิวลำดับที่ ${m.queuePosition} · ประมาณ ${fmtDuration(eta || 0)}`;
    } else if (eta) {
      $('#etaText').textContent = `เหลือประมาณ ${fmtDuration(eta)} (ประมวลผลในเครื่องนี้ อย่าปิดหน้าต่าง)`;
    } else {
      $('#etaText').textContent = 'กำลังประมวลผลในเครื่องนี้ อย่าปิดหน้าต่าง';
    }
    $('#cancelBtn').hidden = !(m.status === 'queued' || m.status === 'processing');
  }

  /* ---------------- transcript ---------------- */
  function speakerOf(id) {
    const t = state.transcript;
    return (t.speakers || []).find((s) => s.id === id) || { name: `ผู้พูด ${id + 1}`, color: '#1f4e79' };
  }

  function highlight(text, q) {
    const safe = esc(text);
    if (!q) return safe;
    const needle = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
      return safe.replace(new RegExp(needle, 'gi'), (m) => `<mark>${m}</mark>`);
    } catch {
      return safe;
    }
  }

  /** ข้อความช่วงหนึ่งพร้อมมาร์กคำที่ถูกแก้ (จาก corrections) + ไฮไลต์คำค้นหา */
  function segTextHtml(s, pos, q) {
    const t = state.transcript;
    const spans = [];
    for (const c of t.corrections || []) {
      if (!c.to || !(c.segments || []).includes(pos)) continue;
      let idx = 0;
      let at;
      while ((at = s.text.indexOf(c.to, idx)) >= 0) {
        const end = at + c.to.length;
        if (!spans.some((sp) => at < sp.end && end > sp.start)) spans.push({ start: at, end, from: c.from });
        idx = at + c.to.length;
      }
    }
    spans.sort((a, b) => a.start - b.start);
    let html = '';
    let cur = 0;
    for (const sp of spans) {
      html += highlight(s.text.slice(cur, sp.start), q);
      html += `<mark class="corr" title="เดิม: ${esc(sp.from)}">${esc(s.text.slice(sp.start, sp.end))}</mark>`;
      cur = sp.end;
    }
    html += highlight(s.text.slice(cur), q);
    if (s.originalText && s.originalText !== s.text) {
      html += `<span class="edited-tag" title="ต้นฉบับ: ${esc(s.originalText)}">แก้ไขแล้ว</span>`;
    }
    return html;
  }

  function renderTranscript() {
    const t = state.transcript;
    const q = state.search.trim();
    const segs = (t.segments || []).map((s, pos) => ({ s, pos })).filter(({ s }) => {
      if (state.flagOnly && !s.flag) return false;
      if (q && !s.text.toLowerCase().includes(q.toLowerCase())) return false;
      return true;
    });

    const host = $('#transcript');
    host.innerHTML = segs
      .map(({ s, pos }) => {
        const sp = speakerOf(s.speaker);
        const playing = state.playingIndex === s.i ? ' playing' : '';
        const flagged = s.flag ? ' flagged' : '';
        return `<div class="seg${playing}${flagged}" data-i="${s.i}" data-start="${s.start}">
          <button class="ts" data-seek="${s.start}" title="กระโดดไปช่วงนี้">${hhmmss(s.start)}</button>
          <button class="spk" style="background:${esc(sp.color)}" data-spk="${s.i}" title="เปลี่ยนผู้พูด">${esc(sp.name)}</button>
          <p class="txt" title="ดับเบิลคลิกเพื่อแก้คำในช่วงนี้">${segTextHtml(s, pos, q)}${s.flag ? '<span class="flag">ตรวจสอบความถูกต้อง</span>' : ''}</p>
        </div>`;
      })
      .join('');

    $('#segCounter').textContent = `${segs.length} / ${(t.segments || []).length} ช่วง`;
    renderCorrPanel();

    host.querySelectorAll('[data-seek]').forEach((b) =>
      b.addEventListener('click', (e) => { e.stopPropagation(); seekTo(Number(b.dataset.seek)); })
    );
    host.querySelectorAll('[data-spk]').forEach((b) =>
      b.addEventListener('click', (e) => { e.stopPropagation(); openSpeakerMenu(e, Number(b.dataset.spk), b); })
    );
    host.querySelectorAll('.seg').forEach((el) =>
      el.addEventListener('click', () => seekTo(Number(el.dataset.start)))
    );
    host.querySelectorAll('.txt').forEach((p) =>
      p.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const segEl = p.closest('.seg');
        const seg = (state.transcript.segments || []).find((x) => x.i === Number(segEl.dataset.i));
        if (seg) startEdit(segEl, seg);
      })
    );
  }

  $('#searchInput').addEventListener('input', (e) => { state.search = e.target.value; renderTranscript(); });
  $('#flagOnly').addEventListener('change', (e) => { state.flagOnly = e.target.checked; renderTranscript(); });

  /* ---------------- แก้คำผิด: แผงรายการ + แก้ตรงช่วง + ถามแทนทุกจุด ---------------- */
  function applyTranscriptPatch(r) {
    const t = state.transcript;
    if (!t || !r) return;
    if (Array.isArray(r.segments)) t.segments = r.segments;
    if (Array.isArray(r.corrections)) t.corrections = r.corrections;
    if (Array.isArray(r.keywords)) t.keywords = r.keywords;
  }

  function renderCorrPanel() {
    const panel = $('#corrPanel');
    if (!panel) return;
    const t = state.transcript;
    const corr = t.corrections || [];
    if (!corr.length) {
      panel.hidden = true;
      panel.innerHTML = '';
      return;
    }
    panel.hidden = false;
    const totalOcc = corr.reduce((a, c) => a + (c.occurrences || 0), 0);
    panel.innerHTML =
      `<h4>รายการคำที่แก้ไข (${corr.length} รายการ · ${totalOcc} จุด)</h4>` +
      corr
        .map((c) => {
          const first = t.segments[(c.segments || [])[0]];
          const when = c.at ? new Date(c.at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '';
          return `<div class="corr-row">
            <span class="from">${esc(c.from)}</span><span>→</span><span class="to">${esc(c.to || '(ลบออก)')}</span>
            <span class="meta">×${c.occurrences} จุด · ${(c.segments || []).length} ช่วง${when ? ' · ' + esc(when) : ''}</span>
            <span class="spacer"></span>
            <button class="btn ghost small" data-goto="${first ? first.start : ''}">ไปที่ช่วงแรก</button>
            <button class="btn danger small" data-revert="${esc(c.id)}">เลิกทำรายการนี้</button>
          </div>`;
        })
        .join('');

    panel.querySelectorAll('[data-goto]').forEach((b) =>
      b.addEventListener('click', () => { if (b.dataset.goto !== '') seekTo(Number(b.dataset.goto)); })
    );
    panel.querySelectorAll('[data-revert]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!confirm('เลิกทำรายการแก้คำนี้? ทุกช่วงที่แก้จะกลับเป็นข้อความเดิม')) return;
        try {
          const r = await api(`/api/jobs/${state.job.id}/corrections/${b.dataset.revert}/revert`, { method: 'POST' });
          applyTranscriptPatch(r);
          renderTranscript();
          refreshExtractive();
          toast('เลิกทำรายการแก้คำแล้ว');
        } catch (e) {
          toast('เลิกทำไม่สำเร็จ: ' + e.message);
        }
      })
    );
  }

  /**
   * เทียบคำเก่า/ใหม่ของช่วงเดียว แล้วสร้างคู่คำ кандидатовหลายระดับ
   * ภาษาไทยไม่มีวรรคแยกคำ (เช่น "ประกันสังคมวันนี้" เป็นก้อนเดียว) จึงแตกคู่คำ
   * จากจุดที่ต่างจริง ขยายหน้าต่างซ้าย/ขวาไปทีละขั้น และรวมแบบขยายถึงขอบก้อนคำ
   * ผู้ใช้จะเห็นเฉพาะคู่ที่พบในจุดอื่นจริง (preview) แล้วเลือกเองในหน้าต่างยืนยัน
   */
  function diffGroups(oldText, newText) {
    const tok = (x) => x.split(/\s+/).filter(Boolean);
    const a = tok(oldText);
    const b = tok(newText);
    if (a.length > 200 || b.length > 200) return [];
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
    const ops = [];
    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) { ops.push({ k: 'eq' }); i--; j--; }
      else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) { ops.push({ k: 'ins', v: b[j - 1] }); j--; }
      else { ops.push({ k: 'del', v: a[i - 1] }); i--; }
    }
    ops.reverse();

    const tokenPairs = [];
    let dels = [];
    let inss = [];
    const flush = () => {
      if (dels.length && dels.length === inss.length) {
        dels.forEach((from, x) => tokenPairs.push({ a: from, b: inss[x] }));
      }
      dels = [];
      inss = [];
    };
    for (const op of ops) {
      if (op.k === 'eq') flush();
      else if (op.k === 'del') dels.push(op.v);
      else inss.push(op.v);
    }
    flush();

    const groups = [];
    for (const { a: ta, b: tb } of tokenPairs) {
      if (ta === tb) continue;
      const seen = new Set();
      const cands = [];
      const add = (from, to) => {
        if (!from || from === to || from.length < 2) return;
        const key = from + '\0' + to;
        if (!seen.has(key)) { seen.add(key); cands.push({ from, to }); }
      };
      // แก้หลายก้อนจนผิดปกติ: ใช้เฉพาะคู่ทั้งก้อน กันการเดาเกิน
      if (tokenPairs.length > 6) {
        add(ta, tb);
      } else {
        let p = 0;
        while (p < ta.length && p < tb.length && ta[p] === tb[p]) p++;
        let s = 0;
        while (s < ta.length - p && s < tb.length - p && ta[ta.length - 1 - s] === tb[tb.length - 1 - s]) s++;
        const coreEndA = ta.length - s;
        const coreEndB = tb.length - s;
        // ขยายหน้าต่างซ้าย/ขวาแบบอิสระทุกชุด (จับทั้งแทนที่และแทรกกลางคำ เช่น บอด→บอร์ด)
        const wl = [...new Set([0, 1, 2, 3, 4, 6, 8, p])];
        const wr = [...new Set([0, 1, 2, 3, 4, 6, 8, s])];
        for (const wL of wl) {
          for (const wR of wr) {
            const a0 = Math.max(0, p - wL);
            const b0 = Math.max(0, p - wL);
            const a1 = Math.min(ta.length, coreEndA + wR);
            const b1 = Math.min(tb.length, coreEndB + wR);
            add(ta.slice(a0, a1), tb.slice(b0, b1));
          }
        }
        add(ta, tb); // ทั้งก้อน
      }
      if (cands.length) groups.push({ a: ta, b: tb, candidates: cands });
    }
    return groups;
  }

  function diffPairs(oldText, newText) {
    return diffGroups(oldText, newText).flatMap((g) => g.candidates);
  }

  async function saveSegmentText(i, text) {
    const r = await api(`/api/jobs/${state.job.id}/segments/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ i, text })
    });
    applyTranscriptPatch(r);
  }

  let pendingCorr = null; // {seg, newText, pairs:[{from,to,count,segCount}]}

  function startEdit(segEl, seg) {
    if (segEl.querySelector('.txt-edit')) return;
    const p = segEl.querySelector('.txt');
    p.innerHTML =
      `<textarea class="txt-edit" rows="2">${esc(seg.text)}</textarea>` +
      `<div class="seg-actions">` +
      `<button class="btn primary small" data-save type="button">บันทึก</button>` +
      `<button class="btn ghost small" data-cancel type="button">ยกเลิก</button>` +
      `<span class="hint">แก้คำแล้วกดบันทึก — ถ้าคำนั้นมีในทุกช่วง ระบบจะถามว่าจะแทนทุกจุดหรือไม่</span>` +
      `</div>`;
    const ta = p.querySelector('.txt-edit');
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    p.querySelector('[data-cancel]').addEventListener('click', (e) => {
      e.stopPropagation();
      renderTranscript();
    });
    p.querySelector('[data-save]').addEventListener('click', async (e) => {
      e.stopPropagation();
      await saveEdit(seg, ta.value);
    });
  }

  async function saveEdit(seg, rawText) {
    const newText = String(rawText || '').trim();
    if (!newText) { toast('ข้อความว่างเปล่า บันทึกไม่ได้'); return; }
    if (newText === seg.text) { renderTranscript(); return; }

    const groups = diffGroups(seg.text, newText);
    const flat = [];
    groups.forEach((g, gi) => g.candidates.forEach((c) => flat.push({ ...c, gi })));
    const previews = await Promise.all(
      flat.map(async (pr) => {
        try {
          const prev = await api(`/api/jobs/${state.job.id}/corrections/preview`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: pr.from, to: pr.to, exclude: seg.i })
          });
          return prev.count > 0 ? { ...pr, count: prev.count, segCount: prev.segments.length } : null;
        } catch {
          return null;
        }
      })
    );
    const byGroup = new Map();
    for (const p of previews.filter(Boolean)) {
      if (!byGroup.has(p.gi)) byGroup.set(p.gi, []);
      byGroup.get(p.gi).push(p);
    }
    const withGroups = groups
      .map((g, gi) => ({
        a: g.a,
        b: g.b,
        // เรียงยาวสุดก่อน: ค่าเริ่มต้นคือคู่คำที่ยาวที่สุดที่พบจริงในจุดอื่น
        options: (byGroup.get(gi) || []).sort((x, y) => y.from.length - x.from.length || y.count - x.count).slice(0, 6)
      }))
      .filter((g) => g.options.length > 0);

    if (!withGroups.length) {
      try {
        await saveSegmentText(seg.i, newText);
        renderTranscript();
        refreshExtractive();
        toast('บันทึกข้อความช่วงนี้แล้ว');
      } catch (e) {
        toast('บันทึกไม่สำเร็จ: ' + e.message);
      }
      return;
    }

    pendingCorr = { seg, newText, groups: withGroups };
    const host = $('#corrPairs');
    host.innerHTML = withGroups
      .map((g, gi) =>
        `<div class="corr-group">` +
        `<div class="hint">คำที่แก้ในข้อความ: <span class="from">${esc(g.a)}</span> → <span class="to">${esc(g.b)}</span></div>` +
        g.options
          .map((pr, oi) =>
            `<label class="corr-pair"><input type="radio" name="cg${gi}" value="${oi}" ${oi === 0 ? 'checked' : ''} />` +
            `<span class="from">${esc(pr.from)}</span><span>→</span><span class="to">${esc(pr.to)}</span>` +
            `<span class="hint">พบอีก ${pr.count} จุด ใน ${pr.segCount} ช่วงอื่น</span></label>`
          )
          .join('') +
        `<label class="corr-pair"><input type="radio" name="cg${gi}" value="-1" /><span>ไม่แทนที่ (เฉพาะช่วงนี้)</span></label>` +
        `</div>`
      )
      .join('');
    $('#corrModal').hidden = false;
  }

  function closeCorrModal() {
    $('#corrModal').hidden = true;
    pendingCorr = null;
  }

  $('#corrModalCancel').addEventListener('click', () => {
    closeCorrModal();
    renderTranscript();
    toast('ยกเลิกการแก้ไขทั้งหมด');
  });
  $('#corrModalSegOnly').addEventListener('click', async () => {
    if (!pendingCorr) return;
    const { seg, newText } = pendingCorr;
    closeCorrModal();
    try {
      await saveSegmentText(seg.i, newText);
      renderTranscript();
      refreshExtractive();
      toast('บันทึกเฉพาะช่วงนี้แล้ว');
    } catch (e) {
      toast('บันทึกไม่สำเร็จ: ' + e.message);
    }
  });
  $('#corrModalApply').addEventListener('click', async () => {
    if (!pendingCorr) return;
    const { seg, newText, groups } = pendingCorr;
    const checked = [];
    $$('#corrPairs input[type="radio"]:checked').forEach((el) => {
      const v = Number(el.value);
      if (v >= 0) checked.push(groups[Number(el.name.slice(2))].options[v]);
    });
    closeCorrModal();
    try {
      await saveSegmentText(seg.i, newText);
      let total = 0;
      // ไม่แตะช่วงที่เพิ่งแก้ตรง ๆ (ผู้ใช้แก้ไว้แล้ว) — ตรงกับจำนวนที่ preview แสดง
      const otherSegs = state.transcript.segments.map((s) => s.i).filter((x) => x !== seg.i);
      for (const pr of checked) {
        const r = await api(`/api/jobs/${state.job.id}/corrections`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: pr.from, to: pr.to, source: 'manual', segments: otherSegs })
        });
        applyTranscriptPatch(r);
        total += (r.correction && r.correction.occurrences) || 0;
      }
      renderTranscript();
      refreshExtractive();
      toast(checked.length ? `แทนที่คำเดียวกันในทุกช่วงแล้ว (${total} จุด)` : 'บันทึกเฉพาะช่วงนี้แล้ว');
    } catch (e) {
      toast('บันทึกไม่สำเร็จ: ' + e.message);
      renderTranscript();
    }
  });
  $('#corrModal').addEventListener('click', (e) => {
    if (e.target.id === 'corrModal') {
      closeCorrModal();
      renderTranscript();
    }
  });

  /* ---------------- player ---------------- */
  const player = $('#player');

  function seekTo(sec) {
    if (!player.src) return;
    player.currentTime = Math.max(0, sec);
    player.play().catch(() => {});
    const el = [...document.querySelectorAll('.seg')].find(
      (x) => Math.abs(Number(x.dataset.start) - sec) < 0.01
    );
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  player.addEventListener('timeupdate', () => {
    const t = state.transcript;
    if (!t) return;
    const cur = player.currentTime;
    let idx = -1;
    for (const s of t.segments) {
      if (cur >= s.start && cur < s.end) { idx = s.i; break; }
    }
    if (idx !== state.playingIndex) {
      state.playingIndex = idx;
      $$('.seg.playing').forEach((el) => el.classList.remove('playing'));
      if (idx >= 0) {
        const el = $(`.seg[data-i="${idx}"]`);
        if (el) {
          el.classList.add('playing');
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }
  });

  /* ---------------- speaker menu ---------------- */
  let menuFor = -1;
  function openSpeakerMenu(ev, segIndex, anchor) {
    const menu = $('#spkMenu');
    const t = state.transcript;
    menuFor = segIndex;
    const rows = (t.speakers || [])
      .map((s) => `<button data-set="${s.id}"><span class="dot" style="background:${esc(s.color)}"></span>${esc(s.name)}</button>`)
      .join('');
    menu.innerHTML = `${rows}<div class="sep"></div><div class="mi">บันทึกอัตโนมัติเมื่อเลือก</div>`;
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.min(window.innerWidth - 210, r.left) + 'px';
    menu.style.top = r.bottom + 6 + 'px';
    menu.hidden = false;
    menu.querySelectorAll('[data-set]').forEach((b) =>
      b.addEventListener('click', () => {
        const sp = Number(b.dataset.set);
        const seg = t.segments.find((s) => s.i === segIndex);
        if (seg) {
          seg.speaker = sp;
          saveSegments([{ i: segIndex, speaker: sp }]);
          renderTranscript();
        }
        menu.hidden = true;
      })
    );
  }
  document.addEventListener('click', (e) => {
    const menu = $('#spkMenu');
    if (!menu.hidden && !menu.contains(e.target) && !e.target.dataset.spk) menu.hidden = true;
  });
  window.addEventListener('scroll', () => { $('#spkMenu').hidden = true; }, true);

  async function saveSegments(list) {
    try {
      await api(`/api/jobs/${state.job.id}/speakers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ segments: list })
      });
    } catch (e) {
      toast('บันทึกไม่สำเร็จ: ' + e.message);
    }
  }

  /* ---------------- speakers tab ---------------- */
  function renderSpeakers() {
    const t = state.transcript;
    const host = $('#speakerList');
    host.innerHTML = (t.speakers || [])
      .map((s) => {
        const count = t.segments.filter((x) => x.speaker === s.id).length;
        return `<div class="speaker-row" data-id="${s.id}">
          <span class="dot" style="background:${esc(s.color)}"></span>
          <input type="text" data-role="name" value="${esc(s.name)}" maxlength="60" aria-label="ชื่อผู้พูด" />
          <input type="text" data-role="role" value="${esc(s.role || '')}" maxlength="60" placeholder="บทบาท เช่น พยาน / ผู้ต้องหา" />
          <input type="color" data-role="color" value="${esc(s.color)}" aria-label="สี" />
        </div>
        <div class="hint" style="margin:-6px 0 6px 36px">${count} ช่วงคำพูด</div>`;
      })
      .join('');

    host.querySelectorAll('.speaker-row').forEach((row) => {
      const id = Number(row.dataset.id);
      row.querySelectorAll('input').forEach((inp) =>
        inp.addEventListener('change', () => saveSpeaker(id))
      );
    });

    const d = t.diarization || {};
    const q = Math.round((d.quality || 0) * 100);
    $('#diarWarn').innerHTML =
      `⚠️ <strong>ผู้สนทนาเป็นการคาดการณ์จากคุณลักษณะเสียง</strong> (F0 + ลายเสียง) ไม่ใช่การระบุตัวบุคคล — ` +
      `ต้องตรวจทานและแก้ไขทุกช่วงก่อนใช้ในสำนวน` +
      (d.quality ? ` · คุณภาพการแยกกลุ่ม ${q}%` : '') +
      (d.f0Separation ? ` · เสียงต่างกัน ${d.f0Separation}×` : '') +
      (d.analyzedWindows ? ` · วิเคราะห์ ${d.analyzedWindows} ช่วง` : '');
  }

  async function saveSpeaker(id) {
    const row = $(`.speaker-row[data-id="${id}"]`);
    if (!row) return;
    const name = row.querySelector('[data-role="name"]').value.trim();
    const role = row.querySelector('[data-role="role"]').value.trim();
    const color = row.querySelector('[data-role="color"]').value;
    try {
      const r = await api(`/api/jobs/${state.job.id}/speakers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speakers: [{ id, name, role, color }] })
      });
      state.transcript.speakers = r.speakers;
      renderTranscript();
      renderSpeakers();
      renderSummary();
      toast('บันทึกชื่อผู้พูดแล้ว');
    } catch (e) {
      toast('บันทึกไม่สำเร็จ: ' + e.message);
    }
  }

  $('#diarizeBtn').addEventListener('click', async () => {
    const btn = $('#diarizeBtn');
    const k = Number($('#kSelect').value) || 0;
    btn.disabled = true;
    btn.textContent = 'กำลังวิเคราะห์เสียง…';
    try {
      const r = await api(`/api/jobs/${state.job.id}/diarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ k })
      });
      state.transcript.segments = r.segments;
      state.transcript.speakers = r.speakers;
      state.transcript.diarization = { k: r.k, quality: r.quality, ...(r.meta || {}) };
      renderTranscript();
      renderSpeakers();
      renderSummary();
      toast(`เดาผู้พูดเสร็จ: ${r.k} คน (คุณภาพ ${Math.round(r.quality * 100)}%)`);
    } catch (e) {
      toast('วิเคราะห์ไม่สำเร็จ: ' + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'เดาผู้พูดอัตโนมัติ';
    }
  });

  /* ---------------- summary ---------------- */
  async function refreshExtractive() {
    try {
      const r = await api(`/api/jobs/${state.job.id}/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'extractive' })
      });
      state.summary = r.summary;
      renderSummary();
    } catch (e) {
      console.error(e);
    }
  }

  $$('[data-summary]').forEach((b) =>
    b.addEventListener('click', () => {
      $$('[data-summary]').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      state.summaryMode = b.dataset.summary;
      renderSummary();
    })
  );

  function renderSummary() {
    const host = $('#summaryBody');
    const ext = state.summary;
    if (!ext) {
      host.innerHTML = '<p class="hint">ยังไม่มีข้อมูลสรุป</p>';
      return;
    }
    const sp = (id) => speakerOf(id).name;

    if (state.summaryMode === 'raw') {
      host.innerHTML = `<ul>${state.transcript.segments
        .map((s) => `<li><span class="su">[${hhmmss(s.start)}] ${esc(sp(s.speaker))}</span> — ${esc(s.text)}</li>`)
        .join('')}</ul>`;
      return;
    }
    if (state.summaryMode === 'brief') {
      host.innerHTML = `<ul>${(ext.brief || [])
        .map((u) => `<li><span class="su">[${hhmmss(u.start)}] ${esc(sp(u.speaker))}</span> — ${esc(u.text)}</li>`)
        .join('')}</ul>`;
      return;
    }

    // full
    host.innerHTML = (ext.comprehensive || [])
      .map(
        (b, i) => `<h3>ช่วงที่ ${i + 1}: ${hhmmss(b.from)} – ${hhmmss(b.to)}</h3>
        <ul>${b.points
          .map((u) => `<li><span class="su">[${hhmmss(u.start)}] ${esc(sp(u.speaker))}</span> — ${esc(u.text)}</li>`)
          .join('')}</ul>`
      )
      .join('');
  }

  $('#aiSummaryBtn').addEventListener('click', () => aiSummary());

  async function aiSummary() {
    if (state.aiBusy) return;
    state.aiBusy = true;
    state.aiText = '';
    const btn = $('#aiSummaryBtn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>กำลังสรุป…';
    const host = $('#summaryBody');
    const box = document.createElement('div');
    box.innerHTML = `<div class="ai-note">สร้างโดย AI ภายในเครื่อง จากข้อความถอดความ — <strong>ต้องตรวจทานก่อนใช้ในสำนวน</strong></div><div class="ai-box" id="aiBox"><span class="spinner"></span></div>`;
    host.prepend(box);

    try {
      const res = await fetch(`/api/jobs/${state.job.id}/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'ai' })
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const aiBox = $('#aiBox');
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          let obj;
          try { obj = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (obj.type === 'token') {
            state.aiText += obj.text;
            aiBox.textContent = state.aiText;
          } else if (obj.type === 'error') {
            throw new Error(obj.error);
          }
        }
      }
      aiBox.textContent = state.aiText || '(ไม่มีข้อความตอบกลับ)';
      toast('สรุปด้วย AI เสร็จสิ้น — โปรดตรวจทาน');
    } catch (e) {
      const aiBox = $('#aiBox');
      if (aiBox) aiBox.innerHTML = `<span style="color:#b0362b">สรุปด้วย AI ไม่สำเร็จ: ${esc(e.message)}</span><br><span class="hint">ใช้สรุปแบบสกัดข้อความแทนได้</span>`;
      toast('AI สรุปไม่สำเร็จ: ' + e.message);
    } finally {
      state.aiBusy = false;
      btn.disabled = false;
      btn.textContent = 'สรุปด้วย AI ภายใน';
    }
  }

  /* ---------------- export ---------------- */
  function buildExportLinks() {
    $$('.export-card[data-fmt]').forEach((a) => {
      a.href = `/api/jobs/${state.job.id}/export/${a.dataset.fmt}`;
      a.setAttribute('download', '');
    });
    $('#printCard').onclick = () => window.print();
  }

  /* ---------------- cancel / delete ---------------- */
  $('#cancelBtn').addEventListener('click', async () => {
    if (!state.job) return;
    try {
      await api(`/api/jobs/${state.job.id}/cancel`, { method: 'POST' });
      toast('ส่งคำขอยกเลิกแล้ว');
      await loadJob(state.job.id);
      loadJobs();
    } catch (e) {
      toast('ยกเลิกไม่สำเร็จ: ' + e.message);
    }
  });

  $('#deleteBtn').addEventListener('click', async () => {
    if (!state.job) return;
    if (!confirm(`ลบงาน "${state.job.title}" และไฟล์ทั้งหมดออกจากเครื่องหรือไม่?`)) return;
    try {
      await api(`/api/jobs/${state.job.id}`, { method: 'DELETE' });
      closeSSE();
      state.job = null;
      state.transcript = null;
      state.summary = null;
      $('#jobView').hidden = true;
      $('#emptyState').hidden = false;
      toast('ลบงานแล้ว');
      loadJobs();
    } catch (e) {
      toast('ลบไม่สำเร็จ: ' + e.message);
    }
  });

  /* ---------------- tabs ---------------- */
  $$('.tab').forEach((tab) =>
    tab.addEventListener('click', () => {
      $$('.tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const name = tab.dataset.tab;
      $$('.panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
    })
  );

  /* ---------------- player source ---------------- */
  function setPlayerSource(on) {
    if (on) {
      const src = `/api/jobs/${state.job.id}/audio`;
      if (player.getAttribute('src') !== src) {
        player.src = src;
        player.load();
      }
    } else if (player.getAttribute('src')) {
      player.removeAttribute('src');
      player.load();
    }
  }

  /* ---------------- boot ---------------- */
  loadStatus();
  loadJobs();
  setInterval(loadStatus, 60000);
  setInterval(() => {
    if (!state.job) loadJobs();
  }, 15000);
})();
