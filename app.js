// 會議錄音記錄：錄音 → Gemini 轉逐字稿 → 整理成會議記錄 → Word／PDF／LINE
'use strict';
const VERSION = 'v2';
const API = 'https://generativelanguage.googleapis.com/';
const $ = id => document.getElementById(id);
const wait = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- 小工具 ----------
function toast(t, ms = 2600) {
  const d = document.createElement('div'); d.className = 'toast'; d.textContent = t;
  document.body.appendChild(d); setTimeout(() => d.remove(), ms);
}
const pad2 = n => String(n).padStart(2, '0');
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return h ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}
function fmtDate(t) { const d = new Date(t); return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`; }
function fmtTime(t) { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
const WEEK = '日一二三四五六';
const SHARED = [['mv.gkey', 'SONOVIA 音樂影片產生器']];
function sharedKey() {
  for (const [k, from] of SHARED) { const v = (localStorage.getItem(k) || '').trim(); if (v) return { key: v, from }; }
  return { key: '', from: '' };
}
const cfg = {
  // 沒填過的話，自動用同一個網站其他程式存的 Gemini 金鑰（SONOVIA 音樂影片產生器的 mv.gkey）
  get key() { return localStorage.getItem('mr_key') || sharedKey().key; },
  set key(v) { localStorage.setItem('mr_key', v); },
  get co() { return localStorage.getItem('mr_co') || ''; }, set co(v) { localStorage.setItem('mr_co', v); },
  get place() { return localStorage.getItem('mr_place') || ''; }, set place(v) { localStorage.setItem('mr_place', v); },
  get model() { return localStorage.getItem('mr_model') || ''; }, set model(v) { localStorage.setItem('mr_model', v); },
  get type() { return localStorage.getItem('mr_type') || 'eng'; }, set type(v) { localStorage.setItem('mr_type', v); },
};

// ---------- 資料庫（IndexedDB）：meetings 存會議，chunks 存錄音中的片段 ----------
let dbp;
function db() {
  return dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open('meeting-recorder', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('meetings', { keyPath: 'id' });
      const c = d.createObjectStore('chunks', { autoIncrement: true });
      c.createIndex('rec', 'rec');
    };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode), s = t.objectStore(store); let out;
    Promise.resolve(fn(s)).then(v => { out = v; });
    t.oncomplete = () => ok(out); t.onerror = () => no(t.error); t.onabort = () => no(t.error || new Error('存檔失敗'));
  });
}
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const getMeeting = id => tx('meetings', 'readonly', s => req(s.get(id)));
const putMeeting = m => tx('meetings', 'readwrite', s => { s.put(m); });
const allMeetings = () => tx('meetings', 'readonly', s => req(s.getAll()));
const delMeeting = id => tx('meetings', 'readwrite', s => { s.delete(id); });
const addChunk = (rec, blob) => tx('chunks', 'readwrite', s => { s.add({ rec, blob }); });
const getChunks = rec => tx('chunks', 'readonly', s => req(s.index('rec').getAll(rec)));
async function clearChunks(rec) {
  await tx('chunks', 'readwrite', s => new Promise(ok => {
    const c = s.index('rec').openCursor(IDBKeyRange.only(rec));
    c.onsuccess = () => { const cur = c.result; if (cur) { cur.delete(); cur.continue(); } else ok(); };
  }));
}

// ---------- 畫面切換 ----------
let curId = null;
function show(name) {
  for (const s of ['home', 'work', 'result', 'settings']) $(s).classList.toggle('hide', s !== name);
  $('backBtn').classList.toggle('hide', name === 'home');
  $('setBtn').classList.toggle('hide', name !== 'home');
  window.scrollTo(0, 0);
  if (name === 'home') { $('hTitle').textContent = '會議錄音記錄'; refreshHome(); }
  if (name === 'settings') { $('hTitle').textContent = '設定'; loadSettings(); }
}
$('backBtn').onclick = () => {
  if (!$('result').classList.contains('hide') && editing) toggleEdit();
  show('home');
};
$('setBtn').onclick = () => show('settings');
$('goKey').onclick = () => show('settings');

// ---------- 首頁 ----------
function setType(t) {
  cfg.type = t;
  for (const b of $('typeChips').children) b.classList.toggle('on', b.dataset.type === t);
}
$('typeChips').onclick = e => { const b = e.target.closest('.chip'); if (b) setType(b.dataset.type); };

const STATUS = { done: ['完成', ''], error: ['沒整理好', 'warn'], busy: ['整理中', 'busy'], new: ['還沒整理', 'busy'] };
async function refreshHome() {
  $('keyCard').classList.toggle('hide', !!cfg.key);
  const ms = (await allMeetings()).sort((a, b) => b.created - a.created);
  $('list').innerHTML = ms.length ? ms.map(m => {
    const st = STATUS[m.status === 'busy' && m.id !== busyId ? 'error' : m.status] || STATUS.new;
    return `<div class="item" data-id="${esc(m.id)}"><div class="t"><b>${esc(m.title || '（未命名會議）')}</b>
      <small>${fmtDate(m.created)} ${fmtTime(m.created)}・${fmtDur(m.duration || 0)}・${m.type === 'gen' ? '一般會議' : '工程會議'}</small></div>
      <span class="tag ${st[1]}">${st[0]}</span></div>`;
  }).join('') : '<div class="empty">還沒有會議記錄</div>';
  checkRescue();
}
$('list').onclick = e => { const it = e.target.closest('.item'); if (it) openMeeting(it.dataset.id); };

// ---------- 錄音 ----------
let rec = null; // {mr, stream, id, start, elapsed, paused, ctx, analyser, raf, timerI, wake, mime}
function pickMime() {
  for (const t of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'])
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(t)) return t;
  return '';
}
async function keepAwake() {
  try { if ('wakeLock' in navigator) rec.wake = await navigator.wakeLock.request('screen'); } catch { }
}
document.addEventListener('visibilitychange', () => { if (rec && !rec.stopping && document.visibilityState === 'visible') keepAwake(); });

$('recBtn').onclick = startRec;
async function startRec() {
  if (!window.MediaRecorder) return alert('這個瀏覽器不能錄音，請用 Chrome 或 Safari 開。');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    return alert('沒有拿到麥克風權限。\n請按網址列左邊的鎖頭／設定 → 允許「麥克風」，再按一次開始錄音。');
  }
  const mime = pickMime();
  const id = 'm' + Date.now();
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
  rec = { mr, stream, id, start: Date.now(), elapsed: 0, paused: false, mime: (mr.mimeType || mime || 'audio/webm'), title: $('mtTitle').value.trim(), type: cfg.type, saving: Promise.resolve() };
  localStorage.setItem('mr_rec', JSON.stringify({ id, start: rec.start, mime: rec.mime, title: rec.title, type: rec.type }));
  mr.ondataavailable = e => {
    if (e.data && e.data.size) {
      const r = rec; // 存檔依序排隊，結束時等全部存完
      if (r) r.saving = r.saving.then(() => addChunk(id, e.data)).catch(err => { console.error(err); toast('存錄音片段失敗：手機空間可能不夠'); });
    }
  };
  stream.getAudioTracks()[0].onended = () => { if (rec && !rec.stopping) { toast('麥克風被中斷了，已經先把錄到的存起來', 5000); stopRec(); } };
  mr.start(5000);
  navigator.storage?.persist?.();
  $('recTitle').textContent = (rec.type === 'gen' ? '一般會議' : '工程會議') + (rec.title ? '・' + rec.title : '');
  $('recScreen').classList.remove('hide', 'paused');
  $('recStateTx').textContent = '錄音中';
  $('pauseBtn').innerHTML = '⏸<br>暫停';
  keepAwake();
  // 波形
  try {
    rec.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = rec.ctx.createMediaStreamSource(stream);
    rec.analyser = rec.ctx.createAnalyser(); rec.analyser.fftSize = 1024; src.connect(rec.analyser);
    drawWave();
  } catch { }
  rec.timerI = setInterval(() => { $('timer').textContent = fmtDur(curElapsed()); }, 250);
  $('timer').textContent = '00:00';
}
function curElapsed() { return rec ? (rec.elapsed + (rec.paused ? 0 : (Date.now() - rec.start))) / 1000 : 0; }
const hist = [];
function drawWave() {
  const cv = $('wave'), dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const buf = new Uint8Array(rec.analyser.fftSize);
  const loop = () => {
    if (!rec) return;
    rec.analyser.getByteTimeDomainData(buf);
    let sum = 0; for (const v of buf) sum += (v - 128) ** 2;
    const lv = rec.paused ? 0 : Math.min(1, Math.sqrt(sum / buf.length) / 40);
    hist.push(lv); const n = Math.floor(W / 5); while (hist.length > n) hist.shift();
    g.clearRect(0, 0, W, H);
    hist.forEach((v, i) => {
      const h = Math.max(3, v * H * 0.95), x = W - (hist.length - i) * 5;
      const a = 0.25 + 0.75 * (i / hist.length);
      g.fillStyle = `rgba(255,${Math.round(110 - v * 70)},${Math.round(110 - v * 70)},${a})`;
      g.fillRect(x, (H - h) / 2, 3, h);
    });
    rec.raf = requestAnimationFrame(loop);
  };
  loop();
}
$('pauseBtn').onclick = () => {
  if (!rec) return;
  if (!rec.paused) { rec.mr.pause(); rec.elapsed += Date.now() - rec.start; rec.paused = true; $('recScreen').classList.add('paused'); $('recStateTx').textContent = '暫停中'; $('pauseBtn').innerHTML = '▶<br>繼續'; }
  else { rec.mr.resume(); rec.start = Date.now(); rec.paused = false; $('recScreen').classList.remove('paused'); $('recStateTx').textContent = '錄音中'; $('pauseBtn').innerHTML = '⏸<br>暫停'; }
};
$('stopBtn').onclick = () => { if (rec && curElapsed() < 3) { if (!confirm('才錄不到 3 秒，確定要結束嗎？')) return; } stopRec(); };
async function stopRec() {
  if (!rec || rec.stopping) return;
  const r = rec; r.stopping = true;
  const duration = curElapsed();
  $('recStateTx').textContent = '存檔中…';
  await new Promise(ok => { r.mr.onstop = ok; try { r.mr.state !== 'inactive' ? r.mr.stop() : ok(); } catch { ok(); } });
  await r.saving;
  r.stream.getTracks().forEach(t => t.stop());
  clearInterval(r.timerI); cancelAnimationFrame(r.raf); try { r.ctx?.close(); } catch { }
  try { r.wake?.release(); } catch { }
  rec = null; hist.length = 0;
  $('recScreen').classList.add('hide');
  const chunks = await getChunks(r.id);
  if (!chunks.length) { localStorage.removeItem('mr_rec'); await clearChunks(r.id); return alert('沒有錄到聲音，請再試一次。'); }
  const audio = new Blob(chunks.map(c => c.blob), { type: r.mime });
  const m = { id: r.id, created: r.id.slice(1) * 1, title: r.title, type: r.type, duration, mime: r.mime, audio, status: 'new' };
  await putMeeting(m);
  localStorage.removeItem('mr_rec');
  await clearChunks(r.id);
  $('mtTitle').value = '';
  processMeeting(m.id);
}

// 上次錄音沒正常結束（手機當機、關掉網頁）→ 救回
async function checkRescue() {
  const info = JSON.parse(localStorage.getItem('mr_rec') || 'null');
  if (!info || rec) { $('rescueCard').classList.add('hide'); return; }
  const chunks = await getChunks(info.id);
  if (!chunks.length) { localStorage.removeItem('mr_rec'); $('rescueCard').classList.add('hide'); return; }
  $('rescueMsg').textContent = `${fmtDate(info.start)} ${fmtTime(info.start)} 開始的錄音，存到大約 ${fmtDur(chunks.length * 5)}。`;
  $('rescueCard').classList.remove('hide');
  $('rescueYes').onclick = async () => {
    const audio = new Blob(chunks.map(c => c.blob), { type: info.mime });
    await putMeeting({ id: info.id, created: info.start, title: info.title, type: info.type, duration: chunks.length * 5, mime: info.mime, audio, status: 'new' });
    localStorage.removeItem('mr_rec'); await clearChunks(info.id);
    processMeeting(info.id);
  };
  $('rescueNo').onclick = async () => {
    if (!confirm('確定不要這段錄音？刪掉就救不回來了。')) return;
    localStorage.removeItem('mr_rec'); await clearChunks(info.id); refreshHome();
  };
}

// ---------- 匯入音檔 ----------
$('importBtn').onclick = () => { if (!cfg.key) { toast('請先設定 Gemini 金鑰'); return show('settings'); } $('fileIn').click(); };
$('fileIn').onchange = async () => {
  const f = $('fileIn').files[0]; $('fileIn').value = '';
  if (!f) return;
  if (f.size > 1900 * 1024 * 1024) return alert('檔案太大（超過 1.9 GB），請先剪短或轉成 MP3。');
  const duration = await new Promise(ok => {
    const a = document.createElement('audio'); const u = URL.createObjectURL(f);
    a.preload = 'metadata'; a.src = u;
    a.onloadedmetadata = () => { URL.revokeObjectURL(u); ok(isFinite(a.duration) ? a.duration : 0); };
    a.onerror = () => { URL.revokeObjectURL(u); ok(0); };
    setTimeout(() => ok(0), 8000);
  });
  const id = 'm' + Date.now();
  const title = $('mtTitle').value.trim() || f.name.replace(/\.[^.]+$/, '');
  const created = f.lastModified ? f.lastModified - Math.round(duration * 1000) : Date.now();
  await putMeeting({ id, created, title, titleFromFile: !$('mtTitle').value.trim(), type: cfg.type, duration, mime: fileMime(f), audio: f, fileName: f.name, status: 'new' });
  $('mtTitle').value = '';
  processMeeting(id);
};
function fileMime(f) {
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  const map = { mp3: 'audio/mp3', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac', aiff: 'audio/aiff', aif: 'audio/aiff', amr: 'audio/amr', '3gp': 'audio/3gpp', mov: 'video/quicktime' };
  return map[ext] || (f.type || 'audio/mpeg');
}
const baseMime = m => String(m || '').split(';')[0].trim() || 'audio/webm';

// ---------- Gemini ----------
let modelP = null;
async function pickModel(force) {
  if (cfg.model && !force) return cfg.model;
  const r = await fetch(API + 'v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': cfg.key } });
  if (!r.ok) throw await apiErr(r);
  const j = await r.json();
  const ok = (j.models || []).filter(m => m.supportedGenerationMethods?.includes('generateContent')).map(m => m.name.slice(7));
  // 挑版本最新的正式 flash（穩定、免費額度多）；沒有就挑任何 flash
  const ver = n => parseFloat((n.match(/gemini-([\d.]+)/) || [])[1] || 0);
  let c = ok.filter(n => /^gemini-[\d.]+-flash$/.test(n)).sort((a, b) => ver(b) - ver(a));
  if (!c.length) c = ok.filter(n => /^gemini-[\d.]+-flash/.test(n) && !/lite|image|tts|audio|live|thinking/.test(n)).sort((a, b) => ver(b) - ver(a));
  if (!c.length) throw new Error('找不到可以用的 Gemini 型號');
  cfg.model = c[0];
  return c[0];
}
async function apiErr(r) {
  let msg = ''; try { msg = (await r.json()).error?.message || ''; } catch { }
  const e = new Error(
    r.status === 400 && /api key|API_KEY/i.test(msg) ? 'Gemini 金鑰不對，請到「設定」重新貼一次' :
      r.status === 403 ? 'Gemini 金鑰沒有權限（可能被停用），請到「設定」換一組' :
        r.status === 429 ? 'Gemini 免費額度暫時用完了，等 1 分鐘再按「再試一次」（每天的額度用完要等明天）' :
          r.status >= 500 ? 'Google 那邊忙線中，等一下再按「再試一次」' :
            `Gemini 錯誤 ${r.status}：${msg.slice(0, 160)}`);
  e.status = r.status; e.raw = msg;
  return e;
}

// 上傳錄音（可以續傳的上傳方式，有進度條）
async function uploadFile(blob, mime, name, onProg) {
  const start = await fetch(API + 'upload/v1beta/files', {
    method: 'POST',
    headers: {
      'x-goog-api-key': cfg.key, 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(blob.size), 'X-Goog-Upload-Header-Content-Type': mime, 'Content-Type': 'application/json'
    },
    body: JSON.stringify({ file: { display_name: name } })
  });
  if (!start.ok) throw await apiErr(start);
  const url = start.headers.get('x-goog-upload-url');
  if (!url) throw new Error('Google 沒有給上傳位置，請再試一次');
  const j = await new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.setRequestHeader('X-Goog-Upload-Offset', '0');
    x.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');
    x.upload.onprogress = e => e.lengthComputable && onProg(e.loaded / e.total);
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) { try { ok(JSON.parse(x.responseText)); } catch { no(new Error('上傳回覆看不懂，請再試一次')); } }
      else no(Object.assign(new Error(`上傳失敗（${x.status}），請再試一次`), { status: x.status }));
    };
    x.onerror = () => no(new Error('上傳時網路斷了，請確認有網路再試一次'));
    x.send(blob);
  });
  return j.file;
}
async function waitActive(file) {
  for (let i = 0; i < 180; i++) {
    if (file.state === 'ACTIVE') return file;
    if (file.state === 'FAILED') throw new Error('Google 讀不懂這個錄音檔（格式可能不支援），請轉成 MP3 再試');
    await wait(2000);
    const r = await fetch(API + 'v1beta/' + file.name, { headers: { 'x-goog-api-key': cfg.key } });
    if (!r.ok) throw await apiErr(r);
    file = await r.json();
  }
  throw new Error('Google 讀取錄音太久了，請再試一次');
}
function deleteFile(name) {
  if (name) fetch(API + 'v1beta/' + name, { method: 'DELETE', headers: { 'x-goog-api-key': cfg.key } }).catch(() => { });
}

let noThink = false;
// 呼叫 Gemini；回傳 {text, finish}
async function gen(parts, { json, schema, think = true, maxOut = 65536, temp = 0.2 } = {}) {
  let model = await pickModel(), last = null, switched = false;
  for (let k = 0; k < 6; k++) {
    const g = { temperature: temp, maxOutputTokens: maxOut };
    if (json) { g.responseMimeType = 'application/json'; if (schema) g.responseSchema = schema; }
    if (!think && !noThink) g.thinkingConfig = { thinkingBudget: 0 };
    let r;
    try {
      r = await fetch(`${API}v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.key },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: g })
      });
    } catch { last = new Error('連不到 Google，請確認有網路'); await wait(4000); continue; }
    if (r.ok) {
      const j = await r.json();
      const c = j.candidates?.[0];
      const text = (c?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
      if (!text && j.promptFeedback?.blockReason) throw new Error('Gemini 拒絕處理這段內容（' + j.promptFeedback.blockReason + '）');
      if (!text) { last = new Error('Gemini 沒有回內容'); await wait(3000); continue; }
      return { text, finish: c?.finishReason || '' };
    }
    const e = await apiErr(r); last = e;
    if (r.status === 400 && /thinking/i.test(e.raw) && !noThink) { noThink = true; continue; }
    if (r.status === 404 && !switched) { switched = true; cfg.model = ''; model = await pickModel(true); continue; }
    if (r.status === 429 && /per ?day|PerDay|daily/i.test(e.raw)) throw new Error('今天的 Gemini 免費額度用完了，明天再按「再試一次」（錄音已經存好，不會不見）');
    if (r.status === 429) { setMsg('免費額度一分鐘內用太多，等 30 秒自動再試…'); await wait(30000); continue; }
    if (r.status >= 500) { setMsg('Google 忙線中，等一下自動再試…'); await wait(8000); continue; }
    throw e;
  }
  throw last || new Error('Gemini 沒有回應');
}

