// SedotLink — web downloader media sosial (selain YouTube)
// Server Node.js tanpa dependency: melayani frontend + API berbasis yt-dlp.
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = process.env.PORT || 3000;
// Di Vercel, binary yt-dlp + ffmpeg static diunduh saat build ke bin/.
const LOCAL_YTDLP = path.join(__dirname, 'bin', 'yt-dlp');
const YTDLP = process.env.YTDLP_PATH || (fs.existsSync(LOCAL_YTDLP) ? LOCAL_YTDLP : 'yt-dlp');
const LOCAL_FFMPEG = path.join(__dirname, 'bin', 'ffmpeg');
const FFMPEG = process.env.FFMPEG_PATH
  || (fs.existsSync(LOCAL_FFMPEG) ? LOCAL_FFMPEG : (fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : ''));
const HAS_FFMPEG = !!FFMPEG;
// Penggabungan video+audio terpisah ke stdout tidak aman di serverless,
// jadi di Vercel tetap format tunggal; ffmpeg di sana khusus konversi MP3.
const CAN_MERGE = HAS_FFMPEG && !process.env.VERCEL;
const PUBLIC_DIR = path.join(__dirname, 'public');
// Hanya untuk tes lokal di jaringan berproxy TLS; produksi tidak memakainya.
const YTDLP_EXTRA = process.env.YTDLP_NO_CHECK_CERT === '1' ? ['--no-check-certificates'] : [];

// --- Vercel Blob: upload converter langsung ke penyimpanan -----------------
// File besar tidak lewat fungsi serverless (batas payload ±4,5 MB):
// browser upload langsung ke Blob, server mengambilnya dari sana.
let blobSdk = null, blobClient = null;
try { blobSdk = require('@vercel/blob'); } catch {}
try { blobClient = require('@vercel/blob/client'); } catch {}
const HAS_BLOB = !!(blobSdk && blobClient && process.env.BLOB_READ_WRITE_TOKEN);
const MAX_CONVERT_BYTES = 50 * 1024 * 1024;
// URL blob hanya diterima dari store kita sendiri (host *.public.blob.vercel-storage.com)
// dan hanya di bawah prefix converter/ yang kita buat.
function isOwnBlobUrl(raw, prefix) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return false; }
  return u.protocol === 'https:'
    && /^[a-z0-9]+\.public\.blob\.vercel-storage\.com$/i.test(u.hostname)
    && u.pathname.startsWith(prefix);
}
// Pembersihan berkala sederhana: sisa lama (>1 jam) di converter/ dihapus
// setiap ada konversi baru, agar kuota gratis tidak menumpuk sampah.
async function cleanupOldBlobResults() {
  if (!HAS_BLOB) return;
  try {
    const { blobs } = await blobSdk.list({ prefix: 'converter/', limit: 100 });
    const cutoff = Date.now() - 60 * 60 * 1000;
    const old = blobs.filter((b) => new Date(b.uploadedAt).getTime() < cutoff)
      .map((b) => b.url);
    if (old.length) await blobSdk.del(old);
  } catch {}
}

// Platform yang didukung (30). YouTube sengaja TIDAK didukung.
// Semua platform di bawah punya extractor nyata di yt-dlp terpasang
// (diverifikasi --list-extractors); SnackVideo/Kwai/WhatsApp/CapCut/Lemon8
// tidak punya extractor, jadi tidak dimasukkan.
const PLATFORMS = [
  { name: 'TikTok', hosts: ['tiktok.com'] },
  { name: 'Instagram', hosts: ['instagram.com'] },
  { name: 'Facebook', hosts: ['facebook.com', 'fb.watch', 'fb.com'] },
  { name: 'X / Twitter', hosts: ['x.com', 'twitter.com'] },
  { name: 'Threads', hosts: ['threads.net', 'threads.com'] },
  { name: 'Pinterest', hosts: ['pinterest.com', 'pin.it'] },
  { name: 'Reddit', hosts: ['reddit.com', 'redd.it'] },
  { name: 'Snapchat', hosts: ['snapchat.com'] },
  { name: 'Likee', hosts: ['likee.video'] },
  { name: 'Bilibili', hosts: ['bilibili.com', 'b23.tv'] },
  { name: 'Telegram', hosts: ['t.me', 'telegram.me'] },
  { name: 'LinkedIn', hosts: ['linkedin.com', 'lnkd.in'] },
  { name: 'Bigo Live', hosts: ['bigo.tv'] },
  { name: 'Xiaohongshu', hosts: ['xiaohongshu.com', 'xhslink.com', 'rednote.com'] },
  { name: 'Dailymotion', hosts: ['dailymotion.com', 'dai.ly'] },
  { name: 'Vimeo', hosts: ['vimeo.com'] },
  { name: 'Twitch', hosts: ['twitch.tv'] },
  { name: 'SoundCloud', hosts: ['soundcloud.com'] },
  { name: 'Streamable', hosts: ['streamable.com'] },
  { name: 'Rumble', hosts: ['rumble.com'] },
  { name: 'Odysee', hosts: ['odysee.com'] },
  { name: 'Tumblr', hosts: ['tumblr.com', 'tmblr.co'] },
  { name: 'Imgur', hosts: ['imgur.com'] },
  { name: 'Flickr', hosts: ['flickr.com', 'flic.kr'] },
  { name: 'VK', hosts: ['vk.com', 'vkvideo.ru', 'vk.ru'] },
  { name: 'Weibo', hosts: ['weibo.com', 'weibo.cn'] },
  { name: 'Niconico', hosts: ['nicovideo.jp', 'nico.ms'] },
  { name: 'Bandcamp', hosts: ['bandcamp.com'] },
  { name: 'Mixcloud', hosts: ['mixcloud.com'] },
  { name: 'Audiomack', hosts: ['audiomack.com'] },
];
const BLOCKED_HOSTS = ['youtube.com', 'youtu.be', 'music.youtube.com', 'youtube-nocookie.com'];
const MEDIA_EXT = /\.(mp4|webm|mov|mkv|mp3|m4a|ogg|wav)(\?|$)/i;

function hostMatches(host, list) {
  return list.some((h) => host === h || host.endsWith('.' + h));
}

function classify(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return { error: 'Link tidak valid.' }; }
  if (!/^https?:$/.test(u.protocol)) return { error: 'Link harus diawali http:// atau https://' };
  const host = u.hostname.toLowerCase();
  // Cegah SSRF ke jaringan lokal.
  if (host === 'localhost' || /^(\d+\.){3}\d+$/.test(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { error: 'Link lokal tidak didukung.' };
  }
  if (hostMatches(host, BLOCKED_HOSTS)) {
    return { error: 'YouTube tidak didukung di SedotLink.' };
  }
  for (const p of PLATFORMS) {
    if (hostMatches(host, p.hosts)) return { platform: p.name, url: u.toString() };
  }
  if (MEDIA_EXT.test(u.pathname)) return { platform: 'File langsung', url: u.toString() };
  return { error: 'Platform ini belum didukung. SedotLink mendukung 30 platform, antara lain TikTok, Instagram, Facebook, X, Likee, Bilibili, Telegram, dan kawan-kawannya.' };
}

// Terjemahkan error mentah yt-dlp/platform jadi pesan jujur & ramah.
function friendlyError(msg) {
  const m = String(msg || '');
  if (/login|sign in|log in|cookies|authentication|private|not available.*account/i.test(m)) {
    return 'Konten ini sepertinya privat atau butuh login di platform asalnya, jadi tidak bisa diambil SedotLink. Coba link publik yang bisa dibuka tanpa login.';
  }
  if (/404|not found|does not exist|deleted|removed/i.test(m)) {
    return 'Kontennya tidak ditemukan — mungkin sudah dihapus atau link-nya salah. Cek lagi link-nya ya.';
  }
  if (/403|forbidden|blocked|rate.?limit|too many requests|429/i.test(m)) {
    return 'Platform asalnya sedang membatasi akses dari server SedotLink. Coba lagi beberapa saat kemudian.';
  }
  if (/unsupported url/i.test(m)) {
    return 'Link ini belum bisa diambil — pastikan link-nya mengarah ke satu postingan/video/lagu publik, bukan halaman profil atau beranda.';
  }
  if (/no video formats|no formats|no media/i.test(m)) {
    return 'Di link ini tidak ditemukan video/audio yang bisa diunduh. Mungkin postingannya hanya teks atau medianya dari platform lain.';
  }
  return m;
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// Ambil URL eksternal (gambar/cover/halaman foto) dengan redirect terbatas.
// Host lokal/IP ditolak untuk mencegah SSRF.
function fetchExternal(rawUrl, { ua = BROWSER_UA, timeout = 20000, maxBytes = 0, headers = {} } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(rawUrl); } catch { return reject(new Error('URL tidak valid.')); }
    const host = u.hostname.toLowerCase();
    if (!/^https?:$/.test(u.protocol) || host === 'localhost' || /^(\d+\.){3}\d+$/.test(host)
      || host.endsWith('.local') || host.endsWith('.internal')) {
      return reject(new Error('URL tidak diizinkan.'));
    }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { headers: { 'User-Agent': ua, Accept: '*/*', ...headers } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 6) {
        res.resume();
        return resolve(fetchExternal(new URL(res.headers.location, u).toString(), { ua, timeout, maxBytes, headers }, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('Server asal menolak (HTTP ' + res.statusCode + ').'));
      }
      if (!maxBytes) return resolve({ res, finalUrl: u.toString() });
      const chunks = [];
      let size = 0;
      const expected = parseInt(res.headers['content-length'] || '', 10) || 0;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve({ body: Buffer.concat(chunks), headers: res.headers, finalUrl: u.toString() });
      };
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(new Error('File terlalu besar.')); return; }
        chunks.push(c);
        // Sebagian CDN lambat menutup koneksi meski body sudah lengkap.
        if (expected && size >= expected) { finish(); req.destroy(); }
      });
      res.on('end', finish);
      res.on('error', reject);
    });
    req.setTimeout(timeout, () => req.destroy(new Error('Kelamaan mengambil data.')));
    req.on('error', reject);
  });
}

function runYtDlpJson(url) {
  return new Promise((resolve, reject) => {
    // --ignore-no-formats-error: carousel foto (mis. Instagram) tetap
    // mengembalikan entries berisi thumbnail meski tidak ada format video.
    const args = [...YTDLP_EXTRA, '-J', '--no-playlist', '--no-warnings', '--no-cache-dir',
      '--ignore-no-formats-error', '--playlist-items', '1', '--socket-timeout', '20', url];
    const proc = spawn(YTDLP, args);
    let out = '', err = '';
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('Kelamaan, server platform tidak merespons.')); }, 60000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => { clearTimeout(timer); reject(new Error('yt-dlp tidak ditemukan di server: ' + e.message)); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      let parsed = null;
      try { parsed = JSON.parse(out); } catch {}
      // Carousel foto bisa keluar dengan kode error tapi JSON-nya utuh.
      if (parsed && (parsed.entries || parsed.formats || parsed.title)) return resolve(parsed);
      if (code !== 0) {
        const line = err.split('\n').filter(Boolean).pop() || 'Gagal mengambil info media.';
        return reject(new Error(line.replace(/^ERROR:\s*/, '')));
      }
      reject(new Error('Respons platform tidak bisa dibaca.'));
    });
  });
}

// --- Foto & slideshow -------------------------------------------------------
function bestImageUrl(entry) {
  if (!entry) return '';
  const thumbs = (Array.isArray(entry.thumbnails) ? entry.thumbnails : []).filter((t) => t && t.url);
  if (thumbs.length) {
    const withDims = thumbs.filter((t) => t.width && t.height);
    if (withDims.length) {
      return withDims.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0].url;
    }
    // Tanpa dimensi (mis. Instagram): hindari varian kecil s150x150/p320x320,
    // utamakan URL tanpa penanda ukuran, lalu yang terakhir.
    const full = thumbs.filter((t) => !/[sp]\d+x\d+/.test(t.url));
    return (full.length ? full[full.length - 1] : thumbs[thumbs.length - 1]).url;
  }
  if (entry.url && /\.(jpe?g|png|webp)(\?|$)/i.test(entry.url)) return entry.url;
  return '';
}

function extractImages(info) {
  if (Array.isArray(info.images) && info.images.length) {
    return [...new Set(info.images.filter(Boolean))].slice(0, 35);
  }
  const urls = [];
  const seen = new Set();
  const push = (u) => { if (u && !seen.has(u)) { seen.add(u); urls.push(u); } };
  const entries = Array.isArray(info.entries) ? info.entries : [];
  for (const e of entries) {
    if (!e) continue;
    // Lewati entry yang jelas video berdurasi di dalam carousel campuran.
    const isVideo = e.duration && Array.isArray(e.formats)
      && e.formats.some((f) => f.vcodec && f.vcodec !== 'none');
    if (isVideo) continue;
    // Entry lagu audio (mis. album Bandcamp): thumbnail-nya cover,
    // bukan galeri foto.
    const isAudio = Array.isArray(e.formats) && e.formats.length
      && e.formats.every((f) => !f.vcodec || f.vcodec === 'none');
    if (isAudio) continue;
    push(bestImageUrl(e));
  }
  if (!urls.length && Array.isArray(info.formats)) {
    for (const f of info.formats) {
      if (f.url && /\.(jpe?g|png|webp)$/i.test(f.ext || '')) push(f.url);
    }
  }
  // Satu thumbnail video biasa bukan galeri foto.
  return urls.length > 1 || entries.length ? urls.slice(0, 35) : [];
}

