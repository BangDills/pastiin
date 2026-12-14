/* Antarmuka Pastiin. Mode nyata: percakapan suara dengan agen ElevenLabs lewat mikrofon.
   Mode simulasi: alur skrip dengan tombol jawaban, dipakai jika belum tersambung. */
const STATUS = { menunggu: 'Menunggu', menelepon: 'Menelepon', terkonfirmasi: 'Terkonfirmasi', jadwal: 'Jadwal ulang', cek: 'Cek alamat', batal: 'Dibatalkan' };
const $ = (id) => document.getElementById(id);
const rp = (n) => 'Rp' + Number(n).toLocaleString('id-ID');
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

let orders = [], status = {}, current = null, live = null, Conversation = null, mode = 'sim';
let voiceOn = true, waveTimer = null, sdkError = '';
let sb = null, session = null; // login Supabase (hanya versi online)

async function api(path, opt) {
  opt = opt || {};
  const headers = { 'Content-Type': 'application/json' };
  if (sb) { const s = (await sb.auth.getSession()).data.session; if (s) headers.Authorization = 'Bearer ' + s.access_token; }
  const r = await fetch(path, { method: opt.method || 'GET', headers, body: opt.body ? JSON.stringify(opt.body) : undefined });
  let j = {};
  try { j = await r.json(); } catch (e) { /* kosong */ }
  if (r.status === 401 && sb) { session = null; renderLogin(j.error); }
  if (!r.ok) throw new Error(j.error || ('Kesalahan ' + r.status));
  return j;
}
function flash(msg) {
  const f = $('flash'); if (!f) return;
  f.textContent = msg; f.hidden = !msg;
  if (msg) setTimeout(() => { if (f.textContent === msg) f.hidden = true; }, 9000);
}

/* ---------- gelombang suara ---------- */
function buildWave(node) {
  const hs = [10, 22, 34, 18, 40, 26, 14, 36, 30, 20, 38, 16, 28, 42, 24, 12, 34, 22, 40, 18, 30, 14, 36, 26];
  hs.forEach((h, i) => { const s = document.createElement('span'); s.style.setProperty('--i', i); s.style.setProperty('--h', h); node.appendChild(s); });
}
function waveOn(on) { $('wave').classList.toggle('live', !!on); }
function pulse(text) {
  waveOn(true); clearTimeout(waveTimer);
  waveTimer = setTimeout(() => waveOn(false), Math.min(7000, Math.max(1500, text.length * 55)));
}

/* ---------- tampilan ---------- */
function renderStats() {
  ['terkonfirmasi', 'jadwal', 'cek', 'batal', 'menunggu'].forEach((k) => {
    const n = orders.filter((o) => o.status === k || (k === 'menunggu' && o.status === 'menelepon')).length;
    $('c-' + k).textContent = n;
  });
}
function renderOrders() {
  const box = $('orders'); box.textContent = '';
  orders.forEach((o) => {
    const d = el('div', 'resi' + (current && current.id === o.id ? ' on' : ''));
    const hd = el('div', 'hd');
    hd.appendChild(el('span', null, 'PESANAN #' + o.id));
    hd.appendChild(el('span', 'stamp st-' + (o.status === 'menelepon' ? 'jadwal' : o.status), STATUS[o.status] || o.status));
    d.appendChild(hd);
    d.appendChild(el('div', 'bar'));
    d.appendChild(el('div', 'nm', o.nama + ' · ' + o.produk));
    d.appendChild(el('div', 'ad', o.alamat + ', ' + o.kota));
    if (o.catatan) d.appendChild(el('div', 'ad', o.catatan));
    d.appendChild(el('div', 'cut'));
    const ft = el('div', 'ft');
    const left = el('span');
    left.appendChild(el('span', 'cod', 'COD'));
    left.appendChild(el('span', 'amt', rp(o.harga)));
    ft.appendChild(left);
    const acts = el('div', 'acts');
    const b = el('button', 'btn small', mode === 'live' ? 'Mulai telepon (mikrofon)' : 'Mulai telepon');
    b.type = 'button'; b.addEventListener('click', () => start(o));
    acts.appendChild(b);
    if (status.phoneConfigured && o.telepon) {
      const p = el('button', 'btn small plain', 'Telepon nomor pembeli');
      p.type = 'button'; p.addEventListener('click', () => phoneCall(o));
      acts.appendChild(p);
    }
    if (o.conversationId) {
      const t = el('button', 'btn small plain', 'Lihat transkrip');
      t.type = 'button'; t.addEventListener('click', () => showTranscript(o));
      acts.appendChild(t);
    }
    ft.appendChild(acts);
    d.appendChild(ft);
    if (o.status === 'menelepon') {
      const m = el('div', 'acts'); m.style.marginTop = '10px';
      m.appendChild(el('span', 'ad', 'Tandai hasil:'));
      [['terkonfirmasi', 'Terkonfirmasi'], ['jadwal', 'Jadwal ulang'], ['cek', 'Cek alamat'], ['batal', 'Batal']].forEach((p) => {
        const x = el('button', 'btn small plain', p[1]); x.type = 'button';
        x.addEventListener('click', async () => { try { await api('/api/orders/' + o.id + '/result', { method: 'POST', body: { status: p[0], source: 'manual' } }); await refresh(); } catch (e) { flash(e.message); } });
        m.appendChild(x);
      });
      d.appendChild(m);
    }
    box.appendChild(d);
  });
  renderStats();
}
async function refresh() { orders = await api('/api/orders'); renderOrders(); }