// ---------- 提示詞 ----------
const TR_PROMPT = `這是一段會議錄音。請把它「完整」轉成繁體中文逐字稿（台灣用語、台灣常用的工程用詞）。
規則：
1. 分辨不同的人講話。有人自我介紹、被叫名字或職稱（例如「王主任」「監造」「業主」「水電廠商」）就用那個稱呼；認不出來就用「發言人A」「發言人B」…，同一個人從頭到尾用同一個名字。
2. 每換一個人講話就換一行，格式固定是：[分:秒] 名字：講的內容（超過一小時用 [時:分:秒]）。
3. 台語、客語、英文夾雜的請照意思寫成中文，工程術語、數字、日期、金額、樓層、尺寸照實寫，不要改。
4. 不要摘要、不要省略、不要自己加內容；「嗯」「那個」之類的口頭禪可以拿掉。聽不清楚的地方寫（聽不清楚）。
5. 沒有人講話的長時間空白可以跳過。
只輸出逐字稿本身，不要加開頭或結尾說明。`;

function reportPrompt(m, transcript) {
  const when = `${fmtDate(m.created)}（${WEEK[new Date(m.created).getDay()]}）${fmtTime(m.created)}`;
  const eng = m.type !== 'gen';
  return `下面是一場${eng ? '工程（工務／協調）' : ''}會議的逐字稿。請整理成正式的會議記錄，用繁體中文、台灣公文常用的簡潔寫法。
會議開始時間：${when}，長度約 ${Math.round((m.duration || 0) / 60)} 分鐘。${m.title ? `使用者給的會議名稱：「${m.title}」。` : ''}${cfg.place ? `常用開會地點：${cfg.place}（逐字稿沒提到別的地點才用這個）。` : ''}
規則：
- 只寫逐字稿裡真的有講的事，不要自己編。沒提到的欄位留空字串或空陣列。
- title：${m.title ? '用使用者給的名稱' : '自己取一個簡短的會議名稱（例如「○○工程 工務協調會議」）'}。
- attendees：出席的人（名字或職稱、單位），從逐字稿判斷。
- summary：3～6 句話講這場會的重點。
${eng ? `- progress：各工項／各樓層的進度報告（工項、目前狀況）。沒講就空陣列。\n` : ''}- topics：討論事項，每項要有 topic（議題）、detail（討論內容重點，2～4 句）、decision（決議；沒有結論就寫「再議」）。
- todos：待辦事項，task（要做什麼，寫清楚）、owner（誰負責，沒講就留空）、due（期限，盡量換成日期如 12/15；沒講就留空）。
- nextMeeting：下次開會時間地點，沒講就空。
- notes：其他要記下的事（例如安全提醒、業主特別交代），沒有就空。

逐字稿：
${transcript}`;
}
const S = { type: 'STRING' };
const REPORT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: S, place: S, chair: S,
    attendees: { type: 'ARRAY', items: S },
    summary: S,
    progress: { type: 'ARRAY', items: { type: 'OBJECT', properties: { item: S, status: S }, required: ['item', 'status'] } },
    topics: { type: 'ARRAY', items: { type: 'OBJECT', properties: { topic: S, detail: S, decision: S }, required: ['topic', 'detail', 'decision'] } },
    todos: { type: 'ARRAY', items: { type: 'OBJECT', properties: { task: S, owner: S, due: S }, required: ['task', 'owner', 'due'] } },
    nextMeeting: S, notes: S
  },
  required: ['title', 'attendees', 'summary', 'topics', 'todos']
};

