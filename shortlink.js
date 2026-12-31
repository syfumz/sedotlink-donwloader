// SedotLink shortlink: link panjang -> /s/<kode> + hitungan klik.
// Dipisah dari server.js agar tiap file tetap kecil untuk deploy.
module.exports = function createShortlink({ HAS_BLOB, blobSdk, fetchExternal, sendJson, readBody }) {
// --- Shortlink ---------------------------------------------------------------
// Link panjang -> https://sedotlink.vercel.app/s/<kode>, dengan hitungan klik.
// Penyimpanan: satu blob JSON per link di store yang sama (short/<kode>.json).
// Tanpa Blob (lokal/Docker) memakai memori proses.
// Yang disimpan hanya tujuan, jumlah klik, tanggal dibuat & klik terakhir;
// tidak ada data pribadi pengklik.
const SHORT_RESERVED = new Set(['api', 's', 'admin', 'www', 'app', 'login', 'daftar',
  'sedotlink', 'converter', 'profile', 'profil', 'health', 'static', 'public',
  'assets', 'icons', 'sw', 'manifest', 'favicon', 'robots', 'sitemap', 'help',
  'bantuan', 'about', 'tentang', 'privacy', 'terms', 'short', 'link', 'go']);
const shortMem = new Map();
const shortRate = new Map(); // ip -> [timestamps] pembuatan (per instance)

function validateShortAlias(raw) {
  const alias = String(raw || '').trim().toLowerCase();
  if (!alias) return { alias: '' };
  if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(alias)) {
    return { error: 'Alias hanya boleh huruf, angka, dan strip, 3-30 karakter, diawali huruf/angka.' };
  }
  if (SHORT_RESERVED.has(alias)) return { error: 'Alias itu kata terlarang, pilih yang lain ya.' };
  return { alias };
}

function validateShortTarget(raw) {
  const str = String(raw || '').trim();
  if (!str) return { error: 'Tempel link panjangnya dulu.' };
  if (str.length > 2048) return { error: 'Link terlalu panjang (maksimal 2048 karakter).' };
  let u;
  try { u = new URL(str); } catch { return { error: 'Link tidak valid. Pastikan diawali https://' }; }
  if (!/^https?:$/.test(u.protocol)) return { error: 'Link harus diawali http:// atau https://' };
  if (u.username || u.password) return { error: 'Link dengan username/password tidak didukung.' };
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')
    || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) {
    return { error: 'Link lokal/private tidak bisa dipendekkan.' };
  }
  if (host === 'sedotlink.vercel.app' || host === 'sedotlink-downloader.vercel.app') {
    return { error: 'Link SedotLink sendiri tidak bisa dipendekkan lagi (biar tidak berputar).' };
  }
  return { url: u.toString() };
}

function randomShortCode() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let code = '';
  const buf = require('crypto').randomBytes(6);
  for (const b of buf) code += chars[b % chars.length];
  return code;
}

async function shortRead(code) {
  if (!HAS_BLOB) return shortMem.get(code) || null;
  // useCache:false = baca langsung dari origin, bukan salinan CDN,
  // agar hitungan klik selalu yang terbaru.
  const got = await blobSdk.get('short/' + code + '.json',
    { access: 'public', useCache: false });
  if (!got || !got.stream) return null;
  const chunks = [];
  for await (const chunk of got.stream) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return null; }
}

async function shortWrite(code, data, overwrite) {
  if (!HAS_BLOB) { shortMem.set(code, data); return; }
  await blobSdk.put('short/' + code + '.json', JSON.stringify(data), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: !!overwrite,
    contentType: 'application/json',
    cacheControlMaxAge: 60,
  });
}