// --- Live Photo TikTok ------------------------------------------------------
// Slide foto yang bergerak (live photo) membawa klip pendek pendamping foto
// diamnya. Data web TikTok (imagePost) untuk foto biasa hanya berisi
// imageURL; pada slide live, klipnya dicari dari field video/live di item
// gambarnya (bentuknya bisa string, {urlList}, {playAddr:{urlList}}, dll),
// dan bila data web tidak membawanya, dilengkapi dari API mobile aweme
// detail (jalur yang sama dengan yang dipakai yt-dlp untuk data aplikasi).
function urlFromField(v) {
  if (!v) return '';
  if (typeof v === 'string') return /^https?:\/\//.test(v) ? v : '';
  if (Array.isArray(v)) {
    for (const x of v) { const u = urlFromField(x); if (u) return u; }
    return '';
  }
  if (typeof v === 'object') {
    for (const k of ['urlList', 'url_list', 'url', 'playAddr', 'play_addr',
      'downloadAddr', 'download_addr', 'playApi', 'src']) {
      const u = urlFromField(v[k]);
      if (u) return u;
    }
  }
  return '';
}

const LIVE_CLIP_KEYS = ['video', 'livePhoto', 'live_photo', 'livePhotoVideo',
  'live_photo_video', 'motionPhoto', 'motion_photo', 'motion', 'clip',
  'videoURL', 'video_url', 'videoInfo', 'video_info', 'playAddr', 'play_addr'];

// URL klip gerak dari satu item gambar (web imagePost atau API aweme).
// Field gambar diam (imageURL/display_image) sengaja tidak ikut dicari.
function findLiveClipUrl(imageItem) {
  if (!imageItem || typeof imageItem !== 'object') return '';
  for (const k of LIVE_CLIP_KEYS) {
    const u = urlFromField(imageItem[k]);
    // Klip harus berkas video, bukan gambar diam lain.
    if (u && !/\.(jpe?g|png|webp)(\?|$)/i.test(u)) return u;
  }
  return '';
}

// Daftar klip live sejajar daftar foto ('' = foto diam biasa).
function extractLiveClips(info) {
  const images = extractImages(info);
  const clips = Array.isArray(info.liveClips) ? info.liveClips : [];
  return images.map((_, i) => clips[i] || '');
}

// API mobile TikTok (multi/aweme/detail) seperti jalur aplikasi yt-dlp:
// sebagian data slide live hanya ada di sini, tidak di halaman web.
// Gagal diam-diam saja; foto diamnya tetap bisa diunduh seperti biasa.
function fetchTikTokAwemeLiveClips(awemeId, imageCount) {
  return new Promise((resolve) => {
    if (!/^\d{10,}$/.test(String(awemeId || ''))) return resolve([]);
    const now = Math.floor(Date.now() / 1000);
    const rand = (n) => Array.from({ length: n },
      () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
    const query = new URLSearchParams({
      device_platform: 'android', os: 'android', ssmix: 'a',
      _rticket: String(now * 1000), channel: 'googleplay', aid: '1233',
      app_name: 'musical_ly', version_code: '350103', version_name: '35.1.3',
      manifest_version_code: '2023501030', update_version_code: '2023501030',
      ab_version: '35.1.3', resolution: '1080*2400', dpi: '420',
      device_type: 'Pixel 7', device_brand: 'Google', language: 'en',
      os_api: '29', os_version: '13', ac: 'wifi', is_pad: '0',
      current_region: 'US', app_type: 'normal', sys_region: 'US',
      timezone_name: 'America/New_York', residence: 'US', app_language: 'en',
      timezone_offset: '-14400', host_abi: 'armeabi-v7a', locale: 'en',
      ac2: 'wifi5g', uoo: '1', carrier_region: 'US', op_region: 'US',
      build_number: '35.1.3', region: 'US', ts: String(now),
      device_id: String(7250000000000000000 + Math.floor(Math.random() * 7.5e16)),
      openudid: rand(16),
    });
    const body = new URLSearchParams({
      aweme_ids: '[' + awemeId + ']', request_source: '0',
    }).toString();
    const req = https.request(
      'https://api16-normal-c-useast1a.tiktokv.com/aweme/v1/multi/aweme/detail/?' + query,
      {
        method: 'POST',
        headers: {
          'User-Agent': 'com.zhiliaoapp.musically/2023501030 (Linux; U; Android 13; en_US; Pixel 7; Build/TD1A.220804.031; Cronet/58.0.2991.0)',
          Accept: 'application/json',
          'X-Argus': '',
          Cookie: 'odin_tt=' + rand(160),
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size <= 4 * 1024 * 1024) chunks.push(c); });
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const item = data && Array.isArray(data.aweme_details) ? data.aweme_details[0] : null;
            const imgs = item && item.image_post_info && Array.isArray(item.image_post_info.images)
              ? item.image_post_info.images : [];
            const clips = imgs.map((im) => findLiveClipUrl(im));
            // Klip tunggal di level video untuk postingan satu foto live.
            if (!clips.some(Boolean) && imageCount === 1 && item && item.video) {
              const u = urlFromField(item.video.play_addr) || urlFromField(item.video.download_addr);
              if (u) clips[0] = u;
            }
            resolve(clips);
          } catch { resolve([]); }
        });
      });
    req.setTimeout(8000, () => { req.destroy(); resolve([]); });
    req.on('error', () => resolve([]));
    req.end(body);
  });
}

// Postingan foto TikTok tidak didukung yt-dlp (Unsupported URL /photo/),
// jadi baca data tertanam di halaman mobile-nya (imagePost.images).
async function fetchTikTokPhoto(url) {
  const { body, finalUrl } = await fetchExternal(url, { ua: MOBILE_UA, maxBytes: 4 * 1024 * 1024 });
  const html = body.toString('utf8');
  const m = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('Data postingan foto tidak ditemukan.');
  const data = JSON.parse(m[1]);
  let item = null;
  (function walk(o) {
    if (item || !o || typeof o !== 'object') return;
    if (o.imagePost && Array.isArray(o.imagePost.images)) { item = o; return; }
    for (const v of Object.values(o)) walk(v);
  })(data);
  if (!item) throw new Error('Postingan ini bukan postingan foto.');
  // Foto diam + klip live pendampingnya, sejajar per slide.
  const pairs = item.imagePost.images
    .map((im) => ({
      image: im && im.imageURL && Array.isArray(im.imageURL.urlList) ? im.imageURL.urlList[0] : '',
      clip: findLiveClipUrl(im),
    }))
    .filter((p) => p.image)
    .slice(0, 35);
  if (!pairs.length) throw new Error('Foto tidak ditemukan di postingan ini.');
  const images = pairs.map((p) => p.image);
  let liveClips = pairs.map((p) => p.clip);
  // Satu foto live: klipnya kadang hanya ada di field video postingan.
  if (!liveClips.some(Boolean) && pairs.length === 1 && item.video) {
    const u = urlFromField(item.video.playAddr) || urlFromField(item.video.downloadAddr);
    if (u) liveClips = [u];
  }
  // Data web tidak membawa klipnya: lengkapi dari API mobile aweme detail.
  if (!liveClips.some(Boolean)) {
    const fromApi = await fetchTikTokAwemeLiveClips(item.id, pairs.length);
    if (fromApi.some(Boolean)) {
      liveClips = pairs.map((_, i) => fromApi[i] || '');
    }
  }
  return {
    id: String(item.id || ''),
    title: item.desc || 'Postingan foto TikTok',
    uploader: (item.author && (item.author.uniqueId || item.author.nickname)) || '',
    thumbnail: images[0],
    images,
    liveClips,
    webpage_url: finalUrl,
  };
}

// Cache info singkat: endpoint foto/MP3 tidak perlu memanggil yt-dlp ulang
// untuk link yang sama dalam beberapa menit.
const infoCache = new Map();
async function getInfo(url, platform) {
  const hit = infoCache.get(url);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.info;
  let info;
  const isTikTokPhoto = platform === 'TikTok' && /\/photo\//.test(url);
  if (isTikTokPhoto) {
    const photo = await fetchTikTokPhoto(url);
    // Suara latar slideshow tetap bisa diambil lewat URL /video/ yang sama.
    let audioInfo = {};
    try { audioInfo = await runYtDlpJson(url.replace('/photo/', '/video/')); } catch {}
    info = { ...audioInfo, ...photo, formats: audioInfo.formats || [], duration: audioInfo.duration || null };
  } else {
    try {
      info = await runYtDlpJson(url);
    } catch (e) {
      // Link pendek TikTok bisa mengarah ke postingan foto.
      if (platform !== 'TikTok') throw e;
      const photo = await fetchTikTokPhoto(url);
      info = { ...photo, formats: [] };
    }
    // Postingan foto (termasuk live photo) yang datang lewat link pendek
    // atau /video/: yt-dlp hanya memberi audio latarnya, tanpa galeri.
    // Tandanya tidak ada format video; lengkapi foto + klip live-nya
    // dari data halaman, format audio yt-dlp dipertahankan.
    const hasVideoFormat = (info.formats || []).some(
      (f) => f.vcodec && f.vcodec !== 'none' && f.width);
    if (platform === 'TikTok' && !extractImages(info).length && !hasVideoFormat) {
      try {
        const photo = await fetchTikTokPhoto(url);
        info = { ...info, ...photo, formats: info.formats || [] };
      } catch {}
    }
  }
  infoCache.set(url, { at: Date.now(), info });
  if (infoCache.size > 60) infoCache.delete(infoCache.keys().next().value);
  return info;
}

// Pratinjau: file video aslinya distream lewat /api/preview di server ini
// (URL CDN langsung, mis. TikTok, menolak hotlink tanpa cookie sesi).
// Tiga jalur, urut prioritas:
// 1. Format tunggal video+audio bermetadata lengkap (TikTok, Streamable,
//    VK, Telegram): utamakan MP4 H.264 bitrate terendah biar hemat kuota.
// 2. Format tunggal MP4 bermetadata codec KOSONG: Instagram dan Odysee
//    memberi file gabungan H.264+AAC tanpa vcodec/acodec/width di info
//    yt-dlp (video DASH-nya terpisah VP9 + audio). Dulu jalur ini ditolak
//    pickPreviewFormat sehingga preview_url IG kosong dan pemutar tidak
//    muncul sama sekali, padahal file-nya bisa diputar browser.
// 3. Video+audio terpisah saja (DASH): digabung ffmpeg saat pratinjau
//    (copy bila H.264+AAC, transcode ringan bila bukan) ke MP4 terfragmentasi.
const PREVIEW_SELECTOR = 'worst[ext=mp4][vcodec^=h264][acodec!=none][width>0]/worst[ext=mp4][acodec!=none][width>0]/best[ext=mp4][acodec!=none]/best';

function formatsOf(info) {
  let formats = Array.isArray(info.formats) ? info.formats : [];
  // Playlist/album (mis. Bandcamp): format ada di entry pertama.
  if (!formats.length && Array.isArray(info.entries)) {
    const first = info.entries.find((e) => e && Array.isArray(e.formats) && e.formats.length);
    if (first) formats = first.formats;
  }
  return formats;
}

function pickPreviewPlan(formats) {
  const usable = formats.filter((f) => f.url && !/m3u8/i.test(f.protocol || ''));
  const combined = usable.filter((f) => f.width && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none');
  if (combined.length) {
    const score = (f) => [
      f.ext === 'mp4' ? 0 : 1,
      /^(h264|avc)/.test(f.vcodec || '') ? 0 : 1,
      f.tbr || 1e9,
    ];
    const format = combined.sort((a, b) => {
      const sa = score(a), sb = score(b);
      return sa[0] - sb[0] || sa[1] - sb[1] || sa[2] - sb[2];
    })[0];
    return { kind: 'single', format, height: format.height || null };
  }
  const unknown = usable.filter((f) => /^(mp4|webm|mov)$/i.test(f.ext || '') && !f.vcodec && !f.acodec);
  if (unknown.length) {
    const format = unknown.sort((a, b) => {
      const ea = a.ext === 'mp4' ? 0 : 1, eb = b.ext === 'mp4' ? 0 : 1;
      return ea - eb || (a.filesize || a.filesize_approx || 1e18) - (b.filesize || b.filesize_approx || 1e18);
    })[0];
    return { kind: 'single', format, height: format.height || null };
  }
  const videoOnly = usable.filter((f) => f.width && f.vcodec && f.vcodec !== 'none' && f.acodec === 'none');
  const audioOnly = usable.filter((f) => f.acodec && f.acodec !== 'none' && f.vcodec === 'none');
  if (videoOnly.length && audioOnly.length && HAS_FFMPEG) {
    // Resolusi pratinjau: lebar <=854, bitrate moderat (<=900 kbps bila ada),
    // utamakan H.264 agar bisa copy tanpa transcode.
    const capped = videoOnly.filter((f) => f.width <= 854);
    const pool = capped.length ? capped : videoOnly;
    const video = pool.sort((a, b) => {
      const ha = /^(h264|avc)/.test(a.vcodec || '') ? 0 : 1;
      const hb = /^(h264|avc)/.test(b.vcodec || '') ? 0 : 1;
      if (ha !== hb) return ha - hb;
      const ta = a.tbr || 1e9, tb = b.tbr || 1e9;
      const overA = ta > 900 ? 1 : 0, overB = tb > 900 ? 1 : 0;
      if (overA !== overB) return overA - overB;
      return overA ? ta - tb : tb - ta;
    })[0];
    const audio = audioOnly.sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))[0];
    return { kind: 'merge', video, audio, height: video.height || null };
  }
  if (videoOnly.length && !audioOnly.length) {
    // Konten memang tanpa trek audio: pratinjau video saja tetap berguna.
    const format = videoOnly.sort((a, b) => (a.tbr || 1e9) - (b.tbr || 1e9))[0];
    return { kind: 'single', format, height: format.height || null };
  }
  return null;
}