// ---------- 整理流程 ----------
let busyId = null;
function setStep(s, state) {
  for (const li of $('steps').children) {
    if (li.dataset.s === s) { li.className = state; li.querySelector('i').textContent = state === 'done' ? '✓' : state === 'bad' ? '!' : ''; }
  }
}
function setMsg(t, err) { $('workMsg').innerHTML = err ? `<span class="err">${esc(t)}</span>` : esc(t); }

async function processMeeting(id, onlyReport) {
  if (busyId) return toast('另一場會議還在整理中，請等它好');
  if (!cfg.key) { toast('請先設定 Gemini 金鑰，設定好再到「以前的會議」點這場來整理', 5000); return show('settings'); }
  const m = await getMeeting(id); if (!m) return;
  busyId = id; curId = id;
  show('work'); $('hTitle').textContent = '整理中';
  $('workTitle').textContent = (m.title || '會議') + `（${fmtDur(m.duration || 0)}）`;
  for (const li of $('steps').children) { li.className = ''; li.querySelector('i').textContent = ''; }
  $('upBar').style.width = '0';
  $('workErrBtns').classList.add('hide');
  setMsg('');
  const t0 = Date.now();
  const tick = setInterval(() => { if (!$('work').classList.contains('hide') && busyId === id) $('hTitle').textContent = '整理中 ' + fmtDur((Date.now() - t0) / 1000); }, 1000);
  let wake = null; try { wake = await navigator.wakeLock?.request('screen'); } catch { }
  let file = null;
  m.status = 'busy'; m.error = ''; await putMeeting(m);
  try {
    if (!m.transcript || !onlyReport) {
      // 1. 上傳
      setStep('upload', 'doing'); setMsg(`錄音檔 ${(m.audio.size / 1048576).toFixed(1)} MB`);
      file = await uploadFile(m.audio, baseMime(m.mime), m.title || m.id, p => { $('upBar').style.width = (p * 100).toFixed(1) + '%'; });
      $('upBar').style.width = '100%'; setStep('upload', 'done');
      // 2. 等 Google 讀取
      setStep('wait', 'doing'); setMsg('');
      file = await waitActive(file);
      setStep('wait', 'done');
      // 3. 逐字稿（太長會被截斷 → 接著從最後的時間繼續）
      setStep('text', 'doing'); setMsg('Gemini 正在聽錄音…');
      const audioPart = { fileData: { mimeType: file.mimeType || baseMime(m.mime), fileUri: file.uri } };
      let tr = '';
      for (let round = 0; round < 6; round++) {
        const prompt = round === 0 ? TR_PROMPT : TR_PROMPT + `\n\n前面已經轉到 ${lastStamp(tr)}，請從這個時間之後接著轉，不要重複前面的內容。`;
        const r = await gen([audioPart, { text: prompt }], { think: false });
        tr += (tr ? '\n' : '') + cleanTr(r.text);
        setMsg(`已經轉好 ${tr.length.toLocaleString()} 字（到 ${lastStamp(tr)}）`);
        if (r.finish !== 'MAX_TOKENS') break;
      }
      m.transcript = tr; m.speakers = speakersOf(tr);
      await putMeeting(m);
      setStep('text', 'done');
    } else { for (const s of ['upload', 'wait', 'text']) setStep(s, 'done'); }
    // 4. 會議記錄
    setStep('report', 'doing'); setMsg('Gemini 正在整理會議記錄…');
    const r = await gen([{ text: reportPrompt(m, m.transcript) }], { json: true, schema: REPORT_SCHEMA, temp: 0.3 });
    let rp; try { rp = JSON.parse(r.text); } catch { throw new Error('Gemini 回的會議記錄不完整，請按「再試一次」'); }
    m.report = rp;
    if (!m.title || m.titleFromFile) { m.title = rp.title || m.title; m.titleFromFile = false; }
    m.reportHtml = renderReport(m);
    m.status = 'done';
    await putMeeting(m);
    setStep('report', 'done');
    toast('整理好了！');
    openMeeting(id);
  } catch (e) {
    console.error(e);
    m.status = 'error'; m.error = e.message; await putMeeting(m).catch(() => { });
    const d = $('steps').querySelector('.doing'); if (d) { d.className = 'bad'; d.querySelector('i').textContent = '!'; }
    setMsg(e.message, true);
    $('workErrBtns').classList.remove('hide');
    $('hTitle').textContent = '沒整理好';
  } finally {
    clearInterval(tick); busyId = null;
    try { wake?.release(); } catch { }
    deleteFile(file?.name);
  }
}
$('retryBtn').onclick = async () => { const m = await getMeeting(curId); processMeeting(curId, !!m?.transcript); };
$('workBack').onclick = () => show('home');