function renderBanner() {
  const b = $('banner'); b.textContent = '';
  const text = (t) => b.appendChild(document.createTextNode(t));
  if (status.hosted && session) {
    const who = el('p'); who.appendChild(document.createTextNode('Masuk sebagai ' + ((session.user && session.user.email) || 'seller') + '. '));
    const out = el('button', 'btn small plain', 'Keluar'); out.type = 'button';
    out.addEventListener('click', async () => { try { await sb.auth.signOut(); } catch (e) { /* abaikan */ } session = null; renderLogin('Kamu sudah keluar.'); });
    who.appendChild(out); b.appendChild(who);
    if (!status.keyConfigured || !status.agentId) { text('Agen suara belum diatur di server (ELEVENLABS_API_KEY dan ELEVENLABS_AGENT_ID). Sementara ini panggilan berjalan dalam mode simulasi.'); return; }
  }
  if (sdkError) { text(sdkError + ' Demo berjalan dalam mode simulasi.'); return; }
  if (!status.keyConfigured) {
    text('Belum tersambung ke ElevenLabs. Isi ELEVENLABS_API_KEY di file .env, lalu jalankan ulang server. Sementara ini demo berjalan dalam mode simulasi (suara browser, jawaban lewat tombol).');
  } else if (!status.agentId) {
    text('API key terdeteksi. Buat agen suara di akun ElevenLabs kamu (cukup sekali). ');
    const b2 = el('button', 'btn small', 'Buat agen sekarang'); b2.type = 'button';
    b2.addEventListener('click', async () => {
      b2.disabled = true; b2.textContent = 'Membuat agen...';
      try { const r = await api('/api/setup', { method: 'POST', body: {} }); flash('Agen dibuat.' + (r.note ? ' ' + r.note : '')); await init(); }
      catch (e) { b2.disabled = false; b2.textContent = 'Buat agen sekarang'; flash(e.message); }
    });
    b.appendChild(b2);
  } else {
    text('Tersambung ke ElevenLabs Agents. Tekan Mulai telepon, izinkan mikrofon, lalu bicaralah sebagai pembeli. Setiap percakapan memakai kredit ElevenLabs kamu.');
  }
}

/* ---------- panel telepon ---------- */
function resetPanel(o, intro) {
  $('callee').textContent = o ? o.nama : 'Belum ada panggilan';
  const call = $('call'); call.textContent = '';
  if (intro) call.appendChild(el('p', 'empty', intro));
  $('ctl').textContent = '';
  return call;
}
function bubble(chat, cls, who, text) {
  const b = el('div', 'bub ' + cls); b.appendChild(el('small', null, who)); b.appendChild(document.createTextNode(text));
  chat.appendChild(b); chat.scrollTop = chat.scrollHeight;
}
function verdict(res, o) { res.className = 'verdict'; res.textContent = 'Hasil: ' + (STATUS[o.status] || o.status) + ' untuk pesanan #' + o.id + (o.catatan ? ' (' + o.catatan + ')' : ''); }