function summarize(info, platform, sourceUrl) {
  const formats = formatsOf(info);
  const heights = [...new Set(formats.map((f) => f.height).filter((h) => h && h >= 144))].sort((a, b) => b - a);
  // Sebagian platform (Odysee/Mixcloud/Imgur/Bandcamp) formatnya tidak
  // membawa metadata codec/height lengkap, jadi deteksi dilonggarkan
  // berdasarkan ekstensi & vcodec agar tombol unduh tetap muncul.
  const hasAudio = formats.some((f) => (f.acodec && f.acodec !== 'none')
    || /^(mp3|m4a|ogg|opus|wav|aac|flac)$/i.test(f.ext || '')
    || (f.vcodec === 'none' && f.url));
  let hasVideo = formats.some((f) => (f.vcodec && f.vcodec !== 'none')
    || /^(mp4|webm|mov|mkv|gifv)$/i.test(f.ext || '') && f.vcodec !== 'none'
    || f.height);
  // Odysee/lbry kadang info-nya tanpa daftar format (kena rate-limit)
  // padahal unduhannya jalan; beri tombol video bila jelas konten video
  // berdurasi dan bukan postingan foto.
  if (!hasVideo && !formats.length && info._type === 'video' && info.duration
    && !extractImages(info).length) hasVideo = true;
  const preview = pickPreviewPlan(formats);
  const images = extractImages(info);
  // Odysee/lbry kadang info-nya tanpa daftar format padahal stream-nya
  // jalan lewat selector umum di /api/preview; pemutar tetap ditampilkan.
  const previewFallback = !preview && !formats.length && info._type === 'video'
    && info.duration && !images.length;
  return {
    preview_url: (preview || previewFallback) && sourceUrl ? '/api/preview?url=' + encodeURIComponent(sourceUrl) : '',
    preview_height: preview ? preview.height : null,
    // Galeri foto/slideshow: thumbnail & unduhan lewat proxy /api/photo
    // agar tidak kena hotlink/CORS dan nama file rapi. Slide live photo
    // ditandai live + tombol unduh live photo-nya sendiri.
    images: sourceUrl ? images.map((_, i) => {
      const live = !!extractLiveClips(info)[i];
      return {
        thumb: '/api/photo?inline=1&i=' + i + '&url=' + encodeURIComponent(sourceUrl),
        download: '/api/photo?i=' + i + '&url=' + encodeURIComponent(sourceUrl),
        live,
        live_download: live
          ? '/api/livephoto?i=' + i + '&url=' + encodeURIComponent(sourceUrl) : '',
      };
    }) : [],
    image_count: images.length,
    hasLivePhoto: extractLiveClips(info).some(Boolean),
    live_count: extractLiveClips(info).filter(Boolean).length,
    platform,
    id: info.id ? String(info.id) : '',
    webpage_url: info.webpage_url || info.original_url || '',
    title: info.title || 'Tanpa judul',
    uploader: info.uploader || info.channel || info.uploader_id || '',
    thumbnail: info.thumbnail || (info.thumbnails && info.thumbnails.length ? info.thumbnails[info.thumbnails.length - 1].url : ''),
    duration: info.duration || null,
    heights: heights.slice(0, 6),
    hasAudio,
    hasVideo,
  };
}

function formatSelector(kind, height) {
  if (kind === 'audio' || kind === 'mp3') return 'bestaudio[ext=m4a]/bestaudio/best';
  // Di serverless video+audio terpisah tidak bisa digabung ke stdout,
  // jadi pilih format tunggal terbaik yang sudah berisi audio.
  if (!CAN_MERGE) {
    if (height) return `best[height<=${height}][ext=mp4]/best[height<=${height}]/best`;
    return 'best[ext=mp4]/best';
  }
  if (height) return `bestvideo[height<=${height}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${height}]/best`;
  return 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best';
}

function safeFilename(name, ext) {
  // Semua file unduhan diawali "SedotLink - " (permintaan Bupati),
  // tanpa dobel bila judulnya sudah diawali begitu.
  let base = (name || '').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
  base = base.replace(/^sedotlink\s*-\s*/i, '').trim().slice(0, 80).trim();
  if (!base || /^sedotlink$/i.test(base)) return `SedotLink.${ext}`;
  return `SedotLink - ${base}.${ext}`;
}

// --- Motion Photo (live photo Android) --------------------------------------
// Satu file JPEG dengan video MP4 tertanam di ekornya + metadata XMP
// GCamera (MotionPhoto/MicroVideo) agar Google Photos & galeri Android
// mengenalinya sebagai foto bergerak, bukan foto diam atau video terpisah.
function buildMotionPhoto(jpeg, mp4, presentationTimestampUs = 1500000) {
  if (!(jpeg[0] === 0xff && jpeg[1] === 0xd8)) throw new Error('Foto bukan JPEG.');
  if (mp4.length < 8 || mp4.toString('ascii', 4, 8) !== 'ftyp') {
    throw new Error('Klip bukan MP4.');
  }
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="SedotLink">'
    + '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    + '<rdf:Description rdf:about=""'
    + ' xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"'
    + ' xmlns:Container="http://ns.google.com/photos/1.0/container/"'
    + ' xmlns:Item="http://ns.google.com/photos/1.0/container/item/"'
    + ' GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1"'
    + ' GCamera:MotionPhotoPresentationTimestampUs="' + presentationTimestampUs + '"'
    + ' GCamera:MicroVideo="1" GCamera:MicroVideoVersion="1"'
    + ' GCamera:MicroVideoOffset="' + mp4.length + '">'
    + '<Container:Directory><rdf:Seq>'
    + '<rdf:li rdf:parseType="Resource">'
    + '<Item:Mime>image/jpeg</Item:Mime><Item:Semantic>Primary</Item:Semantic>'
    + '<Item:Length>0</Item:Length><Item:Padding>0</Item:Padding></rdf:li>'
    + '<rdf:li rdf:parseType="Resource">'
    + '<Item:Mime>video/mp4</Item:Mime><Item:Semantic>MotionPhoto</Item:Semantic>'
    + '<Item:Length>' + mp4.length + '</Item:Length><Item:Padding>0</Item:Padding></rdf:li>'
    + '</rdf:Seq></Container:Directory>'
    + '</rdf:Description></rdf:RDF></x:xmpmeta>';
  const xmpBuf = Buffer.from('http://ns.adobe.com/xap/1.0/\0' + xmp, 'utf8');
  const segLen = xmpBuf.length + 2;
  if (segLen > 0xffff) throw new Error('Metadata XMP terlalu besar.');
  const app1 = Buffer.alloc(4 + xmpBuf.length);
  app1[0] = 0xff; app1[1] = 0xe1;
  app1.writeUInt16BE(segLen, 2);
  xmpBuf.copy(app1, 4);
  // Buang segmen XMP lama (bila ada) agar tidak ada dua metadata bertabrakan,
  // segmen APP lain (EXIF dll) dipertahankan.
  let rest = jpeg.subarray(2);
  for (;;) {
    if (rest.length < 4 || rest[0] !== 0xff || rest[1] < 0xe0 || rest[1] > 0xef) break;
    const len = rest.readUInt16BE(2);
    if (len < 2 || 2 + len > rest.length) break;
    const isXmp = rest[1] === 0xe1
      && rest.subarray(4, 4 + 28).toString('latin1') === 'http://ns.adobe.com/xap/1.0/';
    if (!isXmp) break;
    rest = rest.subarray(2 + len);
  }
  return Buffer.concat([jpeg.subarray(0, 2), app1, rest, mp4]);
}

// ZIP sederhana tanpa kompresi (store) untuk fallback pasangan foto+klip.
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function buildZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // nama UTF-8
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, f.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(f.data.length, 20);
    central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + f.data.length;
  }
  const centralSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

// Jalankan ffmpeg atas file sementara; kembalikan buffer hasil + stderr.
function ffmpegFile(args, outExt) {
  return new Promise((resolve, reject) => {
    const outPath = path.join(os.tmpdir(),
      'sedotlink-live-' + Date.now() + '-' + Math.random().toString(36).slice(2) + outExt);
    const proc = spawn(FFMPEG, [...args, '-y', outPath]);
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill('SIGKILL'); }, 50000);
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        fs.unlink(outPath, () => {});
        return reject(new Error('Prosesnya kelamaan (lebih dari 50 detik). Coba file yang lebih kecil/pendek.'));
      }
      let data = null;
      try { data = fs.readFileSync(outPath); } catch {}
      fs.unlink(outPath, () => {});
      if (code !== 0 || !data || !data.length) {
        return reject(new Error(err.split('\n').filter(Boolean).pop() || 'ffmpeg gagal.'));
      }
      resolve({ data, stderr: err });
    });
  });
}
function tmpFile(buf, ext) {
  const p = path.join(os.tmpdir(),
    'sedotlink-live-' + Date.now() + '-' + Math.random().toString(36).slice(2) + ext);
  fs.writeFileSync(p, buf);
  return p;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 100000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

// --- Converter: probe & rencana konversi -----------------------------------
// Jenis file ditentukan dari isi lewat ffmpeg (tidak ada ffprobe di
// serverless): parse daftar stream dari stderr `ffmpeg -i`.
function probeMedia(filePath) {
  return new Promise((resolve) => {
    const proc = spawn(FFMPEG, ['-hide_banner', '-i', filePath]);
    let err = '';
    const timer = setTimeout(() => { proc.kill('SIGKILL'); resolve(null); }, 20000);
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', () => { clearTimeout(timer); resolve(null); });
    proc.on('close', () => {
      clearTimeout(timer);
      const durMatch = /Duration: (\d+):(\d+):([\d.]+)/.exec(err);
      const duration = durMatch
        ? (+durMatch[1]) * 3600 + (+durMatch[2]) * 60 + parseFloat(durMatch[3]) : null;
      let videoCodec = '', audioCodec = '', width = 0, height = 0;
      for (const line of err.split('\n')) {
        const v = /Stream #\d+:\d+.*: Video: ([a-z0-9_]+)/i.exec(line);
        if (v && !/attached pic/i.test(line)) {
          videoCodec = v[1].toLowerCase();
          const dims = /(\d{2,5})x(\d{2,5})/.exec(line);
          if (dims) { width = +dims[1]; height = +dims[2]; }
        }
        const a = /Stream #\d+:\d+.*: Audio: ([a-z0-9_]+)/i.exec(line);
        if (a) audioCodec = a[1].toLowerCase();
      }
      if (!videoCodec && !audioCodec) return resolve(null);
      const IMAGE_CODECS = ['png', 'mjpeg', 'webp', 'bmp', 'tiff', 'jpeg2000', 'avif', 'heic', 'heif'];
      let kind;
      if (videoCodec === 'gif') kind = 'video';
      else if (videoCodec && IMAGE_CODECS.includes(videoCodec) && !audioCodec
        && (!duration || duration < 1)) kind = 'photo';
      else if (videoCodec) kind = 'video';
      else kind = 'audio';
      resolve({ kind, videoCodec, audioCodec, width, height, duration });
    });
  });
}

// Opsi converter dari form: semua divalidasi & dibatasi di sini.
function parseConvertOpts(fields) {
  const num = (v, min, max, dflt) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
  };
  const pick = (v, allowed, dflt) => (allowed.includes(String(v)) ? String(v) : dflt);
  return {
    start: num(fields.start, 0, 36000, 0),
    dur: num(fields.dur, 0, 36000, 0), // 0 = sampai habis
    res: pick(fields.res, ['0', '1080', '720', '480', '360'], '0'),
    // Target ukuran video MB: pilihan 5/10/16/25 atau custom 1–50.
    targetmb: String(Math.round(num(fields.targetmb, 0, 50, 0) * 10) / 10),
    // Kompres foto target KB (50–5000) + format hasil.
    targetkb: Math.round(num(fields.targetkb, 10, 5000, 200)),
    format: pick(fields.format, ['jpg', 'webp'], 'jpg'),
    gifw: pick(fields.gifw, ['320', '480', '640'], '480'),
    giffps: pick(fields.giffps, ['8', '12', '15', '24'], '12'),
    bitrate: pick(fields.bitrate, ['128', '192', '320'], '192'),
    channels: pick(fields.channels, ['0', '1', '2'], '0'),
    loudnorm: fields.loudnorm === '1',
    width: pick(fields.width, ['0', '320', '640', '800', '1080', '1600'], '0'),
    quality: Math.round(num(fields.quality, 40, 100, 85)),
    frameat: num(fields.frameat, 0, 36000, 1),
  };
}