function cleanTr(t) {
  return t.replace(/^```[a-z]*\n?|```$/gm, '').split('\n').map(s => s.trim()).filter(Boolean).join('\n');
}
function lastStamp(tr) { const a = tr.match(/\[(\d+:\d+(?::\d+)?)\]/g); return a ? a[a.length - 1].slice(1, -1) : '00:00'; }
const LINE_RE = /^\[(\d+:\d+(?::\d+)?)\]\s*([^：:\]]{1,20})[：:]\s*(.*)$/;
function speakersOf(tr) {
  const s = []; for (const l of tr.split('\n')) { const x = l.match(LINE_RE); if (x && !s.includes(x[2].trim())) s.push(x[2].trim()); }
  return s;
}

// ---------- 會議記錄排版 ----------
function renderReport(m) {
  const r = m.report || {}, eng = m.type !== 'gen';
  const when = `${fmtDate(m.created)}（${WEEK[new Date(m.created).getDay()]}）${fmtTime(m.created)}～${fmtTime(m.created + (m.duration || 0) * 1000)}`;
  const nums = '一二三四五六七八九十'; let n = 0;
  const sec = t => `<h2>${nums[n++] || n}、${t}</h2>`;
  let h = '';
  if (cfg.co) h += `<p class="co">${esc(cfg.co)}</p>`;
  h += `<h1>${esc(r.title || m.title || '會議記錄')}</h1><p class="co">會議記錄</p>`;
  h += `<table class="info"><tr><th>會議時間</th><td>${esc(when)}</td></tr>
    <tr><th>會議地點</th><td>${esc(r.place || cfg.place || '')}</td></tr>
    <tr><th>主持人</th><td>${esc(r.chair || '')}</td></tr>
    <tr><th>出席人員</th><td>${esc((r.attendees || []).join('、'))}</td></tr>
    <tr><th>記錄</th><td></td></tr></table>`;
  if (r.summary) h += sec('會議摘要') + `<p>${esc(r.summary)}</p>`;
  if (eng && r.progress?.length) h += sec('工項進度') + `<table><tr><th style="width:30%">工項</th><th>目前狀況</th></tr>${r.progress.map(p => `<tr><td>${esc(p.item)}</td><td>${esc(p.status)}</td></tr>`).join('')}</table>`;
  if (r.topics?.length) h += sec('討論事項及決議') + r.topics.map((t, i) => `<p><b>（${i + 1}）${esc(t.topic)}</b></p><p>說明：${esc(t.detail)}</p><p><b>決議：</b>${esc(t.decision)}</p>`).join('');
  h += sec('待辦事項') + (r.todos?.length
    ? `<table><tr><th style="width:8%">項次</th><th>事項</th><th style="width:20%">負責</th><th style="width:16%">期限</th></tr>${r.todos.map((t, i) => `<tr><td>${i + 1}</td><td>${esc(t.task)}</td><td>${esc(t.owner)}</td><td>${esc(t.due)}</td></tr>`).join('')}</table>`
    : '<p>無</p>');
  if (r.notes) h += sec('其他事項') + `<p>${esc(r.notes)}</p>`;
  h += sec('下次會議') + `<p>${esc(r.nextMeeting || '另行通知')}</p>`;
  return h;
}

