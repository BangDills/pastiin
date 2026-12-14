'use strict';
/*
 * Tes versi online: login dan database memakai Supabase tiruan.
 * Supabase tiruan meniru Row Level Security: setiap token hanya melihat baris miliknya.
 * Ini menguji logika Pastiin, bukan Supabase yang asli.
 */
const assert = require('assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const USERS = { 'tok-a': { id: 'aaaaaaaa-0000-0000-0000-000000000001', email: 'a@toko.id' }, 'tok-b': { id: 'bbbbbbbb-0000-0000-0000-000000000002', email: 'b@toko.id' } };
const KEY = 'sb_publishable_test';
const rows = []; const events = []; let authCalls = 0;

const mock = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    const out = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(o === undefined ? '' : JSON.stringify(o)); };
    if (req.headers.apikey !== KEY) return out(401, { message: 'no apikey' });
    const tok = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const u = USERS[tok];
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/auth/v1/user') { authCalls++; return u ? out(200, u) : out(401, { msg: 'invalid JWT' }); }
    if (!u) return out(401, { message: 'JWT invalid' });
    const mine = rows.filter((r) => r.seller_id === u.id);
    const idEq = (url.searchParams.get('id') || '').replace(/^eq\./, '');
    if (url.pathname === '/rest/v1/orders') {
      if (req.method === 'GET') return out(200, idEq ? mine.filter((r) => r.id === idEq) : mine);
      if (req.method === 'POST') {
        const list = JSON.parse(b);
        for (const r of list) {
          if (r.seller_id !== u.id) return out(403, { message: 'new row violates row-level security policy' });
          if (rows.some((x) => x.seller_id === r.seller_id && x.id === r.id)) return out(409, { code: '23505', message: 'duplicate key' });
        }
        list.forEach((r) => rows.push(Object.assign({ status: 'menunggu', catatan: '', kota: '', toko: '', conversation_id: null, transkrip: null }, r)));
        return out(201, list);
      }
      if (req.method === 'PATCH') {
        const hit = mine.filter((r) => r.id === idEq);
        hit.forEach((r) => Object.assign(r, JSON.parse(b)));
        return out(200, hit);
      }
    }
    if (url.pathname === '/rest/v1/order_events' && req.method === 'POST') {
      const e = JSON.parse(b);
      if (e.seller_id !== u.id) return out(403, { message: 'rls' });
      events.push(e); return out(201);
    }
    out(404, { message: 'nope' });
  });
});

async function main() {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const sbUrl = 'http://127.0.0.1:' + mock.address().port;
  const port = 30000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), HOST: '127.0.0.1', SUPABASE_URL: sbUrl, SUPABASE_PUBLISHABLE_KEY: KEY, ELEVENLABS_API_KEY: '', DATA_DIR: require('os').tmpdir() + '/pastiin-hosted-' + port }),
    stdio: ['ignore', 'pipe', 'inherit']
  });
  await new Promise((r) => child.stdout.once('data', r));
  const base = 'http://127.0.0.1:' + port;
  const call = async (method, p, body, tok) => {
    const h = { 'Content-Type': 'application/json' };
    if (tok) h.Authorization = 'Bearer ' + tok;
    const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
    return { status: r.status, json: j };
  };
  let n = 0; const ok = (name) => console.log('  ok ' + (++n) + ' ' + name);
  try {
    let r = await call('GET', '/api/status');
    assert.strictEqual(r.json.hosted, true); assert.strictEqual(r.json.supabaseUrl, sbUrl); assert.strictEqual(r.json.supabaseKey, KEY); ok('status memberi tahu browser cara login');

    r = await call('GET', '/api/orders');
    assert.strictEqual(r.status, 401); ok('tanpa login, pesanan tidak bisa dibaca');
    r = await call('GET', '/api/orders', null, 'tok-palsu');
    assert.strictEqual(r.status, 401); ok('token palsu ditolak');

    r = await call('POST', '/api/orders', { nama: 'Ani', produk: 'Tas', harga: 50000, alamat: 'Jl. A', kota: 'Solo', telepon: '+628111222333' }, 'tok-a');
    assert.strictEqual(r.status, 201); assert.ok(r.json.id.startsWith('M-')); ok('seller A menambah pesanan');
    const idA = r.json.id;

    const csv = 'No. Pesanan,Nama,No HP,Produk,Total,Alamat,Kota\nINV-1,Budi,081234567890,Sepatu,Rp120.000,Jl. B,Malang\nINV-2,Cici,081234567891,Topi,45000,Jl. C,Bogor\n';
    r = await call('POST', '/api/orders/import', { csv, simpan: true, toko: 'Toko A' }, 'tok-a');
    assert.strictEqual(r.json.disimpan, true); assert.strictEqual(r.json.siap, 2); ok('seller A mengimpor CSV ke database');
    r = await call('POST', '/api/orders/import', { csv, simpan: true }, 'tok-a');
    assert.strictEqual(r.json.siap, 0); assert.strictEqual(r.json.duplikat, 2); ok('impor ulang tidak menggandakan di database');

    r = await call('POST', '/api/orders/import', { csv, simpan: true, toko: 'Toko B' }, 'tok-b');
    assert.strictEqual(r.json.siap, 2); ok('seller B boleh memakai nomor pesanan yang sama');

    r = await call('GET', '/api/orders', null, 'tok-a');
    assert.strictEqual(r.json.length, 3); assert.ok(r.json.every((o) => o.toko !== 'Toko B')); ok('seller A hanya melihat pesanannya sendiri');
    r = await call('GET', '/api/orders', null, 'tok-b');
    assert.strictEqual(r.json.length, 2); assert.ok(!r.json.some((o) => o.id === idA)); ok('seller B tidak melihat pesanan seller A');

    r = await call('POST', '/api/orders/' + idA + '/result', { status: 'batal', alasan: 'tidak merasa pesan' }, 'tok-b');
    assert.strictEqual(r.status, 404); ok('seller B tidak bisa mengubah pesanan seller A');
    r = await call('POST', '/api/orders/INV-1/result', { status: 'jadwal', jadwal_ulang: 'Sabtu', source: 'manual' }, 'tok-a');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.json.status, 'jadwal'); assert.ok(r.json.catatan.includes('Sabtu'));
    assert.strictEqual(events.length, 1); assert.strictEqual(events[0].source, 'manual'); ok('hasil tercatat beserta riwayatnya');
    r = await call('GET', '/api/orders', null, 'tok-b');
    assert.ok(r.json.find((o) => o.id === 'INV-1').status === 'menunggu'); ok('pesanan seller B dengan nomor sama tidak ikut berubah');

    r = await call('POST', '/api/orders/INV-2/transcript', { lines: [{ role: 'agent', message: 'Halo' }] }, 'tok-a');
    assert.strictEqual(r.status, 200); ok('transkrip disimpan ke database');

    r = await call('POST', '/api/orders/reset', {}, 'tok-a');
    assert.strictEqual(r.status, 400); ok('reset demo dimatikan untuk data sungguhan');
    r = await call('POST', '/api/setup', {}, 'tok-a');
    assert.strictEqual(r.status, 403); ok('seller tidak bisa membuat agen baru dengan key pemilik');

    const before = authCalls;
    await call('GET', '/api/orders', null, 'tok-a'); await call('GET', '/api/orders', null, 'tok-a');
    assert.strictEqual(authCalls, before); ok('pemeriksaan login disimpan sebentar');

    r = await call('GET', '/');
    assert.strictEqual(r.status, 200); ok('halaman utama tetap terbuka tanpa login');
    console.log('SEMUA TES ONLINE LULUS (' + n + ')');
  } finally { child.kill(); mock.close(); }
}
main().then(() => process.exit(0)).catch((e) => { console.error('GAGAL:', e); process.exit(1); });