function enhancePlan(probe, factor) {
  const w = probe.width || 0;
  const scale = w && w * factor > 4096
    ? 'scale=4096:-2:flags=lanczos'
    : `scale=iw*${factor}:ih*${factor}:flags=lanczos`;
  return { ext: 'jpg', mime: 'image/jpeg', args: [
    '-frames:v', '1',
    '-vf', `hqdn3d=2:1.5:3:2.25,${scale},unsharp=5:5:0.9:5:5:0.0`,
    '-q:v', '3', '-f', 'image2'] };
}

function convertPlan(probe, target, opts = {}) {
  const o = { ...parseConvertOpts({}), ...opts };
  const needAudio = () => probe.audioCodec
    ? null : { error: 'File ini tidak punya suara, jadi tidak bisa diubah jadi audio.' };
  // Argumen sebelum -i (potong mulai) dan sesudahnya (durasi).
  const pre = o.start > 0 ? ['-ss', String(o.start)] : [];
  const trim = o.dur > 0 ? ['-t', String(o.dur)] : [];
  const effDur = probe.duration
    ? Math.max(0.1, Math.min(probe.duration - o.start, o.dur > 0 ? o.dur : Infinity)) : null;
  const RES = { '1080': [1920, 1080], '720': [1280, 720], '480': [854, 480], '360': [640, 360] };
  const scaleVf = () => {
    const r = RES[o.res];
    return r
      ? `scale=w='min(${r[0]},iw)':h='min(${r[1]},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`
      : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  };
  const audioFx = () => {
    const parts = [];
    if (o.loudnorm) parts.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    return parts.length ? ['-af', parts.join(',')] : [];
  };
  const chan = () => (o.channels === '0' ? [] : ['-ac', o.channels]);
  const audioOut = (codecArgs, ext, mime, fmt) => ({
    ext, mime, preArgs: pre,
    args: [...trim, '-vn', ...audioFx(), ...chan(), ...codecArgs, '-f', fmt],
  });
  const videoOut = (codecArgs, ext, mime, fmt, extra = {}) => ({
    ext, mime, preArgs: pre,
    args: [...trim, '-map', '0:v:0', '-map', '0:a?', '-vf', scaleVf(), ...codecArgs, '-f', fmt],
    ...extra,
  });
  const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k'];
  const photoScale = () => (o.width === '0' ? [] : ['-vf', `scale='min(${o.width},iw)':-2`]);
  const jpgQ = () => String(Math.max(2, Math.round(31 - (o.quality / 100) * 29)));

  const plans = {
    // --- Dari video ---
    'video:mp3': () => needAudio() || audioOut(
      ['-c:a', 'libmp3lame', '-b:a', o.bitrate + 'k'], 'mp3', 'audio/mpeg', 'mp3'),
    'video:mp3cover': () => needAudio() || {
      ext: 'mp3', mime: 'audio/mpeg',
      // Dua input file yang sama: audio + satu frame jadi cover.
      buildArgs: (inPath) => [
        ...pre, '-i', inPath, '-ss', String(Math.max(o.start, o.frameat)), '-i', inPath,
        ...trim, '-map', '0:a:0', '-map', '1:v:0',
        '-vf', "scale='min(720,iw)':-2", '-frames:v:1', '1',
        ...audioFx(), ...chan(),
        '-c:a', 'libmp3lame', '-b:a', o.bitrate + 'k', '-c:v', 'mjpeg',
        '-id3v2_version', '3',
        '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)',
        '-f', 'mp3'],
    },
    'video:m4a': () => needAudio() || audioOut(
      ['-c:a', 'aac', '-b:a', o.bitrate + 'k'], 'm4a', 'audio/mp4', 'ipod'),
    'video:flac': () => needAudio() || audioOut(['-c:a', 'flac'], 'flac', 'audio/flac', 'flac'),
    'video:wav': () => needAudio() || audioOut(['-c:a', 'pcm_s16le'], 'wav', 'audio/wav', 'wav'),
    'video:mp4': () => {
      if (o.targetmb !== '0') {
        if (!effDur) return { error: 'Durasi video tidak terbaca, target ukuran tidak bisa dihitung.' };
        const totalKbps = (parseFloat(o.targetmb) * 8 * 1024 * 0.94) / effDur;
        const audioKbps = probe.audioCodec ? Math.min(128, Math.max(48, totalKbps * 0.15)) : 0;
        const videoKbps = Math.max(80, Math.floor(totalKbps - audioKbps));
        return videoOut(['-c:v', 'libx264', '-preset', 'veryfast',
          '-b:v', videoKbps + 'k', '-maxrate', videoKbps + 'k',
          '-bufsize', (videoKbps * 2) + 'k', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', Math.round(audioKbps) + 'k',
          '-movflags', '+faststart'], 'mp4', 'video/mp4', 'mp4');
      }
      return videoOut([...x264, '-movflags', '+faststart'], 'mp4', 'video/mp4', 'mp4');
    },
    'video:mp4mute': () => ({
      ext: 'mp4', mime: 'video/mp4', preArgs: pre,
      args: [...trim, '-map', '0:v:0', '-an', '-vf', scaleVf(),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', '-f', 'mp4'],
    }),
    'video:webm': () => videoOut(['-c:v', 'libvpx', '-b:v', '0', '-crf', '32',
      '-deadline', 'good', '-cpu-used', '3', '-c:a', 'libvorbis', '-q:a', '4'],
      'webm', 'video/webm', 'webm'),
    'video:mkv': () => videoOut(x264, 'mkv', 'video/x-matroska', 'matroska'),
    'video:mov': () => videoOut(x264, 'mov', 'video/quicktime', 'mov'),
    'video:avi': () => videoOut(['-c:v', 'mpeg4', '-q:v', '4',
      '-c:a', 'libmp3lame', '-b:a', '160k'], 'avi', 'video/x-msvideo', 'avi'),
    'video:gif': () => ({
      ext: 'gif', mime: 'image/gif', preArgs: pre,
      args: ['-t', String(o.dur > 0 ? o.dur : 15), '-vf',
        `fps=${o.giffps},scale='min(${o.gifw},iw)':-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse`,
        '-loop', '0', '-f', 'gif'],
    }),
    'video:asticker': () => ({
      ext: 'webp', mime: 'image/webp', preArgs: pre,
      args: ['-t', String(o.dur > 0 ? o.dur : 3), '-vf',
        'fps=15,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
        '-c:v', 'libwebp', '-quality', '80', '-loop', '0', '-an', '-f', 'webp'],
    }),
    'video:frame': () => ({
      ext: 'jpg', mime: 'image/jpeg', preArgs: ['-ss', String(o.frameat)],
      args: ['-frames:v', '1', ...photoScale(), '-q:v', jpgQ(), '-f', 'image2'],
    }),
    // --- Dari audio ---
    'audio:mp3': () => audioOut(
      ['-c:a', 'libmp3lame', '-b:a', o.bitrate + 'k'], 'mp3', 'audio/mpeg', 'mp3'),
    'audio:m4a': () => audioOut(
      ['-c:a', 'aac', '-b:a', o.bitrate + 'k'], 'm4a', 'audio/mp4', 'ipod'),
    'audio:aac': () => audioOut(
      ['-c:a', 'aac', '-b:a', o.bitrate + 'k'], 'aac', 'audio/aac', 'adts'),
    'audio:wav': () => audioOut(['-c:a', 'pcm_s16le'], 'wav', 'audio/wav', 'wav'),
    'audio:ogg': () => audioOut(['-c:a', 'libvorbis', '-q:a', '5'], 'ogg', 'audio/ogg', 'ogg'),
    'audio:opus': () => audioOut(
      ['-c:a', 'libopus', '-b:a', o.bitrate + 'k'], 'opus', 'audio/opus', 'opus'),
    'audio:flac': () => audioOut(['-c:a', 'flac'], 'flac', 'audio/flac', 'flac'),
    'audio:aiff': () => audioOut(['-c:a', 'pcm_s16be'], 'aiff', 'audio/aiff', 'aiff'),
    // --- Dari foto ---
    'photo:jpg': () => ({ ext: 'jpg', mime: 'image/jpeg',
      args: ['-frames:v', '1', ...photoScale(), '-q:v', jpgQ(), '-f', 'image2'] }),
    'photo:png': () => ({ ext: 'png', mime: 'image/png',
      args: ['-frames:v', '1', ...photoScale(), '-f', 'image2'] }),
    'photo:webp': () => ({ ext: 'webp', mime: 'image/webp',
      args: ['-frames:v', '1', ...photoScale(), '-c:v', 'libwebp',
        '-quality', String(o.quality), '-f', 'webp'] }),
    'photo:bmp': () => ({ ext: 'bmp', mime: 'image/bmp',
      args: ['-frames:v', '1', ...photoScale(), '-c:v', 'bmp', '-f', 'image2'] }),
    'photo:tiff': () => ({ ext: 'tiff', mime: 'image/tiff',
      args: ['-frames:v', '1', ...photoScale(), '-c:v', 'tiff', '-f', 'image2'] }),
    'photo:ico': () => ({ ext: 'ico', mime: 'image/x-icon',
      args: ['-frames:v', '1',
        '-vf', 'scale=256:256:force_original_aspect_ratio=decrease',
        '-f', 'ico'] }),
    'photo:pdf': () => ({ ext: 'pdf', mime: 'application/pdf', pdfWrap: true,
      args: ['-frames:v', '1', ...photoScale(), '-q:v', jpgQ(), '-f', 'image2'] }),
    // Jernihkan: kurangi noise, perbesar lanczos, tajamkan. Detail yang
    // sudah hilang tidak bisa dikarang kembali, tapi hasil lebih besar
    // dan lebih tegas. Lebar hasil dibatasi 4096 px.
    'photo:jernih2': () => enhancePlan(probe, 2),
    'photo:jernih4': () => enhancePlan(probe, 4),
    'photo:sticker': () => ({ ext: 'webp', mime: 'image/webp', args: [
      '-frames:v', '1',
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      '-c:v', 'libwebp', '-quality', '90', '-f', 'webp'] }),
  };
  const make = plans[probe.kind + ':' + target];
  if (!make) {
    const label = { video: 'video', audio: 'audio', photo: 'foto' }[probe.kind];
    return { error: 'Hasil konversi itu tidak cocok untuk file ' + label + '. Pilih format hasil yang lain ya.' };
  }
  return make();
}

// PDF satu halaman berisi JPEG (ffmpeg static tidak punya muxer PDF,
// jadi dibungkus manual: DCTDecode, valid dibuka di mana saja).
function buildPdfFromJpeg(jpeg, width, height) {
  const w = width || 800, h = height || 600;
  const objs = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  objs[3] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] `
    + '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>';
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
  // Susun sebagai Buffer agar offset byte persis.
  const parts = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let length = parts[0].length;
  const offs = [];
  const addObj = (n, chunks) => {
    offs[n] = length;
    const head = Buffer.from(`${n} 0 obj\n`, 'latin1');
    const tail = Buffer.from('\nendobj\n', 'latin1');
    parts.push(head, ...chunks, tail);
    length += head.length + tail.length
      + chunks.reduce((s, c) => s + c.length, 0);
  };
  addObj(1, [Buffer.from(objs[1], 'latin1')]);
  addObj(2, [Buffer.from(objs[2], 'latin1')]);
  addObj(3, [Buffer.from(objs[3], 'latin1')]);
  addObj(4, [
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} `
      + '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode '
      + `/Length ${jpeg.length} >>\nstream\n`, 'latin1'),
    jpeg,
    Buffer.from('\nendstream', 'latin1'),
  ]);
  addObj(5, [Buffer.from(
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, 'latin1')]);
  const xrefAt = length;
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (let n = 1; n <= 5; n++) {
    xref += String(offs[n]).padStart(10, '0') + ' 00000 n \n';
  }
  xref += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}

// --- Foto profil HD ---------------------------------------------------------
const PROFILE_PLATFORMS = ['TikTok', 'Instagram', 'X', 'Facebook', 'Telegram'];

function parseProfileInput(platformSel, input) {
  const raw = String(input || '').trim();
  if (!raw) return { error: 'Tempel link profil atau ketik username-nya dulu.' };
  let platform = PROFILE_PLATFORMS.find(
    (p) => p.toLowerCase() === String(platformSel || '').trim().toLowerCase()) || '';
  let username = '';
  if (/^https?:\/\//i.test(raw)) {
    let u;
    try { u = new URL(raw); } catch { return { error: 'Link profil tidak valid.' }; }
    const host = u.hostname.toLowerCase();
    if (hostMatches(host, BLOCKED_HOSTS)) return { error: 'YouTube tidak didukung di SedotLink.' };
    const segs = u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    if (hostMatches(host, ['tiktok.com'])) { platform = 'TikTok'; username = (segs[0] || '').replace(/^@/, ''); }
    else if (hostMatches(host, ['instagram.com'])) {
      platform = 'Instagram';
      username = ['p', 'reel', 'reels', 'stories', 'explore'].includes(segs[0]) ? '' : (segs[0] || '');
    } else if (hostMatches(host, ['x.com', 'twitter.com'])) {
      platform = 'X';
      username = ['home', 'explore', 'search', 'i', 'notifications'].includes(segs[0]) ? '' : (segs[0] || '');
    } else if (hostMatches(host, ['facebook.com', 'fb.com'])) {
      platform = 'Facebook';
      username = u.searchParams.get('id') || (segs[0] === 'profile.php' ? '' : (segs[0] || ''));
      if (segs[0] === 'pages' && segs[2]) username = segs[2];
    } else if (hostMatches(host, ['t.me', 'telegram.me'])) {
      platform = 'Telegram';
      username = ['joinchat', 'addstickers', 'share'].includes(segs[0]) ? '' : (segs[0] || '');
      if (segs[0] === 's' && segs[1]) username = segs[1];
    } else {
      return { error: 'Foto profil baru didukung untuk TikTok, Instagram, X, Facebook, dan Telegram.' };
    }
  } else {
    username = raw.replace(/^@/, '').trim();
  }
  if (!platform) return { error: 'Pilih platform-nya dulu, atau tempel link profil lengkapnya.' };
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(username)) {
    return { error: 'Username profil tidak terbaca. Tempel link profilnya, mis. tiktok.com/@nama.' };
  }
  return { platform, username };
}

function imageDims(buf) {
  try {
    if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF'
      && buf.toString('ascii', 8, 12) === 'WEBP') {
      const type = buf.toString('ascii', 12, 16);
      if (type === 'VP8X') {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      }
      if (type === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
      }
      if (type === 'VP8 ') {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
    }
    if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) { // JPEG: cari segmen SOF
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return { width: 0, height: 0 };
}

function unescapeJsonUrl(s) {
  return String(s || '')
    .replace(/\\u002F/gi, '/').replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&').replace(/&amp;/g, '&');
}

async function fetchText(url, opts = {}) {
  const { body } = await fetchExternal(url, { maxBytes: 3 * 1024 * 1024, timeout: 20000, ...opts });
  return body.toString('utf8');
}

function ogImage(html) {
  const m = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html)
    || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html)
    || /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i.exec(html);
  return m ? unescapeJsonUrl(m[1]) : '';
}
function ogTitle(html) {
  const m = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  return m ? unescapeJsonUrl(m[1]).slice(0, 120) : '';
}

// Kandidat URL foto profil per platform, urut dari yang paling besar
// harapannya. Semuanya diverifikasi nyata (diunduh + dimensi dibaca),
// yang terbesar yang menang; tidak ada klaim HD tanpa bukti dimensi.
async function profileCandidates(platform, username) {
  const urls = [];
  let name = '';
  const push = (u) => { if (u && /^https?:\/\//.test(u) && !urls.includes(u)) urls.push(u); };
  const tryPage = async (url, opts) => {
    try { return await fetchText(url, opts); } catch { return ''; }
  };
  if (platform === 'TikTok') {
    const html = await tryPage('https://www.tiktok.com/@' + username);
    name = ogTitle(html);
    for (const key of ['avatarLarger', 'avatarMedium', 'avatarThumb']) {
      const m = new RegExp('"' + key + '":"([^"]+)"').exec(html);
      if (m) push(unescapeJsonUrl(m[1]));
    }
    push(ogImage(html));
  } else if (platform === 'Instagram') {
    try {
      const { body } = await fetchExternal(
        'https://www.instagram.com/api/v1/users/web_profile_info/?username=' + encodeURIComponent(username),
        { maxBytes: 1024 * 1024, headers: { 'X-IG-App-ID': '936619743392459' } });
      const user = JSON.parse(body.toString('utf8')).data.user;
      name = user.full_name || '';
      push(user.profile_pic_url_hd);
      push(user.profile_pic_url);
    } catch {}
    try {
      const { body } = await fetchExternal(
        'https://www.instagram.com/' + encodeURIComponent(username) + '/?__a=1&__d=dis',
        { maxBytes: 1024 * 1024, headers: { 'X-IG-App-ID': '936619743392459' } });
      const user = (JSON.parse(body.toString('utf8')).graphql || {}).user || {};
      if (!name) name = user.full_name || '';
      push(user.profile_pic_url_hd);
      push(user.profile_pic_url);
    } catch {}
    const html = await tryPage('https://www.instagram.com/' + username + '/');
    if (!name) name = ogTitle(html);
    const hd = /"profile_pic_url_hd":"([^"]+)"/.exec(html);
    if (hd) push(unescapeJsonUrl(hd[1]));
    push(ogImage(html));
    // Varian ukuran CDN IG: naikkan penanda s150x150 dsb ke 1080 bila ada.
    [...urls].forEach((u) => {
      if (/s\d+x\d+/.test(u)) push(u.replace(/s\d+x\d+/g, 's1080x1080'));
    });
  } else if (platform === 'X') {
    try {
      const { body } = await fetchExternal(
        'https://cdn.syndication.twimg.com/widgets/followbutton/info.json?screen_names='
          + encodeURIComponent(username),
        { maxBytes: 256 * 1024 });
      const info = JSON.parse(body.toString('utf8'))[0] || {};
      name = info.name || '';
      push(info.profile_image_url_https || info.profile_image_url);
    } catch {}
    const html = await tryPage(
      'https://syndication.twitter.com/srv/timeline-profile/screen-name/' + encodeURIComponent(username));
    const found = html.match(/https?:\\?\/\\?\/pbs\.twimg\.com\\?\/profile_images\\?\/[^"'\\ ]+/g) || [];
    found.forEach((u) => push(unescapeJsonUrl(u)));
    const page = await tryPage('https://x.com/' + username);
    if (!name) name = ogTitle(page);
    push(ogImage(page));
    // _400x400/_normal/_bigger adalah varian kecil; tanpa akhiran = asli.
    // Sebagian foto hanya ada varian berukuran, jadi coba keduanya.
    [...urls].forEach((u) => {
      if (!/profile_images/.test(u)) return;
      const base = u.replace(/_(400x400|normal|bigger|mini)(\.\w+)(\?|$)/, '$2$3');
      push(base);
      push(base.replace(/(\.\w+)(\?|$)/, '_400x400$1$2'));
    });
  } else if (platform === 'Facebook') {
    push('https://graph.facebook.com/' + encodeURIComponent(username) + '/picture?width=1080&height=1080');
    push('https://graph.facebook.com/' + encodeURIComponent(username) + '/picture?type=large');
    const html = await tryPage('https://www.facebook.com/' + username);
    name = ogTitle(html);
    push(ogImage(html));
  } else if (platform === 'Telegram') {
    const html = await tryPage('https://t.me/' + username);
    name = ogTitle(html);
    push(ogImage(html));
    const img = /<img[^>]+class="tgme_page_photo_image"[^>]+src="([^"]+)"/i.exec(html)
      || /<img[^>]+src="([^"]+)"[^>]+class="tgme_page_photo_image"/i.exec(html);
    if (img) push(unescapeJsonUrl(img[1]));
  }
  return { urls: urls.slice(0, 10), name };
}

const profileCache = new Map();
async function getProfilePhoto(platform, username) {
  const key = platform + ':' + username.toLowerCase();
  const hit = profileCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.result;
  const { urls, name } = await profileCandidates(platform, username);
  let best = null;
  for (const url of urls) {
    try {
      const { body, headers } = await fetchExternal(url, { maxBytes: 15 * 1024 * 1024 });
      const type = String(headers['content-type'] || '');
      if (!/^image\//.test(type) && !/\.(jpe?g|png|webp)(\?|$)/i.test(url)) continue;
      const dims = imageDims(body);
      if (!dims.width) continue;
      const area = dims.width * dims.height;
      if (!best || area > best.area) {
        best = {
          buffer: body, area, width: dims.width, height: dims.height,
          contentType: /^image\//.test(type) ? type.split(';')[0] : 'image/jpeg',
          name,
        };
      }
      if (best.width >= 1080) break; // sudah HD, tidak perlu coba sisanya
    } catch {}
  }
  if (!best) {
    throw new Error('Foto profil ' + platform + ' @' + username + ' tidak bisa diambil. '
      + 'Akunnya mungkin privat, tidak ada, atau platformnya sedang membatasi akses server. '
      + 'Pastikan username/link profilnya benar dan akunnya publik.');
  }
  profileCache.set(key, { at: Date.now(), result: best });
  if (profileCache.size > 30) profileCache.delete(profileCache.keys().next().value);
  return best;
}

// Hapus latar di server: modul terpisah removebg.js.
const { HAS_REMOVEBG, removeBackgroundBuffer } = require('./removebg')({
  HAS_FFMPEG, ffmpegFile, tmpFile, probeMedia, safeFilename,
});

async function parseMultipartUpload(req, maxBytes) {
  const ct = String(req.headers['content-type'] || '');
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/.exec(ct);
  if (!/multipart\/form-data/i.test(ct) || !boundaryMatch) {
    return { error: 'Upload harus berupa form file (multipart).', code: 400 };
  }
  const boundary = Buffer.from('--' + (boundaryMatch[1] || boundaryMatch[2]));
  const chunks = [];
  let total = 0, tooBig = false;
  req.on('data', (c) => {
    total += c.length;
    if (total > maxBytes + 1024 * 1024) { tooBig = true; req.destroy(); return; }
    chunks.push(c);
  });
  req.on('error', () => {});
  await new Promise((resolve) => { req.on('end', resolve); req.on('close', resolve); });
  if (tooBig) return { error: 'File terlalu besar.', code: 413 };
  const body = Buffer.concat(chunks);
  let fileBuf = null, fileName = 'file';
  const fields = {};
  let pos = body.indexOf(boundary);
  while (pos !== -1) {
    const partStart = pos + boundary.length;
    if (body[partStart] === 45 && body[partStart + 1] === 45) break;
    const headerEnd = body.indexOf('\r\n\r\n', partStart);
    if (headerEnd === -1) break;
    const headers = body.subarray(partStart, headerEnd).toString('latin1');
    const dataStart = headerEnd + 4;
    const next = body.indexOf(boundary, dataStart);
    if (next === -1) break;
    const data = body.subarray(dataStart, Math.max(dataStart, next - 2));
    const nameMatch = /name="([^"]+)"/.exec(headers);
    const fileMatch = /filename="([^"]*)"/.exec(headers);
    if (nameMatch && nameMatch[1] === 'file' && fileMatch) {
      fileBuf = Buffer.from(data);
      fileName = fileMatch[1] || 'file';
    } else if (nameMatch) {
      fields[nameMatch[1]] = data.toString('utf8').trim();
    }
    pos = next;
  }
  if (!fileBuf || !fileBuf.length) return { error: 'File-nya belum dipilih.', code: 400 };
  if (fileBuf.length > maxBytes) return { error: 'File terlalu besar.', code: 413 };
  return { fileBuf, fileName, fields };
}

// Inti converter: buffer masuk -> { data, plan, probe, name } atau { error, code }.
// Dipakai jalur upload langsung (file kecil) dan jalur Blob (file besar).
// Kompres foto ke target KB di server (jalur HEIC/format yang tidak bisa
// dibaca browser HP; foto biasa dikompres langsung di HP). Iterasi:
// dimensi terbesar dulu, kualitas tertinggi yang masih di bawah target.
async function compressPhotoBuffer(inPath, probe, opts) {
  const targetBytes = opts.targetkb * 1000; // aman di bawah angka KB persis
  const isWebp = opts.format === 'webp';
  const ext = isWebp ? 'webp' : 'jpg';
  const mime = isWebp ? 'image/webp' : 'image/jpeg';
  const origW = probe.width || 1600;
  const widths = [...new Set([origW, 2048, 1600, 1280, 1024, 800, 640, 480, 320, 240]
    .filter((w) => w <= origW))];
  if (!widths.length) widths.push(origW);
  const encode = async (w, q) => {
    const scale = w < origW ? ['-vf', `scale=${w}:-2`] : [];
    const codec = isWebp
      ? ['-c:v', 'libwebp', '-quality', String(q), '-f', 'webp']
      : ['-q:v', String(q), '-f', 'image2'];
    const { data } = await ffmpegFile(
      ['-hide_banner', '-loglevel', 'error', '-i', inPath,
       '-frames:v', '1', ...scale, ...codec], '.' + ext);
    return data;
  };
  // Kualitas: JPG q kecil = bagus (2..31), WebP q besar = bagus (10..95).
  let best = null;
  for (const w of widths) {
    let lo = isWebp ? 10 : 2, hi = isWebp ? 95 : 31, found = null;
    for (let i = 0; i < 6 && lo <= hi; i++) {
      const mid = Math.round((lo + hi) / 2);
      const data = await encode(w, mid);
      if (data.length <= targetBytes) {
        found = data;
        if (isWebp) lo = mid + 1; else hi = mid - 1;
      } else if (isWebp) hi = mid - 1; else lo = mid + 1;
    }
    if (found) { best = found; break; }
  }
  if (!best) {
    // Target sangat kecil: hasil terkecil yang bisa dibuat tetap dikembalikan.
    best = await encode(widths[widths.length - 1], isWebp ? 10 : 31);
  }
  return { data: best, plan: { ext, mime } };
}

async function convertBuffer(fileBuf, fileName, target, fields) {
  const inPath = tmpFile(fileBuf, '.upload');
  try {
    const probe = await probeMedia(inPath);
    if (!probe) {
      return { code: 400, error: 'Tipe file ini tidak dikenali sebagai video, audio, atau foto.' };
    }
    const opts = parseConvertOpts(fields || {});
    const base = String(fileName || 'file').replace(/\.[^.]+$/, '') || 'hasil konversi';
    if (target === 'kompres') {
      if (probe.kind !== 'photo') {
        return { code: 400, error: 'Kompres foto hanya untuk file foto.' };
      }
      const out = await compressPhotoBuffer(inPath, probe, opts);
      return { data: out.data, plan: out.plan, probe,
        name: safeFilename(base + ' kompres', out.plan.ext) };
    }
    const runOnce = async (o) => {
      const plan = convertPlan(probe, target, o);
      if (plan.error) return { error: plan.error };
      const ffArgs = plan.buildArgs
        ? ['-hide_banner', '-loglevel', 'error', ...plan.buildArgs(inPath)]
        : ['-hide_banner', '-loglevel', 'error', ...(plan.preArgs || []),
           '-i', inPath, ...plan.args];
      let { data } = await ffmpegFile(ffArgs, '.' + (plan.pdfWrap ? 'jpg' : plan.ext));
      if (plan.pdfWrap) {
        const dims = imageDims(data);
        data = buildPdfFromJpeg(data, dims.width, dims.height);
      }
      return { data, plan };
    };
    let out = await runOnce(opts);
    if (out.error) return { code: 400, error: out.error };
    // Kompres video target MB: bila hasil masih di atas target, ulangi
    // dengan bitrate diturunkan sebanding (maks 2x) agar benar di bawah.
    const targetMB = parseFloat(opts.targetmb);
    if (target === 'mp4' && targetMB > 0) {
      for (let i = 0; i < 2 && out.data.length > targetMB * 1024 * 1024; i++) {
        const ratio = (targetMB * 1024 * 1024) / out.data.length;
        const retry = await runOnce({ ...opts,
          targetmb: String(Math.max(0.5, targetMB * ratio * 0.94)) });
        if (retry.error) break;
        out = retry;
      }
    }
    return { data: out.data, plan: out.plan, probe, name: safeFilename(base, out.plan.ext) };
  } finally {
    fs.unlink(inPath, () => {});
  }
}


