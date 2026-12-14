'use strict';
/*
 * Pastiin: server prototipe agen suara konfirmasi COD.
 * Tanpa dependensi (Node 18+). API key ElevenLabs hanya dibaca di sini dan tidak pernah dikirim ke browser.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { importOrders } = require('./lib/csv-import');
const { jsonStore, supabaseStore, supabaseAuth } = require('./lib/store');

const ROOT = __dirname;

function loadEnv(file) {
  try {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line) => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) return;
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    });
  } catch (e) { /* .env opsional */ }
}
loadEnv(path.join(ROOT, '.env'));

// Di Vercel, nilai yang tidak rahasia (alamat Supabase, kunci publishable, id agen) dibaca dari config/hosted.json
// supaya hanya ELEVENLABS_API_KEY yang perlu diisi di dashboard. Variabel lingkungan tetap menang.
if (process.env.VERCEL || process.env.PASTIIN_HOSTED === '1') {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'hosted.json'), 'utf8'));
    Object.keys(h).forEach((k) => { if (process.env[k] === undefined || process.env[k] === '') process.env[k] = String(h[k]); });
  } catch (e) { /* tidak ada konfigurasi online */ }
}

const CFG = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '127.0.0.1',
  apiKey: process.env.ELEVENLABS_API_KEY || '',
  base: (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/$/, ''),
  voiceId: process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb',
  ttsModel: process.env.ELEVENLABS_TTS_MODEL || 'eleven_flash_v2_5',
  llm: process.env.ELEVENLABS_LLM || '',
  phoneNumberId: process.env.ELEVENLABS_PHONE_NUMBER_ID || '',
  dataDir: process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/pastiin-data' : path.join(ROOT, 'data')),
  shop: process.env.SHOP_NAME || 'Toko Hijab Nusantara',
  agentId: process.env.ELEVENLABS_AGENT_ID || '',
  supabaseUrl: (process.env.SUPABASE_URL || '').replace(/\/$/, ''),
  supabaseKey: process.env.SUPABASE_PUBLISHABLE_KEY || ''
};
const HOSTED = !!(CFG.supabaseUrl && CFG.supabaseKey);

const STATUSES = ['menunggu', 'menelepon', 'terkonfirmasi', 'jadwal', 'cek', 'batal'];

/* ---------- penyimpanan ---------- */
fs.mkdirSync(CFG.dataDir, { recursive: true });
const F_CONFIG = path.join(CFG.dataDir, 'config.json');
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}
function seedOrders() {
  return [
    { id: 'A-1041', nama: 'Siti Rahma', produk: 'Hijab instan Bergo', harga: 89000, alamat: 'Jl. Melati No. 12, RT 03/RW 05, Cipete', kota: 'Jakarta Selatan', toko: CFG.shop, telepon: '', status: 'menunggu', catatan: '', log: [] },
    { id: 'A-1042', nama: 'Budi Santoso', produk: 'Hair tonic anti rontok', harga: 67500, alamat: 'Perumahan Griya Asri Blok C4, Sukun', kota: 'Malang', toko: CFG.shop, telepon: '', status: 'menunggu', catatan: '', log: [] },
    { id: 'A-1043', nama: 'Dewi Lestari', produk: 'Pembersih noda pakaian', harga: 45000, alamat: 'Jl. Kenanga No. 7, Sukajadi', kota: 'Bandung', toko: CFG.shop, telepon: '', status: 'menunggu', catatan: '', log: [] },
    { id: 'A-1044', nama: 'Rizky Pratama', produk: 'Tone up cream 30gr', harga: 112000, alamat: 'Jl. Pemuda Gg. 4 No. 21, Rawamangun', kota: 'Jakarta Timur', toko: CFG.shop, telepon: '', status: 'menunggu', catatan: '', log: [] }
  ];
}
let config = readJSON(F_CONFIG, {});
if (CFG.agentId) config = Object.assign({}, config, { agentId: CFG.agentId });
const saveConfig = () => writeJSON(F_CONFIG, config);

// Dengan Supabase: data di database dan wajib login. Tanpa Supabase: file JSON lokal, tanpa login.
const store = HOSTED ? supabaseStore(CFG.supabaseUrl, CFG.supabaseKey) : jsonStore(CFG.dataDir, seedOrders);
const verifyLogin = HOSTED ? supabaseAuth(CFG.supabaseUrl, CFG.supabaseKey) : null;
async function userCtx(req) {
  if (!HOSTED) return { userId: 'lokal', token: '' };
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return verifyLogin(m ? m[1].trim() : '');
}

/* ---------- pemanggilan ElevenLabs ---------- */
async function eleven(method, apiPath, body) {
  if (!CFG.apiKey) throw httpError(400, 'ELEVENLABS_API_KEY belum diisi di file .env');
  const res = await fetch(CFG.base + apiPath, {
    method,
    headers: { 'xi-api-key': CFG.apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* bukan JSON */ }
  if (!res.ok) {
    const err = httpError(502, 'ElevenLabs menolak permintaan (' + res.status + '): ' + text.slice(0, 400));
    err.upstreamStatus = res.status;
    throw err;
  }
  return json;
}
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/* ---------- konten agen ---------- */
const PLACEHOLDERS = { panggilan: 'Siti', produk: 'hijab instan', harga: 'Rp89.000', alamat: 'Jl. Melati No. 12', kota: 'Jakarta Selatan', toko: CFG.shop };

const FIRST_MESSAGE = 'Halo, selamat siang Kak {{panggilan}}. Saya asisten AI dari {{toko}}. Kakak tadi memesan {{produk}} seharga {{harga}} dengan bayar di tempat. Apakah benar?';

const SYSTEM_PROMPT = `Kamu adalah asisten AI dari toko online "{{toko}}". Tugasmu menelepon pembeli yang memilih bayar di tempat (COD) untuk memastikan pesanan sebelum barang dikirim.

Data pesanan:
- Panggilan pembeli: Kak {{panggilan}}
- Produk: {{produk}}
- Total bayar: {{harga}}
- Alamat: {{alamat}}, {{kota}}

Cara bicara:
- Bahasa Indonesia yang sopan, hangat, dan singkat. Satu hal per giliran bicara.
- Di awal panggilan kamu sudah memperkenalkan diri sebagai asisten AI. Jika ditanya apakah kamu manusia, jawab jujur bahwa kamu asisten AI.

Alur:
1. Pastikan pembeli memang memesan produk tersebut.
2. Bacakan alamat dan pastikan sudah benar. Jika salah, tanyakan alamat yang benar.
3. Ingatkan untuk menyiapkan uang pas sebesar {{harga}} dan tanyakan apakah ada orang di rumah dalam 1 sampai 3 hari ke depan. Jika tidak, tanyakan kapan paling nyaman.

Mencatat hasil:
Sebelum menutup panggilan, panggil tool catat_hasil sekali dengan status:
- "terkonfirmasi": pesanan benar, alamat benar, pembeli siap menerima.
- "jadwal": pembeli minta pengiriman di waktu lain. Isi jadwal_ulang.
- "cek": alamat salah atau kurang jelas. Isi alamat_baru jika pembeli menyebutkannya.
- "batal": pembeli tidak merasa memesan atau meminta pembatalan. Isi alasan.
Setelah tool selesai, ucapkan terima kasih singkat lalu akhiri panggilan.

Batasan:
- Jangan pernah meminta kode OTP, PIN, kata sandi, atau nomor kartu.
- Jangan menjanjikan diskon, ganti rugi, atau hal lain di luar data pesanan. Jika pembeli bertanya hal lain, katakan tim toko akan menghubungi lewat WhatsApp.
- Jika pembeli marah atau minta tidak ditelepon lagi, minta maaf, catat status "batal" dengan alasan, lalu akhiri panggilan.`;

const TOOL_CONFIG = {
  type: 'client',
  name: 'catat_hasil',
  description: 'Mencatat hasil konfirmasi pesanan. Panggil sekali sebelum mengakhiri panggilan.',
  expects_response: true,
  parameters: {
    type: 'object',
    required: ['status'],
    properties: {
      status: { type: 'string', description: 'Salah satu dari: terkonfirmasi, jadwal, cek, batal.' },
      alasan: { type: 'string', description: 'Alasan singkat jika dibatalkan atau ada masalah.' },
      alamat_baru: { type: 'string', description: 'Alamat yang benar jika pembeli menyebutkannya.' },
      jadwal_ulang: { type: 'string', description: 'Waktu pengiriman yang diminta pembeli.' }
    }
  }
};

function agentBody(toolId, withBuiltIns) {
  const prompt = { prompt: SYSTEM_PROMPT, tool_ids: [toolId] };
  if (CFG.llm) prompt.llm = CFG.llm;
  if (withBuiltIns) prompt.built_in_tools = { end_call: {} };
  return {
    name: 'Pastiin konfirmasi COD',
    conversation_config: {
      agent: {
        language: 'id',
        first_message: FIRST_MESSAGE,
        prompt,
        dynamic_variables: { dynamic_variable_placeholders: PLACEHOLDERS }
      },
      tts: { voice_id: CFG.voiceId, model_id: CFG.ttsModel }
    }
  };
}

async function setupAgent(force) {
  if (config.agentId && !force) return { agentId: config.agentId, reused: true };
  const tool = await eleven('POST', '/v1/convai/tools', { tool_config: TOOL_CONFIG });
  const toolId = tool && tool.id;
  if (!toolId) throw httpError(502, 'ElevenLabs tidak mengembalikan id tool.');
  let agent, note = '';
  try {
    agent = await eleven('POST', '/v1/convai/agents/create', agentBody(toolId, true));
  } catch (e) {
    if (e.upstreamStatus !== 422 && e.upstreamStatus !== 400) throw e;
    agent = await eleven('POST', '/v1/convai/agents/create', agentBody(toolId, false));
    note = 'Agen dibuat tanpa tool end_call otomatis. Aktifkan "End call" di dashboard ElevenLabs jika perlu.';
  }
  const agentId = agent && agent.agent_id;
  if (!agentId) throw httpError(502, 'ElevenLabs tidak mengembalikan agent_id.');
  config = { agentId, toolId, createdAt: new Date().toISOString() };
  saveConfig();
  return { agentId, reused: false, note };
}

/* ---------- pesanan ---------- */
const rp = (n) => 'Rp' + Number(n).toLocaleString('id-ID');
function dynamicVariables(o) {
  return {
    panggilan: String(o.nama).trim().split(/\s+/)[0],
    produk: o.produk, harga: rp(o.harga), alamat: o.alamat, kota: o.kota, toko: o.toko || CFG.shop
  };
}
const clean = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

function resultPatch(body) {
  const status = clean(body.status, 20);
  if (!['terkonfirmasi', 'jadwal', 'cek', 'batal', 'menunggu'].includes(status)) {
    throw httpError(400, 'Status tidak dikenal: ' + status);
  }
  const parts = [];
  if (body.alasan) parts.push('Alasan: ' + clean(body.alasan, 300));
  if (body.alamat_baru) parts.push('Alamat baru: ' + clean(body.alamat_baru, 300));
  if (body.jadwal_ulang) parts.push('Jadwal: ' + clean(body.jadwal_ulang, 200));
  return { status, catatan: parts.join(' | ') };
}

/* ---------- HTTP ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8' };

function send(res, status, data, type) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req, limit) {
  limit = limit || 100000;
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(httpError(413, 'Permintaan terlalu besar')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(httpError(400, 'JSON tidak valid')); }
    });
    req.on('error', reject);
  });
}

async function apiRoute(req, res, p, m, ctx) {
  if (p === '/api/setup' && m === 'POST') {
    if (HOSTED) throw httpError(403, 'Di versi online, agen diatur lewat ELEVENLABS_AGENT_ID di pengaturan hosting.');
    const body = await readBody(req);
    return send(res, 200, await setupAgent(!!body.force));
  }
  if (p === '/api/me' && m === 'GET') return send(res, 200, { userId: ctx.userId, email: ctx.email || '' });
  if (p === '/api/orders' && m === 'GET') return send(res, 200, await store.list(ctx));
  if (p === '/api/orders' && m === 'POST') {
    const b = await readBody(req);
    const harga = Number(b.harga);
    const o = {
      id: 'M-' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 36).toString(36).toUpperCase(),
      nama: clean(b.nama, 80), produk: clean(b.produk, 120), harga, alamat: clean(b.alamat, 200), kota: clean(b.kota, 60),
      toko: clean(b.toko, 80) || CFG.shop, telepon: clean(b.telepon, 20), status: 'menunggu', catatan: ''
    };
    if (!o.nama || !o.produk || !o.alamat || !o.kota || !(harga >= 1000)) throw httpError(400, 'Nama, produk, total (minimal 1000), alamat, dan kota wajib diisi');
    if (o.telepon && !/^\+\d{8,15}$/.test(o.telepon)) throw httpError(400, 'Nomor telepon harus berformat internasional, misalnya +628123456789');
    const [saved] = await store.add(ctx, [o]);
    return send(res, 201, saved);
  }
  if (p === '/api/orders/import' && m === 'POST') {
    const b = await readBody(req, 2000000);
    if (typeof b.csv !== 'string' || !b.csv.trim()) throw httpError(400, 'Isi file CSV kosong');
    const r = importOrders(b.csv, { mapping: b.mapping, existingIds: await store.ids(ctx) });
    const toko = clean(b.toko, 80) || CFG.shop;
    const simpan = b.simpan === true && !r.missing.length;
    if (simpan && r.orders.length) {
      await store.add(ctx, r.orders.map((o) => Object.assign(o, { toko, status: 'menunggu', catatan: '' })));
    }
    return send(res, 200, {
      headers: r.headers, mapping: r.mapping, missing: r.missing, total: r.total, siap: r.orders.length,
      duplikat: r.duplicates, galat: r.errors.slice(0, 50), contoh: r.orders.slice(0, 5), disimpan: simpan
    });
  }
  if (p === '/api/orders/reset' && m === 'POST') return send(res, 200, await store.reset(ctx));

  let mm;
  if ((mm = p.match(/^\/api\/orders\/([\w-]+)\/session$/)) && m === 'GET') {
    const o = await store.get(ctx, mm[1]);
    if (!config.agentId) throw httpError(409, 'Agen belum dibuat. Jalankan setup agen dulu.');
    const r = await eleven('GET', '/v1/convai/conversation/get-signed-url?agent_id=' + encodeURIComponent(config.agentId));
    if (!r || !r.signed_url) throw httpError(502, 'ElevenLabs tidak mengembalikan signed_url.');
    await store.update(ctx, o.id, { status: 'menelepon' });
    return send(res, 200, { signedUrl: r.signed_url, dynamicVariables: dynamicVariables(o) });
  }
  if ((mm = p.match(/^\/api\/orders\/([\w-]+)\/result$/)) && m === 'POST') {
    const b = await readBody(req);
    const patch = resultPatch(b);
    const source = clean(b.source, 20) || 'agen';
    return send(res, 200, await store.update(ctx, mm[1], patch, { source, status: patch.status, detail: patch.catatan ? { catatan: patch.catatan } : null }));
  }
  if ((mm = p.match(/^\/api\/orders\/([\w-]+)\/transcript$/)) && m === 'POST') {
    const o = await store.get(ctx, mm[1]);
    const b = await readBody(req);
    const patch = { transkrip: (Array.isArray(b.lines) ? b.lines : []).slice(0, 80).map((l) => ({ role: clean(l.role, 10), message: clean(l.message, 600) })) };
    if (o.status === 'menelepon') { patch.status = 'menunggu'; patch.catatan = 'Panggilan selesai tanpa hasil tercatat.'; }
    await store.update(ctx, o.id, patch);
    return send(res, 200, { ok: true });
  }
  if ((mm = p.match(/^\/api\/orders\/([\w-]+)\/phone-call$/)) && m === 'POST') {
    const o = await store.get(ctx, mm[1]);
    if (!CFG.phoneNumberId) throw httpError(409, 'ELEVENLABS_PHONE_NUMBER_ID belum diisi. Telepon nyata butuh nomor Twilio atau SIP yang sudah dihubungkan di ElevenLabs.');
    if (!config.agentId) throw httpError(409, 'Agen belum dibuat. Jalankan setup agen dulu.');
    const b = await readBody(req);
    const to = clean(b.to_number || o.telepon, 20);
    if (!/^\+\d{8,15}$/.test(to)) throw httpError(400, 'Nomor harus berformat internasional, misalnya +628123456789');
    if (b.konfirmasi !== true) throw httpError(400, 'Telepon nyata ke nomor pembeli memerlukan konfirmasi eksplisit.');
    const r = await eleven('POST', '/v1/convai/twilio/outbound-call', {
      agent_id: config.agentId,
      agent_phone_number_id: CFG.phoneNumberId,
      to_number: to,
      conversation_initiation_client_data: { dynamic_variables: dynamicVariables(o) }
    });
    const conversationId = (r && r.conversation_id) || '';
    await store.update(ctx, o.id, { status: 'menelepon', conversationId, catatan: 'Telepon nyata dimulai. Tool catat_hasil tidak berjalan di telepon, jadi tandai hasilnya setelah membaca transkrip.' });
    return send(res, 200, { ok: true, conversationId });
  }
  if ((mm = p.match(/^\/api\/orders\/([\w-]+)\/conversation$/)) && m === 'GET') {
    const o = await store.get(ctx, mm[1]);
    if (!o.conversationId) throw httpError(404, 'Pesanan ini belum punya percakapan telepon.');
    const r = await eleven('GET', '/v1/convai/conversations/' + encodeURIComponent(o.conversationId));
    const t = Array.isArray(r && r.transcript) ? r.transcript : [];
    return send(res, 200, { status: (r && r.status) || null, lines: t.map((l) => ({ role: clean(l.role, 10), message: clean(l.message, 600) })) });
  }
  throw httpError(404, 'Tidak ditemukan');
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/status' && m === 'GET') {
    return send(res, 200, {
      keyConfigured: !!CFG.apiKey, agentId: config.agentId || null, phoneConfigured: !!CFG.phoneNumberId, shop: CFG.shop,
      hosted: HOSTED, supabaseUrl: HOSTED ? CFG.supabaseUrl : null, supabaseKey: HOSTED ? CFG.supabaseKey : null
    });
  }
  if (p.startsWith('/api/')) return apiRoute(req, res, p, m, await userCtx(req));

  if (m !== 'GET') throw httpError(404, 'Tidak ditemukan');
  const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
  const file = path.join(ROOT, 'public', rel);
  if (!file.startsWith(path.join(ROOT, 'public') + path.sep)) throw httpError(403, 'Dilarang');
  let data;
  try { data = fs.readFileSync(file); } catch (e) { throw httpError(404, 'Tidak ditemukan'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(data);
}

function handler(req, res) {
  return route(req, res).catch((e) => {
    send(res, e.status || 500, { error: e.message || 'Kesalahan server' });
  });
}
const server = http.createServer(handler);

if (require.main === module) {
  const local = ['127.0.0.1', 'localhost', '::1'].includes(CFG.host);
  if (!local && !HOSTED && process.env.ALLOW_PUBLIC_DEMO !== '1') {
    console.error('Berhenti: server terbuka ke internet tanpa login. Isi SUPABASE_URL dan SUPABASE_PUBLISHABLE_KEY, atau set ALLOW_PUBLIC_DEMO=1 untuk demo tanpa data sungguhan.');
    process.exit(1);
  }
  server.listen(CFG.port, CFG.host, () => {
    console.log('Pastiin berjalan di http://' + (CFG.host === '127.0.0.1' ? 'localhost' : CFG.host) + ':' + CFG.port);
    if (!CFG.apiKey) console.log('Catatan: ELEVENLABS_API_KEY belum diisi. Mode simulasi tetap bisa dicoba.');
  });
}
module.exports = { server, handler, CFG, HOSTED };