// ---------- 結果畫面 ----------
let editing = false, curM = null, audioUrl = null;
async function openMeeting(id) {
  const m = await getMeeting(id); if (!m) return;
  if (m.status !== 'done') {
    if (busyId === id) return show('work');
    const tip = m.status === 'error' && m.error ? `上次沒整理好：${m.error}\n\n` : '';
    if (confirm(`${tip}這場會議還沒整理成會議記錄，現在整理嗎？`)) return processMeeting(id, !!m.transcript);
    if (!m.transcript && !confirm('要先聽錄音或刪除嗎？')) return;
  }
  curId = id; curM = m; editing = false;
  show('result'); $('hTitle').textContent = m.title || '會議記錄';
  $('report').innerHTML = m.reportHtml || '<p style="color:#999">還沒有會議記錄</p>';
  $('report').contentEditable = 'false'; $('report').classList.remove('editing'); $('editBtn').textContent = '✏️ 修改';
  renderTranscript();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = URL.createObjectURL(m.audio); $('player').src = audioUrl; fixDuration($('player'));
  setTab(m.status === 'done' ? 'rp' : 'au');
}
// Chrome 錄的 webm 沒寫總長度，播放器會顯示無限長、跳不到指定時間：先跳到很後面逼它算出長度再跳回來
function fixDuration(a) {
  a.addEventListener('loadedmetadata', function f() {
    a.removeEventListener('loadedmetadata', f);
    if (a.duration !== Infinity && !isNaN(a.duration)) return;
    const back = () => { a.removeEventListener('durationchange', back); a.currentTime = 0; };
    a.addEventListener('durationchange', back);
    a.currentTime = 1e101;
  });
}
function setTab(t) {
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === t);
  for (const x of ['rp', 'tr', 'au']) $('tab-' + x).classList.toggle('hide', x !== t);
}
document.querySelector('.tabs').onclick = e => { const b = e.target.closest('button'); if (b) { if (editing) toggleEdit(); setTab(b.dataset.tab); } };

