'use strict';
/*
 * Penyimpanan pesanan. Dua pilihan dengan antarmuka yang sama:
 * - jsonStore: file JSON lokal, satu pengguna, untuk demo di komputer sendiri.
 * - supabaseStore: Postgres di Supabase. Setiap permintaan memakai token login seller,
 *   jadi aturan Row Level Security di database memastikan seller hanya melihat datanya sendiri.
 * Semua fungsi async dan menerima ctx ({ userId, token }) dari hasil login.
 */
const fs = require('fs');
const path = require('path');

function storeError(status, message) { const e = new Error(message); e.status = status; return e; }

function jsonStore(dataDir, seed) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'orders.json');
  let orders;
  try { orders = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { orders = seed(); }
  const save = () => fs.writeFileSync(file, JSON.stringify(orders, null, 2));
  const find = (id) => {
    const o = orders.find((x) => x.id === id);
    if (!o) throw storeError(404, 'Pesanan tidak ditemukan');
    return o;
  };
  return {
    kind: 'json',
    async list() { return orders; },
    async get(ctx, id) { return find(id); },
    async ids() { return new Set(orders.map((o) => o.id)); },
    async add(ctx, list) {
      for (const o of list) {
        if (orders.some((x) => x.id === o.id)) throw storeError(409, 'Nomor pesanan sudah ada: ' + o.id);
      }
      list.forEach((o) => orders.push(Object.assign({ status: 'menunggu', catatan: '', log: [] }, o)));
      save();
      return list;
    },
    async update(ctx, id, patch, event) {
      const o = find(id);
      Object.assign(o, patch);
      if (event) { o.log = o.log || []; o.log.push(Object.assign({ at: new Date().toISOString() }, event)); }
      save();
      return o;
    },
    async reset() { orders = seed(); save(); return orders; }
  };
}

// Kolom di database -> bentuk pesanan yang dipakai aplikasi (sama dengan versi JSON).
const COLS = 'id,nama,telepon,produk,harga,alamat,kota,toko,status,catatan,conversation_id,transkrip';
function fromRow(r) {
  const o = Object.assign({}, r);
  o.conversationId = r.conversation_id || '';
  delete o.conversation_id;
  if (!o.transkrip) delete o.transkrip;
  return o;
}
function toRow(patch) {
  const r = Object.assign({}, patch);
  if ('conversationId' in r) { r.conversation_id = r.conversationId || null; delete r.conversationId; }
  delete r.log;
  return r;
}

function supabaseStore(url, publishableKey, fetchImpl) {
  const f = fetchImpl || fetch;
  const base = url.replace(/\/$/, '');
  async function rest(ctx, method, p, body, extra) {
    const headers = Object.assign({
      apikey: publishableKey,
      Authorization: 'Bearer ' + ctx.token,
      'Content-Type': 'application/json'
    }, extra || {});
    const res = await f(base + '/rest/v1/' + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { /* bukan JSON */ }
    if (!res.ok) {
      if (res.status === 409 || (json && json.code === '23505')) throw storeError(409, 'Nomor pesanan sudah ada');
      throw storeError(502, 'Database menolak permintaan (' + res.status + '): ' + text.slice(0, 300));
    }
    return json;
  }
  const enc = encodeURIComponent;
  return {
    kind: 'supabase',
    async list(ctx) {
      const rows = await rest(ctx, 'GET', 'orders?select=' + COLS + '&order=created_at.desc&limit=1000');
      return rows.map(fromRow);
    },
    async get(ctx, id) {
      const rows = await rest(ctx, 'GET', 'orders?select=' + COLS + '&id=eq.' + enc(id) + '&limit=1');
      if (!rows.length) throw storeError(404, 'Pesanan tidak ditemukan');
      return fromRow(rows[0]);
    },
    async ids(ctx) {
      const rows = await rest(ctx, 'GET', 'orders?select=id&limit=10000');
      return new Set(rows.map((r) => r.id));
    },
    async add(ctx, list) {
      if (!list.length) return [];
      const rows = list.map((o) => Object.assign(toRow(o), { seller_id: ctx.userId }));
      const out = await rest(ctx, 'POST', 'orders?select=' + COLS, rows, { Prefer: 'return=representation' });
      return out.map(fromRow);
    },
    async update(ctx, id, patch, event) {
      const row = Object.assign(toRow(patch), { updated_at: new Date().toISOString() });
      const out = await rest(ctx, 'PATCH', 'orders?id=eq.' + enc(id) + '&select=' + COLS, row, { Prefer: 'return=representation' });
      if (!out || !out.length) throw storeError(404, 'Pesanan tidak ditemukan');
      if (event) {
        await rest(ctx, 'POST', 'order_events', { seller_id: ctx.userId, order_id: id, source: event.source, status: event.status, detail: event.detail || null });
      }
      return fromRow(out[0]);
    },
    async reset() { throw storeError(400, 'Reset demo tidak tersedia untuk data sungguhan.'); }
  };
}

/*
 * Memeriksa token login ke Supabase Auth. Hasil disimpan sebentar agar tidak setiap permintaan bertanya.
 */
function supabaseAuth(url, publishableKey, fetchImpl) {
  const f = fetchImpl || fetch;
  const base = url.replace(/\/$/, '');
  const cache = new Map();
  return async function verify(token) {
    if (!token) throw storeError(401, 'Silakan masuk dulu.');
    const hit = cache.get(token);
    if (hit && hit.until > Date.now()) return hit.ctx;
    const res = await f(base + '/auth/v1/user', { headers: { apikey: publishableKey, Authorization: 'Bearer ' + token } });
    if (!res.ok) { cache.delete(token); throw storeError(401, 'Sesi login habis. Silakan masuk lagi.'); }
    const u = await res.json();
    if (!u || !u.id) throw storeError(401, 'Sesi login tidak valid.');
    const ctx = { userId: u.id, email: u.email || '', token };
    if (cache.size > 500) cache.clear();
    cache.set(token, { ctx, until: Date.now() + 60000 });
    return ctx;
  };
}

module.exports = { jsonStore, supabaseStore, supabaseAuth };
