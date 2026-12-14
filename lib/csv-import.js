'use strict';
/*
 * Impor pesanan dari CSV (Google Sheets, aplikasi form order, atau ekspor lain).
 * Tanpa dependensi. Kolom ditebak dari judulnya; seller bisa menimpa tebakan lewat `mapping`.
 */

const FIELDS = ['id', 'nama', 'telepon', 'produk', 'harga', 'alamat', 'kota'];
const REQUIRED = ['nama', 'telepon', 'produk', 'harga', 'alamat'];

// Kata kunci judul kolom per field, urut dari paling spesifik.
const HINTS = {
  id: ['no pesanan', 'nomor pesanan', 'order id', 'order no', 'id pesanan', 'invoice', 'no invoice', 'kode pesanan', 'order number'],
  nama: ['nama penerima', 'nama pembeli', 'recipient', 'customer name', 'buyer name', 'nama pelanggan', 'nama lengkap', 'nama'],
  telepon: ['no telepon', 'no. telepon', 'nomor telepon', 'no hp', 'nomor hp', 'no wa', 'nomor wa', 'whatsapp', 'phone', 'telepon', 'hp', 'wa'],
  produk: ['nama produk', 'produk', 'product name', 'product', 'item', 'barang', 'sku name'],
  harga: ['total pembayaran', 'total bayar', 'total harga', 'total cod', 'nilai cod', 'order amount', 'grand total', 'total', 'harga', 'amount'],
  alamat: ['alamat pengiriman', 'alamat lengkap', 'shipping address', 'detail address', 'address', 'alamat'],
  kota: ['kota/kabupaten', 'kabupaten/kota', 'kota', 'kabupaten', 'city', 'regency']
};

function detectDelimiter(firstLine) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (const ch of firstLine) {
    if (ch === '"') q = !q;
    else if (!q && counts[ch] !== undefined) counts[ch]++;
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
}

function parseCSV(text) {
  text = String(text || '').replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const d = detectDelimiter(firstLine);
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const norm = (s) => String(s).toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();

function guessMapping(headers) {
  const h = headers.map(norm);
  const map = {}; const used = new Set();
  for (const f of FIELDS) {
    for (const hint of HINTS[f]) {
      const nh = norm(hint);
      let idx = h.findIndex((x, i) => !used.has(i) && x === nh);
      if (idx < 0 && nh.length > 3) idx = h.findIndex((x, i) => !used.has(i) && x.includes(nh));
      if (idx >= 0) { map[f] = headers[idx]; used.add(idx); break; }
    }
  }
  return map;
}

// 08123..., 628123..., +62 812-..., 8123... -> +628123...
function normalizePhone(raw) {
  let s = String(raw || '').replace(/[\s\-().]/g, '');
  if (!s) return '';
  if (/\*/.test(s)) return null; // disensor marketplace
  if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d+$/.test(s)) return null;
  if (s.startsWith('0')) s = '62' + s.slice(1);
  else if (s.startsWith('8')) s = '62' + s;
  if (!s.startsWith('62') || s.length < 10 || s.length > 15) return null;
  return '+' + s;
}

// "Rp 89.000", "89,000", "89000.00", "Rp89.000,00" -> 89000
function parseRupiah(raw) {
  const s = String(raw || '').replace(/rp/i, '').replace(/\s/g, '');
  let m = s.match(/^(\d{1,3}(?:[.,]\d{3})+)(?:[.,]\d{1,2})?$/);
  if (m) return Number(m[1].replace(/[.,]/g, ''));
  m = s.match(/^(\d+)(?:[.,](\d{1,2}))?$/);
  if (m) return Number(m[1] + (m[2] ? '.' + m[2] : ''));
  return NaN;
}

const clean = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

/**
 * @param {string} text isi file CSV
 * @param {object} [opts] { mapping: {field: judulKolom}, existingIds: Set }
 * @returns {{headers, mapping, missing, orders, errors, duplicates, total}}
 */
function importOrders(text, opts = {}) {
  const rows = parseCSV(text);
  if (!rows.length) return { headers: [], mapping: {}, missing: REQUIRED.slice(), orders: [], errors: [], duplicates: 0, total: 0 };
  const headers = rows[0].map((x) => x.trim());
  const mapping = Object.assign(guessMapping(headers), opts.mapping || {});
  const missing = REQUIRED.filter((f) => !mapping[f] || !headers.includes(mapping[f]));
  const col = (f) => headers.indexOf(mapping[f]);
  const existing = opts.existingIds || new Set();
  const seen = new Set();
  const orders = []; const errors = []; let duplicates = 0;
  if (missing.length) return { headers, mapping, missing, orders, errors, duplicates, total: rows.length - 1 };

  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const get = (f) => (col(f) >= 0 ? r[col(f)] : '');
    const id = clean(get('id'), 40).replace(/[^\w-]+/g, '-') || 'CSV-' + line;
    if (existing.has(id) || seen.has(id)) { duplicates++; return; }
    const telepon = normalizePhone(get('telepon'));
    const harga = parseRupiah(get('harga'));
    const o = {
      id, nama: clean(get('nama'), 80), telepon: telepon || '', produk: clean(get('produk'), 120),
      harga, alamat: clean(get('alamat'), 200), kota: clean(get('kota'), 60)
    };
    const why = [];
    if (!o.nama) why.push('nama kosong');
    if (telepon === null) why.push(/\*/.test(get('telepon')) ? 'nomor HP disensor' : 'nomor HP tidak valid');
    else if (!telepon) why.push('nomor HP kosong');
    if (!o.produk) why.push('produk kosong');
    if (!(harga >= 1000)) why.push('total tidak valid');
    if (!o.alamat) why.push('alamat kosong');
    if (why.length) { errors.push({ baris: line, id, alasan: why.join(', ') }); return; }
    seen.add(id);
    orders.push(o);
  });
  return { headers, mapping, missing, orders, errors, duplicates, total: rows.length - 1 };
}

module.exports = { importOrders, parseCSV, guessMapping, normalizePhone, parseRupiah, FIELDS, REQUIRED };