function renderTranscript() {
  const tr = curM.transcript || '';
  $('trView').innerHTML = tr ? tr.split('\n').map(l => {
    const x = l.match(LINE_RE);
    return x ? `<div class="tr-line"><span class="ts" data-t="${x[1]}">${x[1]}</span><span class="who">${esc(x[2])}：</span>${esc(x[3])}</div>` : `<div class="tr-line">${esc(l)}</div>`;
  }).join('') : '<div class="empty">還沒有逐字稿</div>';
  const sp = curM.speakers?.length ? curM.speakers : speakersOf(tr);
  $('spkCard').classList.toggle('hide', !sp.length);
  $('spkList').innerHTML = sp.map((s, i) => `<div class="spk"><span>${esc(s)}</span><input type="text" data-i="${i}" placeholder="改成…（不改就空白）"></div>`).join('');
}
$('trView').onclick = e => {
  const t = e.target.closest('.ts'); if (!t) return;
  const sec = t.dataset.t.split(':').reduce((a, v) => a * 60 + (+v), 0);
  setTab('au'); $('player').currentTime = sec; $('player').play().catch(() => { });
};
$('spkApply').onclick = async () => {
  const sp = curM.speakers?.length ? curM.speakers : speakersOf(curM.transcript || '');
  const pairs = [...$('spkList').querySelectorAll('input')].map(i => [sp[+i.dataset.i], i.value.trim()]).filter(p => p[1] && p[1] !== p[0]);
  if (!pairs.length) return toast('沒有要改的名字');
  // 長的名字先換，避免「發言人A」換到「發言人AB」的一部分
  pairs.sort((a, b) => b[0].length - a[0].length);
  // 先換成暫時記號再換成新名字，避免 A→B、B→A 互換時打架
  // 逐字稿只換每行開頭的名字；會議記錄只換「發言人A」這種代號（換真名字會連內容一起換到）
  const map = new Map(pairs);
  const tr = curM.transcript.split('\n').map(l => {
    const x = l.match(LINE_RE); if (!x || !map.has(x[2].trim())) return l;
    return `[${x[1]}] ${map.get(x[2].trim())}：${x[3]}`;
  }).join('\n');
  const gp = pairs.filter(([a]) => /^發言人/.test(a));
  const swap = (t, enc) => { gp.forEach(([a], k) => { t = t.split(enc(a)).join(`\u0001${k}\u0001`); }); gp.forEach(([, b], k) => { t = t.split(`\u0001${k}\u0001`).join(enc(b)); }); return t; };
  const html = swap(curM.reportHtml || '', esc);
  curM.transcript = tr; curM.reportHtml = html;
  curM.speakers = sp.map(s => (pairs.find(p => p[0] === s) || [, s])[1]);
  if (curM.report) {
    const fix = v => typeof v === 'string' ? swap(v, x => x) : Array.isArray(v) ? v.map(fix) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)])) : v;
    curM.report = fix(curM.report);
  }
  await putMeeting(curM);
  $('report').innerHTML = curM.reportHtml;
  renderTranscript();
  toast('名字改好了');
};

function toggleEdit() {
  editing = !editing;
  $('report').contentEditable = editing ? 'true' : 'false';
  $('report').classList.toggle('editing', editing);
  $('editBtn').textContent = editing ? '✅ 改好了' : '✏️ 修改';
  if (editing) { $('report').focus(); toast('直接點文字修改，改完按「✅ 改好了」'); }
  else saveEdit();
}
let saveT = null;
async function saveEdit() {
  clearTimeout(saveT);
  if (!curM) return;
  curM.reportHtml = $('report').innerHTML;
  await putMeeting(curM);
}
$('editBtn').onclick = toggleEdit;
$('report').addEventListener('input', () => { clearTimeout(saveT); saveT = setTimeout(saveEdit, 1500); });

