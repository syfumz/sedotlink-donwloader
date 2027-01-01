# SedotLink — Downloader Media Sosial

Web downloader satu kotak: tempel link (atau bagikan langsung dari aplikasi
lain setelah diinstall sebagai PWA), media dikenali otomatis, lalu unduh
video (pilihan kualitas), foto/slideshow, audio, atau MP3 lengkap dengan
cover dan tag judul/artis. Ada juga antrian untuk memproses sampai 10 link
sekaligus, converter file dari HP (maks 50 MB), foto profil HD
(TikTok/Instagram/X/Facebook/Telegram), shortlink sendiri
(`sedotlink.vercel.app/s/<kode>` + hitungan klik), alat foto (hapus latar
PNG transparan di server + jernihkan gambar 2x/4x), kompres foto & video ke
target ukuran, pembuat CV & surat lamaran PDF, stiker WhatsApp (foto +
bergerak + pack ZIP), pas foto latar merah/biru/putih + lembar 4R, scan
dokumen PDF A4, undangan digital (`sedotlink.vercel.app/u/<kode>` + RSVP),
dan tombol bagikan langsung
(Web Share API) untuk meneruskan hasil ke WhatsApp/Telegram/aplikasi lain. Live di https://sedotlink.vercel.app

**Update paksa (v7.7.0):** service worker diperiksa ulang tiap halaman dibuka/kembali terlihat (`updateViaCache: 'none'` + `reg.update()`), SW baru langsung aktif (`skipWaiting` + `clients.claim`) dan halaman dimuat ulang sekali; halaman membandingkan versinya dengan `/api/health` dan menampilkan banner "Versi baru tersedia" + tombol Muat Ulang (membersihkan cache + unregister SW) bila tertinggal. `sw.js`/`tools.js`/`index.html` disajikan `no-cache`. Ini memperbaiki klien lama yang bertahan di versi hapus-latar-di-HP.

**Tampilan (v7.8):** bersih dan tenang — latar terang netral, satu warna
aksen (merah logo) dipakai hemat, tanpa gradasi/glow/kaca berlebihan, logo
tetap. Mobile-first — di HP navigasi 6 alat (Unduh, Converter, Profil, Link,
Foto, Dokumen) jadi bottom navigation bar ikon + label; di desktop jadi tab
bar di tengah. Chip 30 platform satu baris geser di tab Unduh, target sentuh
minimal 48px, kontras teks kuat, fokus keyboard jelas, hormat
`prefers-reduced-motion`.

**Kompres (v7.8):** di tab Converter paling atas. Foto: target 50/100/200/
300/500 KB atau custom, format JPG/WebP, batch maks 10 foto, hasil di bawah
target (iterasi kualitas+dimensi), diproses langsung di browser HP; format
yang tidak bisa dibaca browser (HEIC) lewat server (`target=kompres` +
`targetkb` + `format`). Video: target 5/10/16/25 MB atau custom + resolusi
maks, lewat jalur converter/Blob, hasil MP4 di bawah target (bitrate
diturunkan ulang bila masih di atas), tunduk batas fungsi ±60 detik.

**CV & surat lamaran (v7.8):** tab Dokumen. Form CV (nama, jabatan, kontak,
ringkasan, pendidikan & pengalaman bisa tambah baris, keterampilan, bahasa,
foto opsional dipotong kotak) dengan 3 template dan pratinjau langsung;
surat lamaran formal bahasa Indonesia otomatis dari form + checklist
lampiran, isi bisa diedit. Keduanya diunduh sebagai PDF A4 yang dibuat
langsung di browser (`public/kompres-dokumen.js`, generator PDF sendiri
tanpa library luar); data hanya tersimpan di localStorage perangkat.

**Stiker WhatsApp, pas foto, scan & undangan (v7.9):** tab Foto ada
**Stiker WhatsApp** — dari foto (potong kotak, latar transparan opsional via
hapus latar server, teks atas/bawah, geser/zoom, WebP 512×512 di bawah
100 KB) dan dari video pendek (WebP animasi 512×512 di bawah 500 KB,
maks 10 detik, diproses server `POST /api/sticker-video[-blob]`); 3–30
stiker dikumpulkan jadi pack ZIP (WebP + tray icon 96×96 PNG + petunjuk +
metadata). WhatsApp tidak menerima pack langsung dari web, jadi pack
dipasang lewat aplikasi stiker pihak ketiga. **Pas foto**: hapus latar
server, ganti latar merah `#db1514`/biru/putih, ukuran 2×3/3×4/4×6 cm
@300dpi, zoom + geser dengan panduan oval, JPG satuan (target KB opsional)
+ lembar cetak 4R. Tab Dokumen ada **Scan dokumen**: banyak halaman, 4 titik
sudut bisa digeser, luruskan perspektif (homografi) di browser, mode
warna/abu/hitam-putih, PDF A4 di bawah target 1/2/5 MB. **Undangan
digital**: form jenis acara (pernikahan/khitanan/ulang tahun/pengajian),
nama, tanggal+jam WIB, tempat + link Maps, susunan acara, foto (maks 3 MB)
dan musik (maks 5 MB, hak cipta tanggung jawab pengguna) di Blob
`undangan/foto|musik/`, 3 tema warna; halaman publik `/u/<kode>` (kode acak
10 karakter) dengan sampul "Kepada Yth. <tamu>" dari `?to=`, hitung mundur,
tombol Maps, kalender `.ics`, dan RSVP (nama + hadir/tidak/ragu + jumlah)
tersimpan per RSVP di Blob; pemilik melihat daftar RSVP dengan kode rahasia
yang ditampilkan sekali (server hanya menyimpan hash SHA-256-nya). Bagikan
lewat link + teks WhatsApp siap salin + QR code (`GET /api/qr`, hanya link
SedotLink). Rate limit buat undangan 10/10 menit dan RSVP 30/10 menit per IP.

**Platform yang didukung (30):** TikTok, Instagram, Facebook, X/Twitter,
Threads, Pinterest, Reddit, Snapchat, Likee, Bilibili, Telegram (postingan
channel publik), LinkedIn, Bigo Live, Xiaohongshu/RedNote, Dailymotion, Vimeo,
Twitch, SoundCloud, Streamable, Rumble, Odysee, Tumblr, Imgur, Flickr, VK,
Weibo, Niconico, Bandcamp, Mixcloud, Audiomack, dan link file media langsung
(`.mp4`, `.mp3`, dll). Semua platform di atas punya extractor nyata di yt-dlp;
SnackVideo/Kwai/WhatsApp/CapCut/Lemon8 tidak punya extractor sehingga tidak
didukung. Sebagian platform bisa membatasi konten yang butuh login.

**Tidak didukung:** YouTube (sengaja dikecualikan), konten akun privat, dan
konten yang butuh login.

## Cara kerja

- `public/index.html` — frontend satu file (HTML/CSS/JS, tanpa build step).
- `server.js` — server Node.js (dependency `@vercel/blob` + `qrcode`). Endpoint:
  - `GET /api/health` — cek server hidup + daftar platform.
  - `POST /api/info` `{ "url": "..." }` — judul, thumbnail, durasi, pilihan kualitas.
  - `GET /api/download?url=...&kind=video|audio|mp3&height=720&title=...` — stream file unduhan
    (`kind=mp3` mengonversi ke MP3 192k + cover tertanam lewat ffmpeg).
  - `GET /api/preview?url=...` — stream pratinjau file video aslinya.
  - `GET /api/photo?url=...&i=0` — foto ke-i dari postingan foto/carousel.
  - `GET /api/livephoto?url=...&i=0` — live photo ke-i (slide foto bergerak
    TikTok) sebagai satu file Motion Photo `.MP.jpg` (JPEG + MP4 tertanam
    dengan metadata XMP GCamera, bergerak di Google Photos/galeri Android);
    bila penggabungan gagal, fallback ZIP berisi pasangan foto + video.
  - `POST /api/blob-upload` + `POST /api/convert-blob` +
    `POST /api/blob-cleanup` — converter file besar (maks 50 MB) lewat
    **Vercel Blob client upload**: browser mengupload file langsung ke
    penyimpanan Blob (tidak lewat fungsi serverless, jadi batas payload
    ±4,5 MB tidak kena), server mengambilnya dari Blob, mengonversi, hasil
    juga ditaruh di Blob untuk diunduh browser. File sumber dihapus setelah
    konversi, hasil dihapus setelah diambil browser (cadangan TTL 1 hari +
    pembersihan hasil lama >1 jam). Butuh env `BLOB_READ_WRITE_TOKEN`
    (Blob store terhubung ke project Vercel). File kecil (≤4 MB) tetap
    lewat jalur langsung di bawah.
  - `POST /api/convert` (multipart `file` + `target` + opsi, maks 25 MB) —
    converter file dari HP: video→MP4/WEBM/MKV/MOV/AVI/MP4 tanpa suara/GIF/
    stiker animasi WebP/ambil frame JPG/MP3/MP3+cover/M4A/FLAC/WAV,
    audio→MP3/M4A/AAC/OGG/OPUS/FLAC/WAV/AIFF,
    foto→JPG/PNG/WebP/BMP/TIFF/ICO/PDF/stiker WebP 512. Opsi: potong
    (start/dur), resolusi maks, target ukuran MP4 (5/10/16/25 MB atau custom 1–50), lebar+FPS
    GIF, bitrate MP3 (128/192/320), mono/stereo, normalisasi volume,
    lebar+ kualitas foto. Tipe file divalidasi dari isi (probe ffmpeg);
    file tidak disimpan permanen.
  - `POST /api/short` `{ "url": "...", "alias": "opsional" }` — buat shortlink
    `https://sedotlink.vercel.app/s/<kode>` (alias huruf/angka/strip 3-30,
    kosong = acak 6 karakter). `GET /s/<kode>` redirect 302 + klik dihitung,
    `GET /s/<kode>+` halaman statistik, `GET /api/short/<kode>` statistik JSON.
    Data disimpan sebagai satu blob JSON per link di Vercel Blob
    (`short/<kode>.json`); tanpa Blob memakai memori proses. Hanya
    http/https, URL lokal/private dan domain SedotLink sendiri ditolak,
    rate limit pembuatan per IP, tidak ada data pribadi pengklik yang disimpan.
  - Alat foto (tab Alat Foto): **hapus latar** diproses di SERVER memakai
    ONNX WASM (model RMBG-1.4 terkuantisasi 1024×1024 + refinement mask
    mode Rapi, MODNet terkuantisasi mode
    Cepat ±2 dtk; mesin + model diunduh saat build ke `bin/`, lihat
    `scripts/fetch-binaries.js`) menghasilkan PNG transparan maks 1600 px.
    Foto dikecilkan dulu di HP sebelum upload. Dulu model ±66 MB diunduh
    ke browser HP dan selalu "failed to fetch" — jalur itu sudah dibuang.
    Endpoint `POST /api/removebg` (multipart) dan `/api/removebg-blob`
    (file asli besar/HEIC lewat Blob). **Jernihkan gambar** memakai target
    converter `jernih2`/`jernih4` (hqdn3d + scale lanczos + unsharp di
    server, lebar hasil maks 4096 px); foto HP besar dikecilkan dulu di
    HP (maks 2560 px) agar upload/hasilnya ringan, dengan pembanding
    sebelum/sesudah yang bisa digeser. Semua fetch alat foto dicoba ulang
    sekali dan error-nya menyebut langkah yang gagal.
  - `POST /api/profile` `{ "platform": "TikTok", "input": "@nama" }` +
    `GET /api/profile-photo?platform=...&input=...` — foto profil ukuran
    terbesar yang tersedia publik (dimensi hasil dilaporkan apa adanya).
- `public/manifest.webmanifest` + `public/sw.js` — PWA: bisa diinstall dan
  muncul di menu Bagikan aplikasi lain (share target).
- Ekstraksi media memakai [yt-dlp](https://github.com/yt-dlp/yt-dlp) di sisi
  server, penggabungan video+audio memakai ffmpeg. Karena itu aplikasi ini
  butuh server sungguhan — tidak bisa jalan hanya di GitHub Pages.

## Jalankan lokal

Syarat: Node.js ≥ 18, `yt-dlp`, dan `ffmpeg` terpasang.

```bash
node server.js
# buka http://localhost:3000
```

Path yt-dlp bisa diganti lewat environment variable `YTDLP_PATH`, port lewat `PORT`.

## Deploy

**Live di Vercel: https://sedotlink-downloader.vercel.app**
(project `sedotlink-downloader`, tim `zakky5`).

Di Vercel aplikasi jalan sebagai serverless function: `server.js` jadi
entrypoint tunggal, binary standalone yt-dlp + ffmpeg static diunduh saat build
(`scripts/fetch-binaries.js`, script `npm run build`) ke `bin/` dan
disertakan ke function lewat `vercel.json` (`includeFiles`, `maxDuration` 60).
Catatan batas serverless:

- Format video+audio terpisah tidak digabung ke stdout; unduhan video
  memilih format tunggal terbaik yang sudah berisi audio. ffmpeg static
  dipakai untuk konversi MP3 + cover.
- Function dibatasi `maxDuration` 60 detik, jadi unduhan file sangat besar
  atau platform yang lambat bisa timeout. Untuk itu versi Docker/Render
  di bawah lebih cocok.
- yt-dlp diperbarui setiap deploy ulang (build mengunduh rilis terbaru).

Repo ini juga berisi `Dockerfile` (Node + ffmpeg + yt-dlp) dan `render.yaml`,
jadi bisa deploy sebagai Docker web service, misalnya:

- **Render**: New → Blueprint, arahkan ke repo ini.
- **Railway / Fly.io / VPS**: deploy dari `Dockerfile` yang sama.

Catatan: platform media sosial bisa mengubah sistemnya sewaktu-waktu; kalau
suatu platform berhenti bekerja, biasanya cukup memperbarui yt-dlp ke versi
terbaru (rebuild image Docker-nya).

## Catatan penggunaan

SedotLink hanya alat bantu teknis. Unduh hanya konten milikmu sendiri atau
yang kamu punya izinnya, dan hormati hak cipta serta ketentuan platform asal.