// Hitungan klik: satu blob kecil per klik (short-clicks/<kode>/...).
// Overwrite JSON yang sama terbukti tidak konsisten terbaca ulang di Blob,
// jadi klik dicatat sebagai blob baru dan statistik menghitung daftarnya.
async function shortClick(code) {
  if (!HAS_BLOB) {
    const d = shortMem.get(code);
    if (d) { d.clicks = (d.clicks || 0) + 1; d.lastClickAt = new Date().toISOString(); }
    return;
  }
  const name = 'short-clicks/' + code + '/' + Date.now().toString(36)
    + '-' + Math.random().toString(36).slice(2, 10) + '.txt';
  await blobSdk.put(name, '1', {
    access: 'public', addRandomSuffix: false, contentType: 'text/plain',
    cacheControlMaxAge: 60,
  });
}

async function shortStats(code, data) {
  let clicks = (data && data.clicks) || 0;
  let lastClickAt = (data && data.lastClickAt) || null;
  if (HAS_BLOB) {
    let cursor;
    for (let page = 0; page < 5; page++) {
      const res = await blobSdk.list({
        prefix: 'short-clicks/' + code + '/', limit: 1000, cursor });
      clicks += res.blobs.length;
      for (const b of res.blobs) {
        const t = new Date(b.uploadedAt).toISOString();
        if (!lastClickAt || t > lastClickAt) lastClickAt = t;
      }
      if (!res.hasMore) break;
      cursor = res.cursor;
    }
  }
  return { clicks, lastClickAt };
}

function shortRateLimited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const arr = (shortRate.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (arr.length >= 20) { shortRate.set(ip, arr); return true; }
  arr.push(now);
  shortRate.set(ip, arr);
  if (shortRate.size > 500) shortRate.delete(shortRate.keys().next().value);
  return false;
}