$('redoBtn').onclick = async () => {
  if (!confirm('用逐字稿重新整理一次會議記錄？（你手動改過的地方會不見）\n\n要換會議種類的話，先在下面選。')) return;
  const eng = confirm('這場是「工程會議」嗎？\n\n確定＝工程會議（有工項進度）\n取消＝一般會議');
  curM.type = eng ? 'eng' : 'gen'; await putMeeting(curM);
  processMeeting(curM.id, true);
};
$('renameBtn').onclick = async () => {
  const t = prompt('會議名稱', curM.title || ''); if (t == null) return;
  curM.title = t.trim(); await putMeeting(curM); $('hTitle').textContent = curM.title || '會議記錄'; toast('改好了');
};
$('delBtn').onclick = async () => {
  if (!confirm(`確定刪除「${curM.title || '這場會議'}」？\n錄音、逐字稿、會議記錄都會一起刪掉，刪了救不回來。`)) return;
  await delMeeting(curM.id); curM = null; toast('刪掉了'); show('home');
};
const fileBase = () => `${(curM.title || '會議記錄').replace(/[\\/:*?"<>|]/g, '')}_${fmtDate(curM.created).replace(/\//g, '')}`;
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
$('dlAudio').onclick = () => {
  const ext = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/mp3': 'mp3', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' }[baseMime(curM.mime)] || (curM.fileName?.split('.').pop()) || 'webm';
  download(curM.audio, `${fileBase()}_錄音.${ext}`);
};

// ---------- 傳 LINE（純文字） ----------
function reportText(el) {
  const out = [];
  const walk = n => {
    for (const c of n.children) {
      const tag = c.tagName;
      if (tag === 'H1') out.push(`【${c.innerText.trim()}】`);
      else if (tag === 'H2') out.push('', `■ ${c.innerText.trim()}`);
      else if (tag === 'TABLE') {
        const rows = [...c.rows];
        const head = rows[0] && rows[0].cells[0]?.tagName === 'TH' && rows[0].cells.length > 1 && [...rows[0].cells].every(x => x.tagName === 'TH');
        if (head) rows.slice(1).forEach(r => {
          const v = [...r.cells].map(x => x.innerText.trim());
          out.push(v.length === 4 ? `${v[0]}. ${v[1]}${v[2] ? `（${v[2]}` : ''}${v[3] ? `${v[2] ? '，' : '（'}${v[3]}前` : ''}${v[2] || v[3] ? '）' : ''}` : '・' + v.filter(Boolean).join('：'));
        });
        else rows.forEach(r => { const v = [...r.cells].map(x => x.innerText.trim()); if (v[1]) out.push(`${v[0]}：${v[1]}`); });
      } else if (tag === 'UL' || tag === 'OL') [...c.children].forEach(li => out.push('・' + li.innerText.trim()));
      else if (c.innerText.trim()) out.push(c.innerText.trim());
    }
  };
  walk(el);
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
$('lineBtn').onclick = async () => {
  if (editing) toggleEdit();
  const t = reportText($('report'));
  if (navigator.share && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try { await navigator.share({ text: t }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(t); toast('已複製，到 LINE 貼上就好'); }
  catch { prompt('自動複製失敗，請全選複製：', t); }
};
$('copyTr').onclick = async () => {
  try { await navigator.clipboard.writeText(curM.transcript || ''); toast('逐字稿已複製'); } catch { toast('複製失敗'); }
};

// ---------- PDF（用瀏覽器列印 → 另存 PDF） ----------
$('pdfBtn').onclick = () => {
  if (editing) toggleEdit();
  $('printArea').innerHTML = `<div id="report">${$('report').innerHTML}</div>`;
  const old = document.title; document.title = fileBase();
  toast('列印畫面出來後，「印表機」選「另存為 PDF」再按儲存', 5000);
  printOldTitle = old;
  setTimeout(() => window.print(), 300);
};
let printOldTitle = null;
window.addEventListener('afterprint', () => { $('printArea').innerHTML = ''; if (printOldTitle != null) { document.title = printOldTitle; printOldTitle = null; } });

// ---------- Word（.docx） ----------
let docxP = null;
function loadDocx() {
  return docxP ||= new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/docx@9.5.1/dist/index.iife.js';
    s.onload = () => window.docx ? ok(window.docx) : no(new Error('Word 元件載入失敗'));
    s.onerror = () => { docxP = null; no(new Error('Word 元件載入失敗，請確認有網路')); };
    document.head.appendChild(s);
  });
}
const FONT = { ascii: 'Times New Roman', eastAsia: '標楷體', hAnsi: 'Times New Roman' };
function runsOf(D, el, base = {}) {
  const runs = [];
  const walk = (n, st) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { if (c.textContent) runs.push(new D.TextRun({ text: c.textContent.replace(/\s+/g, ' '), font: FONT, size: 24, ...st })); }
      else if (c.nodeName === 'BR') runs.push(new D.TextRun({ break: 1 }));
      else walk(c, { ...st, ...(/^(B|STRONG|TH)$/.test(c.nodeName) ? { bold: true } : {}) });
    }
  };
  walk(el, base);
  return runs.length ? runs : [new D.TextRun({ text: '', font: FONT })];
}
function blocksFromHtml(D, root) {
  const out = [], P = (el, opt = {}) => new D.Paragraph({ children: runsOf(D, el, opt.run), spacing: { after: 80, line: 360 }, ...opt.p });
  for (const c of root.children) {
    const tag = c.tagName;
    if (tag === 'H1') out.push(new D.Paragraph({ alignment: D.AlignmentType.CENTER, spacing: { after: 60 }, children: runsOf(D, c, { bold: true, size: 36 }) }));
    else if (tag === 'H2') out.push(new D.Paragraph({ spacing: { before: 240, after: 80 }, children: runsOf(D, c, { bold: true, size: 28 }) }));
    else if (tag === 'P' && c.classList.contains('co')) out.push(P(c, { p: { alignment: D.AlignmentType.CENTER }, run: { size: 26 } }));
    else if (tag === 'TABLE') {
      const rows = [...c.rows];
      const cols = Math.max(...rows.map(r => r.cells.length));
      out.push(new D.Table({
        width: { size: 100, type: D.WidthType.PERCENTAGE },
        rows: rows.map(r => new D.TableRow({
          cantSplit: true,
          children: [...r.cells].map((cell, i, arr) => new D.TableCell({
            columnSpan: i === arr.length - 1 ? cols - arr.length + 1 : 1,
            shading: cell.tagName === 'TH' ? { fill: 'F1EFE9', type: D.ShadingType.CLEAR, color: 'auto' } : undefined,
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            children: [new D.Paragraph({ children: runsOf(D, cell, cell.tagName === 'TH' ? { bold: true } : {}) })]
          }))
        }))
      }));
      out.push(new D.Paragraph({ children: [] }));
    } else if (tag === 'UL' || tag === 'OL') [...c.children].forEach((li, i) => out.push(new D.Paragraph({ indent: { left: 400 }, children: [new D.TextRun({ text: tag === 'OL' ? `${i + 1}. ` : '・', font: FONT, size: 24 }), ...runsOf(D, li)] })));
    else if (tag === 'DIV') out.push(...blocksFromHtml(D, c));
    else out.push(P(c));
  }
  return out;
}
async function saveDocx(children, name) {
  const D = await loadDocx();
  const doc = new D.Document({
    styles: { default: { document: { run: { font: FONT, size: 24 } } } },
    sections: [{ properties: { page: { margin: { top: 1000, bottom: 1000, left: 1100, right: 1100 } } }, children: children(D) }]
  });
  download(await D.Packer.toBlob(doc), name);
}
$('wordBtn').onclick = async () => {
  if (editing) toggleEdit();
  try { toast('Word 製作中…'); await saveDocx(D => blocksFromHtml(D, $('report')), fileBase() + '.docx'); }
  catch (e) { alert(e.message); }
};
$('wordTr').onclick = async () => {
  try {
    toast('Word 製作中…');
    await saveDocx(D => [
      new D.Paragraph({ alignment: D.AlignmentType.CENTER, children: [new D.TextRun({ text: (curM.title || '會議') + ' 逐字稿', bold: true, size: 32, font: FONT })] }),
      new D.Paragraph({ alignment: D.AlignmentType.CENTER, spacing: { after: 200 }, children: [new D.TextRun({ text: `${fmtDate(curM.created)} ${fmtTime(curM.created)}・${fmtDur(curM.duration || 0)}`, size: 22, font: FONT })] }),
      ...(curM.transcript || '').split('\n').map(l => new D.Paragraph({ spacing: { after: 60 }, children: [new D.TextRun({ text: l, font: FONT, size: 24 })] }))
    ], fileBase() + '_逐字稿.docx');
  } catch (e) { alert(e.message); }
};