// Stiker WhatsApp bergerak: WebP animasi 512x512 di bawah 500 KB
// (syarat WhatsApp). Kualitas/FPS diturunkan bertahap sampai muat;
// durasi dipotong maks 10 detik.
async function makeAnimatedSticker(fileBuf, fileName, fields) {
  const inPath = tmpFile(fileBuf, '.upload');
  try {
    const probe = await probeMedia(inPath);
    if (!probe || probe.kind !== 'video') {
      return { code: 400, error: 'Stiker bergerak hanya bisa dibuat dari file video.' };
    }
    const start = Math.max(0, Math.min(36000, parseFloat(fields.start) || 0));
    let dur = parseFloat(fields.dur) || 3;
    dur = Math.max(0.5, Math.min(10, dur));
    if (probe.duration && start >= probe.duration) {
      return { code: 400, error: 'Detik mulainya melewati akhir video.' };
    }
    const attempts = [
      { fps: 15, q: 80 }, { fps: 12, q: 65 }, { fps: 10, q: 50 },
      { fps: 8, q: 38 }, { fps: 8, q: 25 },
    ];
    let best = null;
    for (const a of attempts) {
      const { data } = await ffmpegFile(
        ['-hide_banner', '-loglevel', 'error', '-ss', String(start), '-i', inPath,
         '-t', String(dur), '-vf',
         'fps=' + a.fps + ',scale=512:512:force_original_aspect_ratio=decrease,'
         + 'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
         '-c:v', 'libwebp', '-quality', String(a.q), '-loop', '0', '-an', '-f', 'webp'],
        '.webp');
      best = data;
      if (data.length < 500 * 1000) break;
    }
    // Masih kegedean: pendekkan durasinya separuh-separuh.
    while (best && best.length >= 500 * 1000 && dur > 1) {
      dur = Math.max(1, dur / 2);
      const { data } = await ffmpegFile(
        ['-hide_banner', '-loglevel', 'error', '-ss', String(start), '-i', inPath,
         '-t', String(dur), '-vf',
         'fps=8,scale=512:512:force_original_aspect_ratio=decrease,'
         + 'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
         '-c:v', 'libwebp', '-quality', '25', '-loop', '0', '-an', '-f', 'webp'],
        '.webp');
      best = data;
    }
    const base = String(fileName || 'stiker').replace(/\.[^.]+$/, '') || 'stiker';
    return { data: best, name: safeFilename(base + ' stiker', 'webp'), dur };
  } finally {
    fs.unlink(inPath, () => {});
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };


const shortlink = require('./shortlink')({
  HAS_BLOB, blobSdk, fetchExternal, sendJson, readBody,
});
const undangan = require('./undangan')({
  HAS_BLOB, blobSdk, sendJson, readBody, isOwnBlobUrl,
});
let QRCode = null;
try { QRCode = require('qrcode'); } catch {}
const { validateShortAlias, validateShortTarget } = shortlink;

async function handler(req, res) {
  const u = new URL(req.url, `http://${req.headers.host}`);

  if (u.pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true, app: 'SedotLink', version: '7.9.0',
      platforms: PLATFORMS.map((p) => p.name),
      features: ['preview', 'photos', 'live-photo', 'mp3-cover', 'queue', 'pwa-share', 'converter', 'converter-plus', 'profile-photo', 'share', 'blob-upload', 'shortlink', 'removebg-server', 'enhance', 'compress', 'cv-letter', 'wa-sticker', 'pas-foto', 'scan', 'undangan'],
      ffmpeg: HAS_FFMPEG,
      blob: HAS_BLOB,
      convertMaxMB: MAX_CONVERT_BYTES / 1024 / 1024,
      shortlink: HAS_BLOB ? 'blob' : 'memory',
    });
  }

  if (u.pathname === '/api/info' && req.method === 'POST') {
    const { url } = await readBody(req);
    const c = classify(String(url || '').trim());
    if (c.error) return sendJson(res, 400, { error: c.error });
    try {
      const info = await getInfo(c.url, c.platform);
      return sendJson(res, 200, summarize(info, c.platform, c.url));
    } catch (e) {
      return sendJson(res, 502, { error: friendlyError(e.message) });
    }
  }

  // Foto ke-i dari postingan foto/carousel, distream lewat server.
  if (u.pathname === '/api/photo' && req.method === 'GET') {
    const c = classify(u.searchParams.get('url') || '');
    if (c.error) return sendJson(res, 400, { error: c.error });
    const idx = parseInt(u.searchParams.get('i') || '', 10);
    if (!Number.isInteger(idx) || idx < 0 || idx > 34) {
      return sendJson(res, 400, { error: 'Nomor foto tidak valid.' });
    }
    try {
      const info = await getInfo(c.url, c.platform);
      const images = extractImages(info);
      if (idx >= images.length) return sendJson(res, 404, { error: 'Foto ke-' + (idx + 1) + ' tidak ditemukan.' });
      const { res: imgRes } = await fetchExternal(images[idx]);
      const type = imgRes.headers['content-type'] || 'image/jpeg';
      const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : 'jpg';
      const headers = { 'Content-Type': type, 'Cache-Control': 'private, max-age=600' };
      if (u.searchParams.get('inline') !== '1') {
        const name = safeFilename((info.title || 'foto') + ' - foto ' + (idx + 1), ext);
        headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
      }
      res.writeHead(200, headers);
      imgRes.pipe(res);
      req.on('close', () => imgRes.destroy());
    } catch (e) {
      if (!res.headersSent) sendJson(res, 502, { error: friendlyError(e.message) });
    }
    return;
  }

  // Live photo ke-i: foto diam + klip geraknya digabung jadi satu file
  // Motion Photo (.MP.jpg) yang bergerak di galeri Android/Google Photos.
  // Bila penggabungan tidak bisa dibuktikan valid, fallback ZIP berisi
  // pasangan foto + video dengan nama sama.
  if (u.pathname === '/api/livephoto' && req.method === 'GET') {
    const c = classify(u.searchParams.get('url') || '');
    if (c.error) return sendJson(res, 400, { error: c.error });
    const idx = parseInt(u.searchParams.get('i') || '', 10);
    if (!Number.isInteger(idx) || idx < 0 || idx > 34) {
      return sendJson(res, 400, { error: 'Nomor foto tidak valid.' });
    }
    try {
      const info = await getInfo(c.url, c.platform);
      const images = extractImages(info);
      const clipUrl = extractLiveClips(info)[idx] || '';
      if (idx >= images.length || !clipUrl) {
        return sendJson(res, 404, {
          error: 'Foto ini bukan live photo, jadi tidak ada klip geraknya. Unduh fotonya saja ya.',
        });
      }
      const [{ body: photoBuf }, { body: clipBuf }] = await Promise.all([
        fetchExternal(images[idx], { maxBytes: 25 * 1024 * 1024 }),
        fetchExternal(clipUrl, { maxBytes: 40 * 1024 * 1024 }),
      ]);
      const base = (info.title || 'live photo') + ' - live photo ' + (idx + 1);
      let motion = null;
      const tmpPaths = [];
      try {
        let jpeg = photoBuf;
        let mp4 = clipBuf;
        let stampUs = 1500000;
        if (HAS_FFMPEG) {
          // Foto wajib JPEG dan klip wajib MP4 H.264 agar dikenali galeri.
          const photoPath = tmpFile(photoBuf, '.img');
          const clipPath = tmpFile(clipBuf, '.vid');
          tmpPaths.push(photoPath, clipPath);
          if (!(jpeg[0] === 0xff && jpeg[1] === 0xd8)) {
            jpeg = (await ffmpegFile(
              ['-hide_banner', '-loglevel', 'error', '-i', photoPath, '-frames:v', '1', '-q:v', '2'],
              '.jpg')).data;
          }
          const converted = await ffmpegFile(
            ['-hide_banner', '-loglevel', 'info', '-i', clipPath,
              '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast',
              '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
              '-movflags', '+faststart', '-f', 'mp4'],
            '.mp4');
          mp4 = converted.data;
          const dur = /Duration: (\d+):(\d+):([\d.]+)/.exec(converted.stderr);
          if (dur) {
            const secs = (+dur[1]) * 3600 + (+dur[2]) * 60 + parseFloat(dur[3]);
            if (secs > 0) stampUs = Math.round((secs / 2) * 1e6);
          }
        }
        motion = buildMotionPhoto(jpeg, mp4, stampUs);
      } catch { motion = null; }
      tmpPaths.forEach((p) => fs.unlink(p, () => {}));
      if (motion) {
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': motion.length,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safeFilename(base, 'MP.jpg'))}`,
        });
        return res.end(motion);
      }
      // Fallback jujur: pasangan foto + klip dalam satu ZIP nama sama.
      const photoExt = photoBuf[0] === 0x89 ? 'png'
        : photoBuf.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : 'jpg';
      const inner = safeFilename(base, '').replace(/\.$/, '');
      const zip = buildZip([
        { name: inner + '.' + photoExt, data: photoBuf },
        { name: inner + '.mp4', data: clipBuf },
      ]);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': zip.length,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safeFilename(base, 'zip'))}`,
      });
      return res.end(zip);
    } catch (e) {
      if (!res.headersSent) sendJson(res, 502, { error: friendlyError(e.message) });
    }
    return;
  }

  // Pratinjau: stream file video aslinya supaya bisa ditonton di web
  // sebelum diunduh. Tanpa Content-Disposition. Jalurnya mengikuti
  // pickPreviewPlan: format tunggal (termasuk MP4 bermetadata kosong
  // ala Instagram/Odysee) distream yt-dlp; video+audio terpisah
  // digabung ffmpeg jadi MP4 terfragmentasi yang bisa diputar progresif.
  if (u.pathname === '/api/preview' && req.method === 'GET') {
    const c = classify(u.searchParams.get('url') || '');
    if (c.error) return sendJson(res, 400, { error: c.error });
    let plan = null;
    try {
      const info = await getInfo(c.url, c.platform);
      plan = pickPreviewPlan(formatsOf(info));
    } catch {}
    if (plan && plan.kind === 'merge') {
      const headerArgs = (f) => {
        const h = f.http_headers && typeof f.http_headers === 'object' ? f.http_headers : {};
        const lines = Object.entries(h).map(([k, v]) => k + ': ' + v);
        if (!lines.some((l) => /^user-agent:/i.test(l))) lines.push('User-Agent: ' + BROWSER_UA);
        return ['-headers', lines.join('\r\n') + '\r\n'];
      };
      const vCopy = /^(h264|avc)/.test(plan.video.vcodec || '');
      const aCopy = /^(aac|mp4a)/.test(plan.audio.acodec || '');
      const ffArgs = ['-hide_banner', '-loglevel', 'error',
        ...headerArgs(plan.video), '-i', plan.video.url,
        ...headerArgs(plan.audio), '-i', plan.audio.url,
        '-map', '0:v:0', '-map', '1:a:0',
        ...(vCopy ? ['-c:v', 'copy']
          : ['-vf', "scale='min(720,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-pix_fmt', 'yuv420p']),
        ...(aCopy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '96k']),
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-f', 'mp4', 'pipe:1'];
      const ff = spawn(FFMPEG, ffArgs);
      let err = '', started = false;
      ff.stderr.on('data', (d) => { err += d; });
      ff.stdout.once('data', (chunk) => {
        started = true;
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, max-age=300' });
        res.write(chunk);
        ff.stdout.pipe(res);
      });
      ff.on('error', (e) => { if (!started) sendJson(res, 500, { error: 'ffmpeg tidak bisa jalan: ' + e.message }); });
      ff.on('close', () => {
        if (!started) {
          const line = err.split('\n').filter(Boolean).pop() || 'Pratinjau gagal dimuat.';
          sendJson(res, 502, { error: friendlyError(line) });
        } else if (!res.writableEnded) res.end();
      });
      req.on('close', () => ff.kill('SIGKILL'));
      return;
    }
    const streamSingle = (selector, canRetry) => {
      const args = [...YTDLP_EXTRA, '--no-playlist', '--playlist-items', '1', '--no-warnings', '--no-cache-dir', '--socket-timeout', '20',
        '-f', selector, '-o', '-', c.url];
      const proc = spawn(YTDLP, args);
      let err = '', started = false;
      proc.stderr.on('data', (d) => { err += d; });
      proc.stdout.once('data', (chunk) => {
        started = true;
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, max-age=300' });
        res.write(chunk);
        proc.stdout.pipe(res);
      });
      proc.on('error', (e) => { if (!started) sendJson(res, 500, { error: 'yt-dlp tidak ditemukan di server: ' + e.message }); });
      proc.on('close', () => {
        if (!started) {
          // format_id dari info cache bisa kedaluwarsa; coba selector umum.
          if (canRetry) return streamSingle(PREVIEW_SELECTOR, false);
          const line = err.split('\n').filter(Boolean).pop() || 'Pratinjau gagal dimuat.';
          sendJson(res, 502, { error: friendlyError(line.replace(/^ERROR:\s*/, '')) });
        } else if (!res.writableEnded) res.end();
      });
      req.on('close', () => proc.kill('SIGKILL'));
    };
    if (plan && plan.format && plan.format.format_id) streamSingle(String(plan.format.format_id), true);
    else streamSingle(PREVIEW_SELECTOR, false);
    return;
  }

  if (u.pathname === '/api/download' && req.method === 'GET') {
    const c = classify(u.searchParams.get('url') || '');
    if (c.error) return sendJson(res, 400, { error: c.error });
    let kind = ['audio', 'mp3'].includes(u.searchParams.get('kind')) ? u.searchParams.get('kind') : 'video';
    const height = parseInt(u.searchParams.get('height') || '', 10) || null;
    const title = u.searchParams.get('title') || 'sedotlink';

    // MP3 + cover: audio terbaik -> ffmpeg (MP3 192k, tag judul/artis,
    // cover thumbnail tertanam). Tanpa ffmpeg, fallback audio asli.
    if (kind === 'mp3' && HAS_FFMPEG) {
      let info = {};
      try { info = await getInfo(c.url, c.platform); } catch {}
      const songTitle = info.title || title;
      const artist = info.uploader || info.channel || '';
      let coverPath = '';
      const thumb = info.thumbnail
        || (info.thumbnails && info.thumbnails.length ? info.thumbnails[info.thumbnails.length - 1].url : '');
      if (thumb) {
        try {
          const { body } = await fetchExternal(thumb, { maxBytes: 5 * 1024 * 1024 });
          coverPath = path.join(os.tmpdir(), 'sedotlink-cover-' + Date.now() + '-' + Math.random().toString(36).slice(2));
          fs.writeFileSync(coverPath, body);
        } catch { coverPath = ''; }
      }
      const yt = spawn(YTDLP, [...YTDLP_EXTRA, '--no-playlist', '--playlist-items', '1', '--no-warnings', '--no-cache-dir',
        '--socket-timeout', '20', '-f', formatSelector('mp3'), '-o', '-', c.url]);
      const ffArgs = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0'];
      if (coverPath) ffArgs.push('-i', coverPath);
      ffArgs.push('-map', '0:a');
      if (coverPath) ffArgs.push('-map', '1:v', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic');
      // Tulis ke file sementara (bukan pipe) agar header ID3 + cover
      // terfinalisasi benar; pipe tidak bisa seek balik.
      const outPath = path.join(os.tmpdir(),
        'sedotlink-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.mp3');
      ffArgs.push('-c:a', 'libmp3lame', '-b:a', '192k',
        '-id3v2_version', '3',
        '-metadata', 'title=' + songTitle,
        ...(artist ? ['-metadata', 'artist=' + artist] : []),
        ...(coverPath ? ['-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)'] : []),
        '-f', 'mp3', outPath);
      const ff = spawn(FFMPEG, ffArgs);
      let err = '', done = false;
      const cleanup = () => {
        if (coverPath) fs.unlink(coverPath, () => {});
        fs.unlink(outPath, () => {});
      };
      yt.stderr.on('data', (d) => { err += d; });
      ff.stderr.on('data', (d) => { err += d; });
      yt.stdout.pipe(ff.stdin);
      yt.stdout.on('error', () => {});
      ff.stdin.on('error', () => {});
      const fail = (msg) => {
        if (done) return;
        done = true;
        cleanup();
        if (!res.headersSent) sendJson(res, 502, { error: msg });
        else if (!res.writableEnded) res.end();
      };
      yt.on('error', (e) => fail('yt-dlp tidak ditemukan di server: ' + e.message));
      ff.on('error', (e) => fail('ffmpeg tidak bisa jalan: ' + e.message));
      ff.on('close', (code) => {
        if (done) return;
        let size = 0;
        try { size = fs.statSync(outPath).size; } catch {}
        if (code !== 0 || !size) {
          const line = err.split('\n').filter(Boolean).pop() || 'Konversi MP3 gagal.';
          return fail(friendlyError(line.replace(/^ERROR:\s*/, '')));
        }
        done = true;
        if (coverPath) fs.unlink(coverPath, () => {});
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': size,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safeFilename(songTitle, 'mp3'))}`,
        });
        const rs = fs.createReadStream(outPath);
        rs.pipe(res);
        rs.on('close', () => fs.unlink(outPath, () => {}));
        rs.on('error', () => { if (!res.writableEnded) res.end(); });
      });
      req.on('close', () => { if (!done) { yt.kill('SIGKILL'); ff.kill('SIGKILL'); } });
      return;
    }
    if (kind === 'mp3') kind = 'audio'; // fallback tanpa ffmpeg

    const ext = kind === 'audio' ? 'm4a' : 'mp4';
    const args = [...YTDLP_EXTRA, '--no-playlist', '--playlist-items', '1', '--no-warnings', '--no-cache-dir', '--socket-timeout', '20',
      '-f', formatSelector(kind, height), ...(CAN_MERGE ? ['--merge-output-format', 'mp4'] : []), '-o', '-', c.url];
    const proc = spawn(YTDLP, args);
    let err = '', started = false;
    proc.stderr.on('data', (d) => { err += d; });
    proc.stdout.once('data', (chunk) => {
      started = true;
      res.writeHead(200, {
        'Content-Type': kind === 'audio' ? 'audio/mp4' : 'video/mp4',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safeFilename(title, ext))}`,
      });
      res.write(chunk);
      proc.stdout.pipe(res);
    });
    proc.on('error', (e) => { if (!started) sendJson(res, 500, { error: 'yt-dlp tidak ditemukan di server: ' + e.message }); });
    proc.on('close', (code) => {
      if (!started) {
        const line = err.split('\n').filter(Boolean).pop() || 'Unduhan gagal.';
        sendJson(res, 502, { error: friendlyError(line.replace(/^ERROR:\s*/, '')) });
      } else if (!res.writableEnded) res.end();
    });
    req.on('close', () => proc.kill('SIGKILL'));
    return;
  }

  // --- Converter via Vercel Blob (file besar) ------------------------------
  // Token client upload: browser upload LANGSUNG ke Blob, tidak lewat
  // fungsi ini, jadi batas payload ±4,5 MB tidak kena.
  if (u.pathname === '/api/blob-upload' && req.method === 'POST') {
    if (!HAS_BLOB) return sendJson(res, 501, { error: 'Penyimpanan upload belum aktif di server ini.' });
    try {
      const body = await readBody(req);
      const json = await blobClient.handleUpload({
        body,
        request: req,
        onBeforeGenerateToken: async (pathname, clientPayload) => {
          const isConverter = /^converter\/in\/[A-Za-z0-9._-]+$/.test(pathname);
          const isInvitePhoto = /^undangan\/foto\/[A-Za-z0-9._-]+$/.test(pathname);
          const isInviteMusic = /^undangan\/musik\/[A-Za-z0-9._-]+$/.test(pathname);
          if (!isConverter && !isInvitePhoto && !isInviteMusic) {
            throw new Error('Nama file upload tidak valid.');
          }
          let size = 0;
          try { size = Number(JSON.parse(clientPayload || '{}').size) || 0; } catch {}
          const maxBytes = isInvitePhoto ? 3 * 1024 * 1024
            : isInviteMusic ? 5 * 1024 * 1024 : MAX_CONVERT_BYTES;
          if (size > maxBytes) {
            throw new Error(isConverter
              ? 'File terlalu besar. Maksimal 50 MB untuk converter.'
              : 'File terlalu besar untuk undangan (foto maks 3 MB, musik maks 5 MB).');
          }
          return {
            allowedContentTypes: isInvitePhoto ? ['image/*']
              : isInviteMusic ? ['audio/*']
              : ['video/*', 'audio/*', 'image/*', 'application/octet-stream'],
            maximumSizeInBytes: maxBytes,
            addRandomSuffix: true,
            cacheControlMaxAge: isConverter ? 0 : 86400,
            // Media undangan disimpan permanen (tidak ada ttl), file
            // converter dibersihkan otomatis setelah 1 hari.
            ...(isConverter ? { ttlDays: 1 } : {}),
            validUntil: Date.now() + 30 * 60 * 1000,
          };
        },
      });
      return sendJson(res, 200, json);
    } catch (e) {
      return sendJson(res, 400, { error: friendlyError(e.message) });
    }
  }

  // Konversi file yang sudah terupload ke Blob; hasil besar juga ke Blob.
  if (u.pathname === '/api/convert-blob' && req.method === 'POST') {
    if (!HAS_FFMPEG) return sendJson(res, 500, { error: 'Converter tidak tersedia di server ini.' });
    if (!HAS_BLOB) return sendJson(res, 501, { error: 'Penyimpanan upload belum aktif di server ini.' });
    const body = await readBody(req);
    const blobUrl = String(body.blobUrl || '');
    if (!isOwnBlobUrl(blobUrl, '/converter/in/')) {
      return sendJson(res, 400, { error: 'URL file upload tidak valid.' });
    }
    const fileName = String(body.fileName || 'file').slice(0, 200);
    const target = String(body.target || '').toLowerCase();
    const fields = (body.opts && typeof body.opts === 'object') ? body.opts : {};
    try {
      const { body: fileBuf } = await fetchExternal(blobUrl, {
        maxBytes: MAX_CONVERT_BYTES, timeout: 45000,
      });
      const out = await convertBuffer(fileBuf, fileName, target, fields);
      if (out.error) return sendJson(res, out.code || 400, { error: out.error });
      // Pathname blob dibuat ASCII aman (spasi di pathname membuat del() gagal);
      // nama tampil tetap out.name yang berawalan "SedotLink - ".
      const blobName = out.name.replace(/[^A-Za-z0-9._-]+/g, '-');
      const outPath = 'converter/out/' + Date.now().toString(36) + '-'
        + Math.random().toString(36).slice(2, 10) + '/' + blobName;
      const put = await blobSdk.put(outPath, out.data, {
        access: 'public',
        contentType: out.plan.mime,
        addRandomSuffix: false,
        cacheControlMaxAge: 0,
        ttlDays: 1,
      });
      cleanupOldBlobResults();
      return sendJson(res, 200, {
        url: put.url,
        downloadUrl: put.downloadUrl || put.url,
        name: out.name,
        size: out.data.length,
        mime: out.plan.mime,
        kind: out.probe.kind,
      });
    } catch (e) {
      return sendJson(res, 502, { error: 'Konversi gagal: ' + friendlyError(e.message) });
    } finally {
      // File sumber selalu dibersihkan setelah konversi, berhasil atau gagal.
      blobSdk.del(blobUrl).catch(() => {});
    }
  }

  // Hapus hasil konversi dari Blob setelah browser mengambilnya.
  if (u.pathname === '/api/blob-cleanup' && req.method === 'POST') {
    if (!HAS_BLOB) return sendJson(res, 501, { error: 'Penyimpanan upload belum aktif di server ini.' });
    const body = await readBody(req);
    const url = String(body.url || '');
    if (!isOwnBlobUrl(url, '/converter/out/')) {
      return sendJson(res, 400, { error: 'URL hasil tidak valid.' });
    }
    try {
      await blobSdk.del(url);
      const pn = decodeURIComponent(new URL(url).pathname.slice(1));
      await blobSdk.del(pn).catch(() => {});
    } catch {}
    return sendJson(res, 200, { ok: true });
  }

  // --- Hapus latar (server) -------------------------------------------------
  // Foto kecil diupload (frontend mengecilkan dulu), model jalan di server.
  if (u.pathname === '/api/removebg' && req.method === 'POST') {
    if (!HAS_REMOVEBG) return sendJson(res, 501, { error: 'Hapus latar belum tersedia di server ini.' });
    const up = await parseMultipartUpload(req, 25 * 1024 * 1024);
    if (up.error) return sendJson(res, up.code || 400, { error: up.error });
    try {
      const out = await removeBackgroundBuffer(up.fileBuf, up.fileName, up.fields.quality);
      if (out.error) return sendJson(res, out.code || 400, { error: out.error });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': out.data.length,
        'X-SedotLink-Width': String(out.width),
        'X-SedotLink-Height': String(out.height),
        'X-SedotLink-Secs': String(out.secs),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.name)}`,
      });
      return res.end(out.data);
    } catch (e) {
      if (!res.headersSent) {
        return sendJson(res, 502, { error: 'Hapus latar gagal di server: ' + friendlyError(e.message) });
      }
    }
    return;
  }
  // Varian Blob: foto asli besar/HEIC yang tidak bisa dikecilkan browser.
  if (u.pathname === '/api/removebg-blob' && req.method === 'POST') {
    if (!HAS_REMOVEBG) return sendJson(res, 501, { error: 'Hapus latar belum tersedia di server ini.' });
    if (!HAS_BLOB) return sendJson(res, 501, { error: 'Penyimpanan upload belum aktif di server ini.' });
    const body = await readBody(req);
    const blobUrl = String(body.blobUrl || '');
    if (!isOwnBlobUrl(blobUrl, '/converter/in/')) {
      return sendJson(res, 400, { error: 'URL file upload tidak valid.' });
    }
    try {
      const { body: fileBuf } = await fetchExternal(blobUrl, {
        maxBytes: MAX_CONVERT_BYTES, timeout: 45000,
      });
      const out = await removeBackgroundBuffer(
        fileBuf, String(body.fileName || 'foto').slice(0, 200), body.quality);
      if (out.error) return sendJson(res, out.code || 400, { error: out.error });
      const blobName = out.name.replace(/[^A-Za-z0-9._-]+/g, '-');
      const outPath = 'converter/out/' + Date.now().toString(36) + '-'
        + Math.random().toString(36).slice(2, 10) + '/' + blobName;
      const put = await blobSdk.put(outPath, out.data, {
        access: 'public', contentType: 'image/png',
        addRandomSuffix: false, cacheControlMaxAge: 0, ttlDays: 1,
      });
      cleanupOldBlobResults();
      return sendJson(res, 200, {
        url: put.url, name: out.name, size: out.data.length,
        mime: 'image/png', width: out.width, height: out.height, secs: out.secs,
      });
    } catch (e) {
      return sendJson(res, 502, { error: 'Hapus latar gagal di server: ' + friendlyError(e.message) });
    } finally {
      blobSdk.del(blobUrl).catch(() => {});
    }
  }

  // --- Converter file dari HP ---------------------------------------------
  // Upload multipart (file + target), diproses ffmpeg, hasilnya langsung
  // diunduh; file tidak disimpan permanen. Tipe file divalidasi dari isi
  // (probe ffmpeg), bukan cuma ekstensi/nama.
  if (u.pathname === '/api/convert' && req.method === 'POST') {
    if (!HAS_FFMPEG) return sendJson(res, 500, { error: 'Converter tidak tersedia di server ini.' });
    const up = await parseMultipartUpload(req, 25 * 1024 * 1024);
    if (up.error) {
      const msg = up.code === 413
        ? 'File terlalu besar. Maksimal 25 MB untuk jalur langsung ini.'
        : up.error;
      return sendJson(res, up.code || 400, { error: msg });
    }
    const target = String(up.fields.target || '').toLowerCase();
    try {
      const out = await convertBuffer(up.fileBuf, up.fileName, target, up.fields);
      if (out.error) return sendJson(res, out.code || 400, { error: out.error });
      res.writeHead(200, {
        'Content-Type': out.plan.mime,
        'Content-Length': out.data.length,
        'X-SedotLink-Kind': out.probe.kind,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.name)}`,
      });
      return res.end(out.data);
    } catch (e) {
      if (!res.headersSent) {
        return sendJson(res, 502, { error: 'Konversi gagal: ' + friendlyError(e.message) });
      }
    }
    return;
  }

  // --- Foto profil HD -------------------------------------------------------
  if (u.pathname === '/api/profile' && req.method === 'POST') {
    const { platform, input } = await readBody(req);
    try {
      const parsed = parseProfileInput(String(platform || ''), String(input || ''));
      if (parsed.error) return sendJson(res, 400, { error: parsed.error });
      const result = await getProfilePhoto(parsed.platform, parsed.username);
      const q = new URLSearchParams({ platform: parsed.platform, input: parsed.username });
      return sendJson(res, 200, {
        platform: parsed.platform,
        username: parsed.username,
        name: result.name || '',
        width: result.width, height: result.height, size: result.buffer.length,
        preview_url: '/api/profile-photo?inline=1&' + q.toString(),
        download_url: '/api/profile-photo?' + q.toString(),
      });
    } catch (e) {
      return sendJson(res, 502, { error: e.message });
    }
  }
  if (u.pathname === '/api/profile-photo' && req.method === 'GET') {
    try {
      const parsed = parseProfileInput(
        u.searchParams.get('platform') || '', u.searchParams.get('input') || '');
      if (parsed.error) return sendJson(res, 400, { error: parsed.error });
      const result = await getProfilePhoto(parsed.platform, parsed.username);
      const ext = /png/.test(result.contentType) ? 'png'
        : /webp/.test(result.contentType) ? 'webp' : 'jpg';
      const headers = {
        'Content-Type': result.contentType,
        'Content-Length': result.buffer.length,
        'Cache-Control': 'private, max-age=600',
      };
      if (u.searchParams.get('inline') !== '1') {
        const name = safeFilename(
          'Foto profil ' + parsed.platform + ' ' + parsed.username, ext);
        headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
      }
      res.writeHead(200, headers);
      return res.end(result.buffer);
    } catch (e) {
      if (!res.headersSent) sendJson(res, 502, { error: e.message });
    }
    return;
  }


  // --- Stiker WhatsApp bergerak (video -> WebP animasi <500 KB) ----------
  if (u.pathname === '/api/sticker-video' && req.method === 'POST') {
    if (!HAS_FFMPEG) return sendJson(res, 500, { error: 'Pembuat stiker tidak tersedia di server ini.' });
    const up = await parseMultipartUpload(req, 25 * 1024 * 1024);
    if (up.error) return sendJson(res, up.code || 400, { error: up.error });
    try {
      const out = await makeAnimatedSticker(up.fileBuf, up.fileName, up.fields);
      if (out.error) return sendJson(res, out.code || 400, { error: out.error });
      res.writeHead(200, {
        'Content-Type': 'image/webp',
        'Content-Length': out.data.length,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.name)}`,
      });
      return res.end(out.data);
    } catch (e) {
      return sendJson(res, 502, { error: 'Stiker gagal dibuat: ' + friendlyError(e.message) });
    }
  }
  if (u.pathname === '/api/sticker-video-blob' && req.method === 'POST') {
    if (!HAS_FFMPEG) return sendJson(res, 500, { error: 'Pembuat stiker tidak tersedia di server ini.' });
    if (!HAS_BLOB) return sendJson(res, 501, { error: 'Penyimpanan upload belum aktif di server ini.' });
    const body = await readBody(req);
    const blobUrl = String(body.blobUrl || '');
    if (!isOwnBlobUrl(blobUrl, '/converter/in/')) {
      return sendJson(res, 400, { error: 'URL file upload tidak valid.' });
    }
    try {
      const { body: fileBuf } = await fetchExternal(blobUrl, {
        maxBytes: MAX_CONVERT_BYTES, timeout: 45000,
      });
      const out = await makeAnimatedSticker(
        fileBuf, String(body.fileName || 'stiker').slice(0, 200), body);
      if (out.error) return sendJson(res, out.code || 400, { error: out.error });
      const blobName = out.name.replace(/[^A-Za-z0-9._-]+/g, '-');
      const outPath = 'converter/out/' + Date.now().toString(36) + '-'
        + Math.random().toString(36).slice(2, 10) + '/' + blobName;
      const put = await blobSdk.put(outPath, out.data, {
        access: 'public', contentType: 'image/webp',
        addRandomSuffix: false, cacheControlMaxAge: 0, ttlDays: 1,
      });
      cleanupOldBlobResults();
      return sendJson(res, 200, {
        url: put.url, name: out.name, size: out.data.length, mime: 'image/webp',
      });
    } catch (e) {
      return sendJson(res, 502, { error: 'Stiker gagal dibuat: ' + friendlyError(e.message) });
    } finally {
      blobSdk.del(blobUrl).catch(() => {});
    }
  }

  // --- QR code (untuk link undangan) --------------------------------------
  if (u.pathname === '/api/qr' && req.method === 'GET') {
    if (!QRCode) return sendJson(res, 501, { error: 'QR code belum tersedia di server ini.' });
    const text = String(u.searchParams.get('text') || '').slice(0, 500);
    let ok = false;
    try {
      const t = new URL(text);
      ok = t.protocol === 'https:'
        && ['sedotlink.vercel.app', 'sedotlink-downloader.vercel.app'].includes(t.hostname);
    } catch {}
    if (!ok) return sendJson(res, 400, { error: 'QR hanya untuk link SedotLink.' });
    try {
      const svg = await QRCode.toString(text, {
        type: 'svg', margin: 2, width: 320,
        color: { dark: '#1c1e24', light: '#ffffff' },
      });
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(svg);
    } catch (e) {
      return sendJson(res, 502, { error: 'QR gagal dibuat: ' + e.message });
    }
  }

  if (await undangan.handleUndangan(req, res, u)) return;
  if (res.writableEnded) return;

  if (await shortlink.handleShort(req, res, u)) return;
  if (res.writableEnded) return;

  // File statis frontend.
  const filePath = path.join(PUBLIC_DIR, u.pathname === '/' ? 'index.html' : u.pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Tidak ditemukan'); }
    const headers = { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' };
    // Halaman, tools.js, service worker & manifest jangan dicache lama:
    // klien lama pernah bertahan di versi rusak (proses berat di HP) karena ini.
    if (u.pathname === '/' || /\/(index\.html|tools\.js|kompres-dokumen\.js|fitur-baru\.js|style\.css|app\.js|sw\.js|manifest\.webmanifest)$/.test(u.pathname)) headers['Cache-Control'] = 'no-cache, must-revalidate';
    if (u.pathname === '/sw.js') headers['Service-Worker-Allowed'] = '/';
    res.writeHead(200, headers);
    res.end(data);
  });
}

// Vercel (framework Node) memakai server.js sebagai entrypoint tunggal,
// jadi ekspor utamanya handler itu sendiri.
module.exports = handler;
module.exports.handler = handler;
// Untuk pengujian unit lokal (parser live photo & pembuat Motion Photo).
module.exports._test = { buildMotionPhoto, buildZip, findLiveClipUrl, extractLiveClips, summarize, parseProfileInput, imageDims, convertPlan, parseConvertOpts, buildPdfFromJpeg, isOwnBlobUrl, MAX_CONVERT_BYTES, validateShortAlias, validateShortTarget, enhancePlan, makeAnimatedSticker };

// Hanya listen bila dijalankan langsung (Docker/Render/lokal);
// di Vercel handler dipakai sebagai serverless function (api/[...slug].js).
if (require.main === module) {
  http.createServer(handler).listen(PORT, () => console.log(`SedotLink jalan di http://localhost:${PORT}`));
}