function shortNotFound(res, code) {
  const html = '<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Link tidak ditemukan — SedotLink</title>'
    + '<style>body{font-family:system-ui,sans-serif;background:#0a0d16;color:#eef1f8;'
    + 'display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px}'
    + '.card{max-width:420px;text-align:center;background:rgba(255,255,255,.06);'
    + 'border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:32px 24px}'
    + 'a{color:#ff8fa3;font-weight:700}code{background:rgba(255,255,255,.1);'
    + 'padding:2px 8px;border-radius:6px}</style></head><body><div class="card">'
    + '<h1>Link tidak ditemukan</h1><p>Shortlink <code>/s/'
    + String(code || '').replace(/[<>&"]/g, '')
    + '</code> tidak ada atau sudah dihapus.</p>'
    + '<p><a href="/">Kembali ke SedotLink</a></p></div></body></html>';
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}


  async function handleShort(req, res, u) {
  // --- Shortlink: buat -----------------------------------------------------
  if (u.pathname === '/api/short' && req.method === 'POST') {
    const body = await readBody(req);
    const target = validateShortTarget(body.url);
    if (target.error) sendJson(res, 400, { error: target.error });
    const aliasCheck = validateShortAlias(body.alias);
    if (aliasCheck.error) sendJson(res, 400, { error: aliasCheck.error });
    if (shortRateLimited(req)) {
      sendJson(res, 429, { error: 'Terlalu banyak shortlink dibuat. Tunggu beberapa menit ya.' });
    }
    try {
      let code = aliasCheck.alias;
      if (code) {
        if (await shortRead(code)) {
          sendJson(res, 409, { error: 'Alias "' + code + '" sudah dipakai. Pilih alias lain ya.' });
        }
      } else {
        for (let i = 0; i < 8 && !code; i++) {
          const cand = randomShortCode();
          if (!(await shortRead(cand))) code = cand;
        }
        if (!code) sendJson(res, 500, { error: 'Gagal membuat kode acak, coba lagi ya.' });
      }
      const data = { url: target.url, clicks: 0, createdAt: new Date().toISOString(), lastClickAt: null };
      try {
        await shortWrite(code, data, false);
      } catch (e) {
        if (/already exists|overwrite/i.test(e.message || '')) {
          sendJson(res, 409, { error: 'Alias "' + code + '" sudah dipakai. Pilih alias lain ya.' });
        }
        throw e;
      }
      const proto = req.headers['x-forwarded-proto'] || (/^(localhost|127\.)/.test(req.headers.host || '') ? 'http' : 'https');
      const origin = proto + '://' + (req.headers.host || 'sedotlink.vercel.app');
      sendJson(res, 201, {
        code, url: target.url, clicks: 0,
        shortUrl: origin + '/s/' + code,
        statsUrl: origin + '/s/' + code + '+',
      });
    } catch (e) {
      sendJson(res, 502, { error: 'Shortlink gagal dibuat: ' + e.message });
    }
  }

  // --- Shortlink: statistik JSON -------------------------------------------
  const statsMatch = /^\/api\/short\/([a-z0-9-]{3,30})$/.exec(u.pathname);
  if (statsMatch && req.method === 'GET') {
    try {
      const data = await shortRead(statsMatch[1]);
      if (!data) sendJson(res, 404, { error: 'Shortlink tidak ditemukan.' });
      const st = data ? await shortStats(statsMatch[1], data) : { clicks: 0, lastClickAt: null };
      const proto = req.headers['x-forwarded-proto'] || (/^(localhost|127\.)/.test(req.headers.host || '') ? 'http' : 'https');
      const origin = proto + '://' + (req.headers.host || 'sedotlink.vercel.app');
      sendJson(res, 200, {
        code: statsMatch[1], url: data.url, clicks: st.clicks,
        createdAt: data.createdAt, lastClickAt: st.lastClickAt,
        shortUrl: origin + '/s/' + statsMatch[1],
      });
    } catch (e) {
      sendJson(res, 502, { error: 'Statistik gagal diambil: ' + e.message });
    }
  }

  // --- Shortlink: redirect /s/<kode> dan statistik /s/<kode>+ --------------
  const shortHit = /^\/s\/([a-z0-9-]{3,30})(\+)?$/.exec(u.pathname);
  if (shortHit && req.method === 'GET') {
    const code = shortHit[1];
    let data = null;
    try { data = await shortRead(code); } catch {}
    if (!data || !data.url) { shortNotFound(res, code); return true; }
    if (shortHit[2] === '+') {
      const st = await shortStats(code, data).catch(() => ({ clicks: data.clicks || 0, lastClickAt: data.lastClickAt }));
      const esc = (t) => String(t || '').replace(/[<>&"]/g,
        (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
      const html = '<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">'
        + '<meta name="viewport" content="width=device-width,initial-scale=1">'
        + '<title>Statistik /s/' + esc(code) + ' — SedotLink</title>'
        + '<style>body{font-family:system-ui,sans-serif;background:#0a0d16;color:#eef1f8;'
        + 'display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px}'
        + '.card{max-width:460px;width:100%;background:rgba(255,255,255,.06);'
        + 'border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:28px 24px}'
        + 'a{color:#ff8fa3;font-weight:700;word-break:break-all}.big{font-size:44px;font-weight:900}'
        + 'p{color:#aab3c5}</style></head><body><div class="card">'
        + '<p>Shortlink <b>/s/' + esc(code) + '</b></p>'
        + '<div class="big">' + st.clicks + ' klik</div>'
        + '<p>Tujuan: <a href="' + esc(data.url) + '">' + esc(data.url) + '</a></p>'
        + '<p>Dibuat: ' + esc(data.createdAt || '-') + '<br>Klik terakhir: '
        + esc(st.lastClickAt || 'belum ada') + '</p>'
        + '<p><a href="/">Kembali ke SedotLink</a></p></div></body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    // Catat klik sebelum redirect (tunggu maks 3 detik).
    await Promise.race([
      shortClick(code).catch(() => {}),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
    res.writeHead(302, { Location: data.url, 'Cache-Control': 'no-store' });
    return res.end();
  }


    return false;
  }
  return { handleShort, validateShortAlias, validateShortTarget };
};