// ---------- 設定 ----------
async function loadSettings() {
  $('keyIn').value = cfg.key; $('coIn').value = cfg.co; $('placeIn').value = cfg.place;
  const sh = !localStorage.getItem('mr_key') && sharedKey();
  $('keyMsg').textContent = !cfg.key ? '' : sh?.key ? `已自動帶入「${sh.from}」存的金鑰，不用再填（整理時如果說金鑰不對，再貼一組新的）` : `已設定${cfg.model ? '（使用 ' + cfg.model + '）' : ''}`;
  try {
    const e = await navigator.storage?.estimate?.();
    const ms = await allMeetings(); const sz = ms.reduce((a, m) => a + (m.audio?.size || 0), 0);
    $('usage').textContent = `存了 ${ms.length} 場會議，錄音共 ${(sz / 1048576).toFixed(1)} MB` + (e?.quota ? `；這個瀏覽器還能用約 ${((e.quota - e.usage) / 1073741824).toFixed(1)} GB` : '');
  } catch { }
}
// 從其他程式的設定檔（例如照片分類的 設定.json）讀出金鑰
$('keyFileBtn').onclick = () => $('keyFile').click();
$('keyFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let k = ''; const t = f.size < 1e6 ? await f.text() : '';
  try {
    const j = JSON.parse(t), n = Object.keys(j).find(n => /gemini.*key|api.?key/i.test(n) && typeof j[n] === 'string' && j[n].trim());
    if (n) k = j[n].trim();
  } catch { k = /^[\w.\-]{20,200}$/.test(t.trim()) ? t.trim() : ''; }
  if (!k) return ($('keyMsg').innerHTML = '<span class="err">這個檔案裡沒有找到金鑰</span>');
  $('keyIn').value = k; $('keySave').click();
};
$('keyShow').onclick = () => { const i = $('keyIn'); i.type = i.type === 'password' ? 'text' : 'password'; };
$('keySave').onclick = async () => {
  const k = $('keyIn').value.trim().replace(/\s+/g, '');
  if (!k) return ($('keyMsg').textContent = '請先貼上金鑰');
  const oldK = localStorage.getItem('mr_key'), oldM = cfg.model;
  cfg.key = k; cfg.model = '';
  $('keyMsg').textContent = '測試中…';
  try {
    const m = await pickModel(true);
    if (!localStorage.getItem('mv.gkey')) localStorage.setItem('mv.gkey', k); // 測試成功才分享給 SONOVIA
    $('keyMsg').innerHTML = `<b style="color:var(--ok)">✓ 金鑰可以用（使用 ${esc(m)}）</b>`;
    toast('設定好了，可以開始錄音');
  } catch (e) {
    if (oldK == null) localStorage.removeItem('mr_key'); else localStorage.setItem('mr_key', oldK);
    cfg.model = oldM;
    $('keyMsg').innerHTML = `<span class="err">${esc(e.message)}</span>`;
  }
};
$('coSave').onclick = () => { cfg.co = $('coIn').value.trim(); cfg.place = $('placeIn').value.trim(); toast('存好了'); };

// ---------- 開始 ----------
window.addEventListener('beforeunload', e => { if (rec || busyId) { e.preventDefault(); e.returnValue = ''; } });
$('ver').textContent = VERSION;
setType(cfg.type);
// 上次整理到一半關掉的，標回「沒整理好」
allMeetings().then(ms => Promise.all(ms.filter(m => m.status === 'busy').map(m => { m.status = 'error'; m.error = m.error || '整理到一半網頁被關掉了'; return putMeeting(m); }))).finally(() => show('home'));
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });
