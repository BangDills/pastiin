'use strict';
/* Tes otomatis memakai server ElevenLabs tiruan. Ini menguji logika Pastiin, bukan API ElevenLabs yang asli. */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pastiin-'));
const seen = [];

const mock = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    const body = b ? JSON.parse(b) : null;
    seen.push({ method: req.method, url: req.url, key: req.headers['xi-api-key'], body });
    const out = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers['xi-api-key'] !== 'test-key') return out(401, { detail: 'bad key' });
    if (req.method === 'POST' && req.url === '/v1/convai/tools') return out(200, { id: 'tool_mock' });
    if (req.method === 'POST' && req.url === '/v1/convai/agents/create') {
      if (process.env.MOCK_REJECT_BUILTIN === '1' && body.conversation_config.agent.prompt.built_in_tools) return out(422, { detail: 'built_in_tools invalid' });
      return out(200, { agent_id: 'agent_mock' });
    }
    if (req.method === 'GET' && req.url.startsWith('/v1/convai/conversation/get-signed-url')) return out(200, { signed_url: 'wss://mock.example/' + new URL(req.url, 'http://x').searchParams.get('agent_id') });
    if (req.method === 'POST' && req.url === '/v1/convai/twilio/outbound-call') return out(200, { success: true, conversation_id: 'conv_mock' });
    if (req.method === 'GET' && req.url === '/v1/convai/conversations/conv_mock') return out(200, { status: 'done', transcript: [{ role: 'agent', message: 'Halo' }, { role: 'user', message: 'Ya' }] });
    out(404, { detail: 'nope' });
  });
});