/* ---------- mode nyata ---------- */
async function startLive(o) {
  if (live) { try { await live.endSession(); } catch (e) { /* sudah putus */ } live = null; }
  current = o;
  const call = resetPanel(o);
  const chat = el('div', 'chat'); const res = el('div');
  call.appendChild(chat); call.appendChild(res);
  bubble(chat, 'a', 'Sistem', 'Menghubungkan. Izinkan mikrofon jika browser meminta.');
  let lines = [], gotResult = false;
  try {
    const s = await api('/api/orders/' + o.id + '/session');
    live = await Conversation.startSession({
      signedUrl: s.signedUrl,
      dynamicVariables: s.dynamicVariables,
      clientTools: {
        catat_hasil: async (p) => {
          try {
            const upd = await api('/api/orders/' + o.id + '/result', { method: 'POST', body: { status: p.status, alasan: p.alasan, alamat_baru: p.alamat_baru, jadwal_ulang: p.jadwal_ulang, source: 'agen' } });
            gotResult = true; verdict(res, upd); await refresh();
            return 'Hasil tercatat.';
          } catch (e) { return 'Gagal mencatat hasil: ' + e.message; }
        }
      },
      onConnect: () => bubble(chat, 'a', 'Sistem', 'Tersambung. Silakan bicara.'),
      onMessage: (m) => {
        const role = (m && (m.source || m.role)) || '';
        const text = m && (m.message || m.text);
        if (!text) return;
        const isAgent = role === 'ai' || role === 'agent';
        bubble(chat, isAgent ? 'a' : 'b', isAgent ? 'Agen' : 'Kamu (pembeli)', text);
        lines.push({ role: isAgent ? 'agent' : 'user', message: text });
      },
      onModeChange: (m) => waveOn(m && m.mode === 'speaking'),
      onError: (e) => bubble(chat, 'a', 'Sistem', 'Kesalahan: ' + (typeof e === 'string' ? e : (e && e.message) || 'tidak diketahui')),
      onDisconnect: async () => {
        waveOn(false); live = null; $('ctl').textContent = '';
        bubble(chat, 'a', 'Sistem', gotResult ? 'Panggilan selesai.' : 'Panggilan selesai tanpa hasil tercatat.');
        try { await api('/api/orders/' + o.id + '/transcript', { method: 'POST', body: { lines } }); await refresh(); } catch (e) { /* abaikan */ }
      }
    });
    const end = el('button', 'btn small plain', 'Akhiri panggilan'); end.type = 'button';
    end.addEventListener('click', async () => { try { await live.endSession(); } catch (e) { /* sudah putus */ } });
    $('ctl').appendChild(end);
    await refresh();
  } catch (e) {
    bubble(chat, 'a', 'Sistem', 'Gagal memulai: ' + e.message);
    live = null; await refresh();
  }
}

async function phoneCall(o) {
  if (!window.confirm('Ini akan menelepon ' + o.telepon + ' sungguhan lewat ElevenLabs dan memakai kredit. Lanjutkan?')) return;
  try {
    await api('/api/orders/' + o.id + '/phone-call', { method: 'POST', body: { to_number: o.telepon, konfirmasi: true } });
    flash('Telepon dimulai. Tandai hasilnya setelah membaca transkrip.'); await refresh();
  } catch (e) { flash(e.message); }
}
async function showTranscript(o) {
  const call = resetPanel(o); const chat = el('div', 'chat'); call.appendChild(chat);
  try {
    const r = await api('/api/orders/' + o.id + '/conversation');
    if (!r.lines.length) bubble(chat, 'a', 'Sistem', 'Transkrip belum tersedia' + (r.status ? ' (status: ' + r.status + ')' : '') + '.');
    r.lines.forEach((l) => bubble(chat, l.role === 'user' ? 'b' : 'a', l.role === 'user' ? 'Pembeli' : 'Agen', l.message));
  } catch (e) { bubble(chat, 'a', 'Sistem', e.message); }
}

/* ---------- mode simulasi ---------- */
function speak(t) {
  pulse(t);
  if (!voiceOn || !('speechSynthesis' in window)) return;
  try { window.speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'id-ID'; window.speechSynthesis.speak(u); } catch (e) { /* ditolak */ }
}
function steps(o) {
  const nama = 'Kak ' + o.nama.split(' ')[0], toko = o.toko || 'toko kami';
  return {
    mulai: { say: 'Halo, selamat siang ' + nama + '. Saya asisten AI dari ' + toko + '. Kakak tadi memesan ' + o.produk + ' seharga ' + rp(o.harga) + ', dengan bayar di tempat. Apakah benar?', opts: [['Ya, benar', 'alamat'], ['Saya tidak merasa pesan', 'salah'], ['Tolong batalkan saja', 'batal']] },
    alamat: { say: 'Baik, terima kasih. Barang akan dikirim ke ' + o.alamat + ', ' + o.kota + '. Apakah alamatnya sudah benar?', opts: [['Sudah benar', 'siap'], ['Alamat salah', 'ubah']] },
    ubah: { say: 'Baik, saya catat alamatnya perlu diperbaiki. Tim kami akan menghubungi Kakak lewat WhatsApp sebelum barang dikirim. Terima kasih, ' + nama + '.', end: { status: 'cek', alasan: 'Alamat dinyatakan salah oleh pembeli' } },
    siap: { say: 'Siap. Kurir akan datang dalam 1 sampai 3 hari. Mohon siapkan uang pas ' + rp(o.harga) + '. Besok Kakak ada di rumah?', opts: [['Ya, ada', 'selesai'], ['Besok tidak ada', 'jadwal']] },
    jadwal: { say: 'Baik. Kakak lebih nyaman diantar kapan?', opts: [['Lusa', 'jadwalOk'], ['Akhir pekan', 'jadwalOk']] },
    jadwalOk: { say: 'Siap, pengiriman saya jadwalkan ulang. Terima kasih, ' + nama + '.', end: { status: 'jadwal', jadwal_ulang: 'sesuai permintaan pembeli' } },
    selesai: { say: 'Terima kasih, ' + nama + '. Pesanan dikonfirmasi dan segera kami kirim.', end: { status: 'terkonfirmasi' } },
    salah: { say: 'Mohon maaf mengganggu, ' + nama + '. Pesanan ini kami tahan dan kami periksa lagi. Terima kasih.', end: { status: 'batal', alasan: 'Pembeli tidak merasa memesan' } },
    batal: { say: 'Baik, pesanan dibatalkan. Terima kasih sudah menjawab, ' + nama + '.', end: { status: 'batal', alasan: 'Dibatalkan oleh pembeli' } }
  };
}
function startSim(o) {
  current = o;
  const call = resetPanel(o);
  const chat = el('div', 'chat'), choices = el('div', 'choices'), res = el('div');
  call.appendChild(chat); call.appendChild(choices); call.appendChild(res);
  const S = steps(o);
  function go(key) {
    const s = S[key];
    bubble(chat, 'a', 'Agen', s.say); speak(s.say); choices.textContent = '';
    if (s.end) {
      api('/api/orders/' + o.id + '/result', { method: 'POST', body: Object.assign({ source: 'simulasi' }, s.end) })
        .then((upd) => { verdict(res, upd); return refresh(); }).catch((e) => flash(e.message));
      return;
    }
    s.opts.forEach((p) => {
      const btn = el('button', null, p[0]); btn.type = 'button';
      btn.addEventListener('click', () => { bubble(chat, 'b', 'Pembeli', p[0]); go(p[1]); });
      choices.appendChild(btn);
    });
  }
  renderOrders(); go('mulai');
}

function start(o) { return mode === 'live' ? startLive(o) : startSim(o); }

/* ---------- login (versi online) ---------- */
function renderLogin(msg) {
  const b = $('banner'); b.textContent = '';
  b.appendChild(el('p', null, msg || 'Masuk untuk melihat dan mengelola pesanan tokomu. Kami kirim link masuk ke email kamu, tanpa kata sandi.'));
  const f = el('form'); f.style.display = 'flex'; f.style.gap = '8px'; f.style.flexWrap = 'wrap';
  const inp = el('input'); inp.type = 'email'; inp.required = true; inp.placeholder = 'email@toko.com'; inp.autocomplete = 'email';
  inp.setAttribute('aria-label', 'Email'); inp.style.flex = '1 1 200px';
  const btn = el('button', 'btn small', 'Kirim link masuk'); btn.type = 'submit';
  f.appendChild(inp); f.appendChild(btn); b.appendChild(f);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); btn.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email: inp.value.trim(), options: { emailRedirectTo: location.origin + location.pathname } });
    btn.disabled = false;
    if (error) flash('Gagal mengirim link: ' + error.message);
    else { b.textContent = ''; b.appendChild(el('p', null, 'Link masuk sudah dikirim ke ' + inp.value.trim() + '. Buka email itu di HP ini, lalu tekan link-nya.')); }
  });
  orders = []; renderOrders(); setAuthUi(false);
}
function setAuthUi(inside) {
  const reset = $('reset'); if (reset) reset.hidden = !!status.hosted;
}
async function ensureLogin() {
  if (!status.hosted) return true;
  if (!sb) {
    try {
      if (!window.supabase) {
        await new Promise((ok, no) => { const t = document.createElement('script'); t.src = '/vendor/supabase-2.120.0.js'; t.onload = ok; t.onerror = no; document.head.appendChild(t); });
      }
      const { createClient } = window.supabase;
      sb = createClient(status.supabaseUrl, status.supabaseKey, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'implicit' } });
      sb.auth.onAuthStateChange((ev, s) => { const had = !!session; session = s; if (!!s !== had) init(); });
    } catch (e) { flash('Modul login gagal dimuat dari internet.'); return false; }
  }
  session = (await sb.auth.getSession()).data.session;
  if (!session) { renderLogin(); return false; }
  setAuthUi(true);
  return true;
}

/* ---------- inisialisasi ---------- */
async function init() {
  try { status = await api('/api/status'); } catch (e) { status = {}; flash('Tidak bisa menghubungi server: ' + e.message); }
  if (!(await ensureLogin())) return;
  if (status.keyConfigured && status.agentId && !Conversation) {
    try { Conversation = (await import('https://cdn.jsdelivr.net/npm/@elevenlabs/client/+esm')).Conversation; }
    catch (e) { sdkError = 'SDK ElevenLabs gagal dimuat dari internet.'; }
  }
  mode = (status.keyConfigured && status.agentId && Conversation) ? 'live' : 'sim';
  renderBanner();
  try { orders = await api('/api/orders'); } catch (e) { orders = []; }
  renderOrders();
}

buildWave($('wave-hero')); buildWave($('wave'));
$('voice').addEventListener('change', (e) => { voiceOn = e.target.checked; if (!voiceOn && 'speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (x) { /* abaikan */ } } });
$('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/orders', { method: 'POST', body: { toko: $('f-toko').value, nama: $('f-nama').value, produk: $('f-produk').value, harga: Number($('f-harga').value), alamat: $('f-alamat').value, kota: $('f-kota').value, telepon: $('f-telepon').value } });
    ['f-nama', 'f-produk', 'f-harga', 'f-alamat', 'f-kota', 'f-telepon'].forEach((id) => { $(id).value = ''; });
    await refresh();
  } catch (err) { flash(err.message); }
});
$('reset').addEventListener('click', async () => {
  try { await api('/api/orders/reset', { method: 'POST', body: {} }); current = null; resetPanel(null, 'Pilih pesanan di kiri, lalu tekan Mulai telepon.'); await refresh(); } catch (err) { flash(err.message); }
});
/* ---------- impor CSV ---------- */
const FIELD_LABEL = { id: 'No. pesanan', nama: 'Nama pembeli', telepon: 'Nomor HP/WA', produk: 'Produk', harga: 'Total bayar', alamat: 'Alamat', kota: 'Kota' };
let impCsv = '', impMap = {};
function readFile(f) { return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('File tidak bisa dibaca')); r.readAsText(f); }); }
function renderMapping(headers, mapping) {
  const box = $('i-map'); box.textContent = '';
  Object.keys(FIELD_LABEL).forEach((f) => {
    const lab = document.createElement('label'); lab.textContent = FIELD_LABEL[f];
    const sel = document.createElement('select');
    [''].concat(headers).forEach((h) => { const o = document.createElement('option'); o.value = h; o.textContent = h || '(tidak ada)'; if (h === (mapping[f] || '')) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', () => { impMap[f] = sel.value; $('i-save').disabled = true; });
    lab.appendChild(sel); box.appendChild(lab);
  });
}
async function checkImport(save) {
  const r = await api('/api/orders/import', { method: 'POST', body: { csv: impCsv, mapping: impMap, toko: $('f-toko').value, simpan: save } });
  impMap = r.mapping; renderMapping(r.headers, r.mapping);
  const out = $('i-out'); out.hidden = false;
  const lines = [];
  if (r.missing.length) lines.push('Kolom belum dipilih: ' + r.missing.map((f) => FIELD_LABEL[f]).join(', ') + '. Pilih di atas lalu periksa lagi.');
  else lines.push((r.disimpan ? 'Tersimpan: ' : 'Siap disimpan: ') + r.siap + ' dari ' + r.total + ' baris.' + (r.duplikat ? ' ' + r.duplikat + ' duplikat dilewati.' : ''));
  r.galat.slice(0, 8).forEach((g) => lines.push('Baris ' + g.baris + ': ' + g.alasan));
  if (r.galat.length > 8) lines.push('...dan ' + (r.galat.length - 8) + ' baris lain bermasalah.');
  out.textContent = lines.join('\n'); out.style.whiteSpace = 'pre-line';
  $('i-save').disabled = r.disimpan || !!r.missing.length || !r.siap;
  if (r.disimpan) { impCsv = ''; await refresh(); }
}
$('imp').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { const f = $('i-file').files[0]; if (!f) return; if (f.size > 1900000) throw new Error('File terlalu besar (maksimal sekitar 2 MB)'); impCsv = await readFile(f); impMap = {}; await checkImport(false); } catch (err) { flash(err.message); }
});
$('i-save').addEventListener('click', async () => { try { await checkImport(true); } catch (err) { flash(err.message); } });
init();
