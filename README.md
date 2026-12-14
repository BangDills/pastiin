# Pastiin: prototipe agen suara konfirmasi COD

Catatan: `index.html` di folder utama adalah halaman portofolio terpisah dan bukan bagian dari aplikasi ini. Situs Pastiin ada di `public/`.

Aplikasi web kecil untuk seller online. Agen suara berbasis ElevenLabs Agents memastikan pesanan bayar di tempat (COD) sebelum barang dikirim: pesanan benar, alamat benar, pembeli siap menerima. Hasilnya masuk ke daftar pesanan.

Ada dua mode di halaman yang sama:

- **Mode nyata**: kamu bicara lewat mikrofon sebagai pembeli, dan agen ElevenLabs menjawab dengan suara. Agen mencatat hasil lewat tool `catat_hasil`, lalu status pesanan berubah.
- **Mode simulasi**: dipakai otomatis jika belum ada API key. Jawaban lewat tombol, suara bawaan browser.

## Yang dibutuhkan

- Komputer dengan Node.js 18 atau lebih baru (cek: `node -v`).
- Akun ElevenLabs dan API key (buat di dashboard ElevenLabs).
- Browser Chrome atau Edge, dengan mikrofon.

## Cara menjalankan

1. Ekstrak folder ini, lalu buka terminal di dalamnya.
2. Salin `.env.example` menjadi `.env`, lalu isi `ELEVENLABS_API_KEY=` dengan key kamu. Jangan bagikan file `.env`.
3. Jalankan `npm start`, lalu buka http://localhost:3000.
4. Tekan **Buat agen sekarang** (sekali saja). Ini membuat satu tool dan satu agen di akun ElevenLabs kamu.
5. Pilih pesanan, tekan **Mulai telepon (mikrofon)**, izinkan mikrofon, lalu bicara. Contoh: "Ya, benar", "Alamatnya salah", "Besok saya tidak ada".

Setiap percakapan memakai kredit ElevenLabs kamu.

## Tes otomatis

`npm test` menjalankan 29 pemeriksaan memakai server ElevenLabs tiruan, lalu 17 pemeriksaan versi online memakai Supabase tiruan. Tes ini memeriksa logika aplikasi ini (pembuatan agen, sesi, pencatatan hasil, validasi, telepon). Tes ini tidak membuktikan bahwa API ElevenLabs yang asli menerima setiap permintaan, karena itu hanya bisa dicek dengan key sungguhan.

## Jika ada yang gagal

- **Pesan galat dari ElevenLabs saat membuat agen**: pesannya ditampilkan apa adanya di halaman. Format API bisa berubah. Lihat bagian `agentBody` dan `TOOL_CONFIG` di `server.js`.
- **Agen tidak memanggil `catat_hasil`**: di dashboard ElevenLabs, buka agen "Pastiin konfirmasi COD", cek bahwa tool terpasang, lalu periksa percakapan di tab riwayat.
- **Suara kurang cocok untuk Bahasa Indonesia**: pilih suara lain di library ElevenLabs, isi `ELEVENLABS_VOICE_ID` di `.env`, lalu buat ulang agen (kirim `{"force": true}` ke `/api/setup`, atau hapus `data/config.json`).
- **SDK gagal dimuat**: halaman memuat `@elevenlabs/client` dari jsdelivr, jadi butuh internet.

## Impor pesanan dari CSV

Buka **Impor pesanan dari CSV** di halaman demo, pilih file, lalu tekan **Periksa file**. Pastiin menebak kolom dari judulnya (nama, nomor HP/WA, produk, total, alamat, kota, nomor pesanan). Jika tebakannya salah, pilih kolom yang benar lalu periksa lagi. Setelah ringkasan muncul, tekan **Simpan pesanan**.

- Nomor HP diubah ke format +62 (08..., 62..., +62 8..., boleh ada spasi atau tanda hubung).
- Total dibaca dari format seperti `Rp89.000`, `89,000`, atau `1.250.000,00`.
- Pemisah koma, titik koma, atau tab dikenali otomatis.
- Pesanan dengan nomor pesanan yang sudah ada dilewati, jadi file yang sama aman diimpor ulang.
- Nomor yang disensor marketplace (berbintang) ditolak dengan alasan yang jelas, karena tidak bisa ditelepon.

Contoh file: `public/template-pesanan.csv`.

## Versi online (Supabase + Render)

Jika `SUPABASE_URL` dan `SUPABASE_PUBLISHABLE_KEY` diisi, Pastiin berjalan sebagai aplikasi online:

- Seller masuk dengan link yang dikirim ke email (tanpa kata sandi).
- Pesanan disimpan di Supabase. Server memakai token login seller untuk setiap permintaan ke database, jadi aturan Row Level Security di `db/schema.sql` memastikan seller hanya melihat dan mengubah pesanannya sendiri.
- Agen diambil dari `ELEVENLABS_AGENT_ID`. Tombol "Buat agen" dan "Ulangi demo" dimatikan.
- Server menolak berjalan di alamat publik tanpa Supabase, kecuali `ALLOW_PUBLIC_DEMO=1`.

Langkah pasang di **Vercel** (gratis, tanpa kartu):
1. Supabase: SQL Editor, jalankan `db/schema.sql` (aman dijalankan ulang).
2. Vercel: Add New > Project > impor repo ini, pilih cabang yang berisi kode ini. `vercel.json` sudah berisi pengaturannya; alamat Supabase dan id agen dibaca dari `config/hosted.json`. Isi hanya `ELEVENLABS_API_KEY` di Environment Variables.
3. Supabase: Authentication > URL Configuration, isi **Site URL** dengan alamat Vercel.

Catatan: paket Hobby Vercel ditujukan untuk pemakaian pribadi/non-komersial. Untuk pilot gratis cukup; saat mulai menagih seller, pindah ke paket berbayar atau hosting lain.

Alternatif di **Render** (bisa meminta kartu):
1. Supabase: SQL Editor, jalankan `db/schema.sql` (aman dijalankan ulang).
2. Render: New > Blueprint > pilih repo ini. `render.yaml` sudah berisi pengaturannya. Isi `ELEVENLABS_API_KEY` saat diminta.
3. Supabase: Authentication > URL Configuration, isi **Site URL** dengan alamat Render (misalnya `https://pastiin.onrender.com`).

Batasan paket gratis: Render tidur setelah 15 menit sepi dan butuh sekitar 1 menit untuk bangun. Pengiriman email bawaan Supabase dibatasi beberapa email per jam, cukup untuk pilot kecil.

## Telepon ke nomor pembeli (opsional)

Butuh nomor Twilio atau SIP yang sudah dihubungkan ke ElevenLabs di dashboard. Isi `ELEVENLABS_PHONE_NUMBER_ID` di `.env`, isi nomor pembeli berformat `+628...` pada pesanan, lalu tekan **Telepon nomor pembeli**. Aplikasi meminta konfirmasi sebelum menelepon.

Catatan: tool `catat_hasil` berjalan di browser, jadi tidak aktif pada telepon sungguhan. Setelah telepon, baca transkrip lalu tandai hasil secara manual. Langkah berikutnya adalah mengganti tool ini dengan webhook ke server publik.

## Keamanan

- API key hanya dibaca di `server.js` dan tidak pernah dikirim ke browser.
- Server hanya mendengarkan di `127.0.0.1`. Jangan buka ke internet tanpa menambahkan login.
- Data pesanan disimpan di `data/orders.json` pada komputermu.
- Agen memperkenalkan diri sebagai asisten AI, jujur jika ditanya, dan dilarang meminta OTP, PIN, atau nomor kartu.
- Sebelum menelepon pembeli sungguhan, pastikan kamu memberi tahu pembeli dan mematuhi aturan privasi serta aturan platform tempat kamu berjualan.

## Isi folder

- `server.js`: server dan semua pemanggilan ke ElevenLabs
- `public/index.html`, `public/app.js`: situs dan antarmuka
- `lib/store.js`: penyimpanan (file JSON atau Supabase) dan pemeriksaan login
- `public/vendor/`: pustaka login Supabase (supabase-js 2.120.0, lisensi MIT)
- `render.yaml`: pengaturan hosting Render
- `lib/csv-import.js`: pembaca CSV dan impor pesanan
- `db/schema.sql`: skema database Supabase
- `test/run.js`: tes otomatis dengan server tiruan