async function main() {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockPort = mock.address().port;
  Object.assign(process.env, {
    ELEVENLABS_API_KEY: 'test-key',
    ELEVENLABS_BASE_URL: 'http://127.0.0.1:' + mockPort,
    ELEVENLABS_PHONE_NUMBER_ID: 'phone_mock',
    DATA_DIR: tmp
  });
  const { server } = require('../server.js');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch (e) { j = t; }
    return { status: r.status, json: j, text: t };
  };
  let n = 0;
  const ok = (name) => console.log('  ok ' + (++n) + ' ' + name);

  let r = await call('GET', '/api/status');
  assert.strictEqual(r.json.keyConfigured, true); assert.strictEqual(r.json.agentId, null); ok('status sebelum setup');
  assert.ok(!r.text.includes('test-key')); ok('API key tidak bocor ke respons status');

  r = await call('GET', '/api/orders/A-1041/session');
  assert.strictEqual(r.status, 409); ok('sesi ditolak sebelum agen dibuat');

  r = await call('POST', '/api/setup', {});
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.agentId, 'agent_mock'); ok('setup membuat tool dan agen');
  const create = seen.find((s) => s.url === '/v1/convai/agents/create');
  assert.strictEqual(create.key, 'test-key');
  const cfg = create.body.conversation_config;
  assert.strictEqual(cfg.agent.language, 'id');
  assert.deepStrictEqual(cfg.agent.prompt.tool_ids, ['tool_mock']);
  assert.ok(cfg.agent.first_message.includes('{{panggilan}}') && cfg.agent.prompt.prompt.includes('{{alamat}}'));
  assert.strictEqual(cfg.tts.model_id, 'eleven_flash_v2_5'); ok('isi konfigurasi agen sesuai rencana');

  r = await call('POST', '/api/setup', {});
  assert.strictEqual(r.json.reused, true); ok('setup kedua memakai agen yang sama');

  r = await call('GET', '/api/orders/A-1041/session');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.signedUrl, 'wss://mock.example/agent_mock');
  assert.deepStrictEqual(r.json.dynamicVariables, { panggilan: 'Siti', produk: 'Hijab instan Bergo', harga: 'Rp89.000', alamat: 'Jl. Melati No. 12, RT 03/RW 05, Cipete', kota: 'Jakarta Selatan', toko: 'Toko Hijab Nusantara' });
  ok('sesi mengembalikan signed URL dan variabel dinamis');

  r = await call('POST', '/api/orders/A-1041/result', { status: 'jadwal', jadwal_ulang: 'akhir pekan' });
  assert.strictEqual(r.json.status, 'jadwal'); assert.ok(r.json.catatan.includes('akhir pekan')); ok('hasil dari agen dicatat');
  r = await call('POST', '/api/orders/A-1041/result', { status: 'hacked' });
  assert.strictEqual(r.status, 400); ok('status tidak valid ditolak');
  r = await call('POST', '/api/orders/NOPE/result', { status: 'batal' });
  assert.strictEqual(r.status, 404); ok('pesanan tidak dikenal ditolak');

  r = await call('POST', '/api/orders', { nama: 'Ani', produk: 'Tas', harga: 5, alamat: 'x', kota: 'y' });
  assert.strictEqual(r.status, 400); ok('pesanan dengan total terlalu kecil ditolak');
  r = await call('POST', '/api/orders', { nama: 'Ani Wulan', produk: 'Tas', harga: 50000, alamat: 'Jl. A 1', kota: 'Solo', telepon: '08123' });
  assert.strictEqual(r.status, 400); ok('nomor telepon non-internasional ditolak');
  r = await call('POST', '/api/orders', { nama: 'Ani Wulan', produk: 'Tas', harga: 50000, alamat: 'Jl. A 1', kota: 'Solo', telepon: '+628123456789' });
  assert.strictEqual(r.status, 201); const newId = r.json.id; ok('pesanan baru ditambahkan');

  r = await call('POST', '/api/orders/' + newId + '/phone-call', { to_number: '+628123456789' });
  assert.strictEqual(r.status, 400); ok('telepon nyata tanpa konfirmasi ditolak');
  r = await call('POST', '/api/orders/' + newId + '/phone-call', { to_number: '+628123456789', konfirmasi: true });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.conversationId, 'conv_mock');
  const oc = seen.find((s) => s.url === '/v1/convai/twilio/outbound-call');
  assert.strictEqual(oc.body.agent_phone_number_id, 'phone_mock');
  assert.strictEqual(oc.body.conversation_initiation_client_data.dynamic_variables.panggilan, 'Ani'); ok('telepon nyata mengirim permintaan yang benar');
  r = await call('GET', '/api/orders/' + newId + '/conversation');
  assert.strictEqual(r.json.lines.length, 2); ok('transkrip telepon dibaca');

  r = await call('POST', '/api/orders/A-1042/transcript', { lines: [{ role: 'agent', message: 'Halo' }] });
  assert.strictEqual(r.status, 200); ok('transkrip dari browser disimpan');

  r = await call('GET', '/../server.js');
  assert.notStrictEqual(r.status, 200); ok('path traversal ditolak');
  r = await call('GET', '/');
  assert.strictEqual(r.status, 200); assert.ok(r.text.includes('Pastiin')); ok('halaman utama dilayani');

  // ---------- impor CSV ----------
  const lib = require('../lib/csv-import.js');
  assert.strictEqual(lib.normalizePhone('0812-3456-7890'), '+6281234567890');
  assert.strictEqual(lib.normalizePhone('+62 812 3456 7890'), '+6281234567890');
  assert.strictEqual(lib.normalizePhone('81234567890'), '+6281234567890');
  assert.strictEqual(lib.normalizePhone('62812****890'), null);
  assert.strictEqual(lib.normalizePhone('12345'), null); ok('nomor HP dinormalkan ke +62');
  assert.strictEqual(lib.parseRupiah('Rp89.000'), 89000);
  assert.strictEqual(lib.parseRupiah('Rp 1.250.000,00'), 1250000);
  assert.strictEqual(lib.parseRupiah('67,500'), 67500);
  assert.strictEqual(lib.parseRupiah('45000'), 45000);
  assert.ok(Number.isNaN(lib.parseRupiah('gratis'))); ok('total rupiah dibaca dari berbagai format');
  const semi = '﻿nomor invoice;nama pembeli;whatsapp;nama produk;total cod;alamat lengkap;kota\n"X;1";Ani;0812 1111 2222;"Tas ""kulit""";Rp150.000;"Jl. B, No 2\nlantai 2";Solo\n';
  const pr = lib.importOrders(semi);
  assert.deepStrictEqual(pr.missing, []);
  assert.strictEqual(pr.orders.length, 1);
  assert.strictEqual(pr.orders[0].id, 'X-1');
  assert.strictEqual(pr.orders[0].produk, 'Tas "kulit"');
  assert.ok(pr.orders[0].alamat.includes('lantai 2')); ok('CSV titik koma, BOM, kutip, dan baris ganda dibaca');

  const tpl = fs.readFileSync(path.join(__dirname, '..', 'public', 'template-pesanan.csv'), 'utf8');
  const csv = tpl + 'INV-003,Disensor,62812****890,Sabun,20000,Jl. C,Bogor\nINV-001,Ganda,081299998888,Sabun,20000,Jl. D,Bogor\nINV-004,Tanpa Total,081299998887,Sabun,,Jl. E,Bogor\n';
  r = await call('POST', '/api/orders/import', { csv });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.siap, 2); assert.strictEqual(r.json.duplikat, 1); assert.strictEqual(r.json.disimpan, false);
  assert.ok(r.json.galat.some((g) => g.alasan.includes('disensor')));
  assert.ok(r.json.galat.some((g) => g.alasan.includes('total')));
  assert.strictEqual(r.json.mapping.telepon, 'No. HP'); ok('pratinjau impor: tebak kolom, lewati duplikat, jelaskan baris salah');
  const before = (await call('GET', '/api/orders')).json.length;
  r = await call('POST', '/api/orders/import', { csv, simpan: true, toko: 'Toko Uji' });
  assert.strictEqual(r.json.disimpan, true);
  const after = (await call('GET', '/api/orders')).json;
  assert.strictEqual(after.length, before + 2);
  assert.ok(after.some((o) => o.id === 'INV-002' && o.telepon === '+6281234567891' && o.harga === 67500 && o.toko === 'Toko Uji' && o.status === 'menunggu')); ok('impor menyimpan pesanan');
  r = await call('POST', '/api/orders/import', { csv, simpan: true });
  assert.strictEqual(r.json.siap, 0); ok('impor ulang file yang sama tidak menggandakan pesanan');
  r = await call('POST', '/api/orders/import', { csv: 'a,b\n1,2\n', simpan: true });
  assert.ok(r.json.missing.length > 0 && r.json.disimpan === false); ok('file tanpa kolom wajib tidak disimpan');
  r = await call('POST', '/api/orders/import', { csv: 'kolomA,kolomB,kolomC,kolomD,kolomE\nAni,081211112222,Tas,50000,Jl. F\n', mapping: { nama: 'kolomA', telepon: 'kolomB', produk: 'kolomC', harga: 'kolomD', alamat: 'kolomE' } });
  assert.strictEqual(r.json.siap, 1); ok('pilihan kolom manual dipakai');
  r = await call('GET', '/template-pesanan.csv');
  assert.strictEqual(r.status, 200); ok('contoh file CSV bisa diunduh');

  r = await call('POST', '/api/orders/reset', {});
  assert.ok(r.json.every((o) => o.status === 'menunggu')); ok('reset demo');

  server.close(); mock.close();
  console.log('SEMUA TES LULUS (' + n + ')');
}
main().then(() => process.exit(0)).catch((e) => { console.error('GAGAL:', e); process.exit(1); });
