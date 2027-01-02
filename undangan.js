// SedotLink undangan digital: halaman /u/<kode> + RSVP.
// Dipisah dari server.js agar tiap file tetap kecil untuk deploy.
// Penyimpanan: satu blob JSON per undangan (undangan/<kode>.json) dan
// satu blob kecil per RSVP (undangan-rsvp/<kode>/...), pola yang sama
// dengan shortlink (overwrite JSON terbukti tidak konsisten di Blob).
// Tanpa Blob (lokal/Docker) memakai memori proses.
// Yang disimpan hanya data undangan + RSVP (nama, hadir/tidak, jumlah).
// Kode pemilik tidak disimpan apa adanya, hanya hash SHA-256-nya.
const crypto = require('crypto');

module.exports = function createUndangan({ HAS_BLOB, blobSdk, sendJson, readBody, isOwnBlobUrl }) {
  const mem = new Map();       // code -> data undangan
  const memRsvp = new Map();   // code -> [rsvp]
  const rate = new Map();      // ip -> [timestamps] buat undangan
  const rsvpRate = new Map();  // ip -> [timestamps] RSVP

  const TYPES = {
    pernikahan: 'Pernikahan',
    khitanan: 'Khitanan',
    ulangtahun: 'Ulang Tahun',
    pengajian: 'Pengajian / Acara Umum',
  };
  const THEMES = {
    hijau: { bg: '#f4f6f1', card: '#ffffff', ink: '#22301f', muted: '#5d6b58', accent: '#3e6b34', soft: '#e6eee1' },
    emas: { bg: '#faf6ee', card: '#ffffff', ink: '#3a2f1c', muted: '#7a6a4d', accent: '#9a7418', soft: '#f1e7d0' },
    biru: { bg: '#f1f5fa', card: '#ffffff', ink: '#1d2c42', muted: '#5a6d87', accent: '#2c5d8f', soft: '#dfeaf5' },
  };
  const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli',
    'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

  const esc = (t) => String(t == null ? '' : t).replace(/[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = (t, max) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, max);
  const cleanMulti = (t, max) => String(t == null ? '' : t).replace(/\r/g, '').trim().slice(0, max);
  const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

  function randomCode() {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    const buf = crypto.randomBytes(10);
    let code = '';
    for (const b of buf) code += chars[b % chars.length];
    return code;
  }

  function rateLimited(map, req, max, windowMs) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
      .split(',')[0].trim() || 'unknown';
    const now = Date.now();
    const arr = (map.get(ip) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) { map.set(ip, arr); return true; }
    arr.push(now);
    map.set(ip, arr);
    if (map.size > 500) map.delete(map.keys().next().value);
    return false;
  }

  async function readInvite(code) {
    if (!HAS_BLOB) return mem.get(code) || null;
    const got = await blobSdk.get('undangan/' + code + '.json',
      { access: 'public', useCache: false });
    if (!got || !got.stream) return null;
    const chunks = [];
    for await (const chunk of got.stream) chunks.push(chunk);
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return null; }
  }

  async function writeInvite(code, data) {
    if (!HAS_BLOB) { mem.set(code, data); return; }
    await blobSdk.put('undangan/' + code + '.json', JSON.stringify(data), {
      access: 'public', addRandomSuffix: false, allowOverwrite: false,
      contentType: 'application/json', cacheControlMaxAge: 60,
    });
  }

  async function addRsvp(code, rsvp) {
    if (!HAS_BLOB) {
      const arr = memRsvp.get(code) || [];
      arr.push(rsvp);
      memRsvp.set(code, arr);
      return;
    }
    const name = 'undangan-rsvp/' + code + '/' + Date.now().toString(36)
      + '-' + crypto.randomBytes(5).toString('hex') + '.json';
    await blobSdk.put(name, JSON.stringify(rsvp), {
      access: 'public', addRandomSuffix: false,
      contentType: 'application/json', cacheControlMaxAge: 60,
    });
  }

  async function listRsvp(code) {
    if (!HAS_BLOB) return (memRsvp.get(code) || []).slice();
    const out = [];
    let cursor;
    for (let page = 0; page < 5; page++) {
      const res = await blobSdk.list({
        prefix: 'undangan-rsvp/' + code + '/', limit: 1000, cursor });
      for (const b of res.blobs) {
        try {
          const got = await blobSdk.get(b.pathname, { access: 'public', useCache: false });
          if (!got || !got.stream) continue;
          const chunks = [];
          for await (const chunk of got.stream) chunks.push(chunk);
          out.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {}
      }
      if (!res.hasMore) break;
      cursor = res.cursor;
    }
    out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return out;
  }

  function validateInvite(body) {
    const type = TYPES[body.type] ? body.type : '';
    if (!type) return { error: 'Pilih jenis acaranya dulu.' };
    const name1 = clean(body.name1, 80);
    const name2 = clean(body.name2, 80);
    if (!name1) return { error: 'Isi nama mempelai/penyelenggaranya dulu.' };
    if (type === 'pernikahan' && !name2) {
      return { error: 'Untuk pernikahan, isi nama kedua mempelai ya.' };
    }
    const date = String(body.date || '');
    const time = String(body.time || '09:00');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00+07:00'))) {
      return { error: 'Tanggal acaranya belum valid.' };
    }
    if (!/^\d{2}:\d{2}$/.test(time)) return { error: 'Jam acaranya belum valid.' };
    const venue = clean(body.venue, 120);
    if (!venue) return { error: 'Isi nama tempat acaranya dulu.' };
    let mapsUrl = clean(body.mapsUrl, 500);
    if (mapsUrl) {
      let u;
      try { u = new URL(mapsUrl); } catch { return { error: 'Link Maps tidak valid.' }; }
      if (u.protocol !== 'https:') return { error: 'Link Maps harus diawali https://' };
      mapsUrl = u.toString();
    }
    const photoUrl = clean(body.photoUrl, 500);
    const musicUrl = clean(body.musicUrl, 500);
    if (photoUrl && !(isOwnBlobUrl && isOwnBlobUrl(photoUrl, '/undangan/foto/'))) {
      return { error: 'Foto undangan tidak valid.' };
    }
    if (musicUrl && !(isOwnBlobUrl && isOwnBlobUrl(musicUrl, '/undangan/musik/'))) {
      return { error: 'Musik undangan tidak valid.' };
    }
    return {
      data: {
        type, name1, name2, date, time, venue,
        address: clean(body.address, 200),
        mapsUrl,
        agenda: cleanMulti(body.agenda, 1500),
        theme: THEMES[body.theme] ? body.theme : 'hijau',
        photoUrl, musicUrl,
      },
    };
  }

  function inviteTitle(d) {
    if (d.type === 'pernikahan') return 'Pernikahan ' + d.name1 + ' & ' + d.name2;
    if (d.type === 'khitanan') return 'Khitanan ' + d.name1;
    if (d.type === 'ulangtahun') return 'Ulang Tahun ' + d.name1;
    return (d.name2 ? d.name1 + ' — ' + d.name2 : d.name1);
  }

  function dateLabel(d) {
    const dt = new Date(d.date + 'T' + d.time + ':00+07:00');
    const [y, m, day] = d.date.split('-').map(Number);
    return DAYS[dt.getUTCDay() === undefined ? 0 : new Date(Date.UTC(y, m - 1, day)).getUTCDay()]
      + ', ' + day + ' ' + MONTHS[m - 1] + ' ' + y;
  }

  function invitePage(d, code, guest) {
    const t = THEMES[d.theme] || THEMES.hijau;
    const title = inviteTitle(d);
    const when = dateLabel(d) + ' · pukul ' + d.time.replace(':', '.') + ' WIB';
    const agendaHtml = d.agenda
      ? '<section><h2>Susunan acara</h2><p class="pre">' + esc(d.agenda) + '</p></section>' : '';
    const photoHtml = d.photoUrl
      ? '<img class="photo" src="' + esc(d.photoUrl) + '" alt="Foto ' + esc(title) + '">' : '';
    const musicHtml = d.musicUrl
      ? '<audio id="musik" src="' + esc(d.musicUrl) + '" loop preload="none"></audio>'
        + '<button type="button" class="mini" id="musikBtn">Putar musik</button>' : '';
    const mapsHtml = d.mapsUrl
      ? '<a class="btn" href="' + esc(d.mapsUrl) + '" target="_blank" rel="noopener">Buka lokasi di Maps</a>' : '';
    const guestHtml = guest
      ? '<p class="guest">Kepada Yth.<br><b>' + esc(guest) + '</b></p>' : '';
    const targetIso = d.date + 'T' + d.time + ':00+07:00';
    return '<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>Undangan ' + esc(title) + ' — SedotLink</title>'
      + '<meta name="description" content="Undangan digital ' + esc(title) + ', ' + esc(when) + ' di ' + esc(d.venue) + '.">'
      + '<style>'
      + ':root{--bg:' + t.bg + ';--card:' + t.card + ';--ink:' + t.ink + ';--muted:' + t.muted
      + ';--accent:' + t.accent + ';--soft:' + t.soft + '}'
      + '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);'
      + 'font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.55}'
      + '.wrap{max-width:560px;margin:0 auto;padding:20px 16px 48px}'
      + '.cover,.card{background:var(--card);border:1px solid #e3e3de;border-radius:16px;'
      + 'padding:32px 24px;text-align:center;margin-bottom:16px}'
      + '.card{text-align:left}.card h2{font-family:Georgia,"Times New Roman",serif;'
      + 'font-size:21px;margin:0 0 10px;color:var(--accent)}'
      + '.kind{letter-spacing:.18em;text-transform:uppercase;font-size:12px;'
      + 'color:var(--muted);font-weight:700}'
      + 'h1{font-family:Georgia,"Times New Roman",serif;font-size:34px;line-height:1.2;margin:12px 0 6px}'
      + '.photo{width:100%;max-height:380px;object-fit:cover;border-radius:12px;margin:16px 0 4px}'
      + '.when{font-size:16px;font-weight:700}.venue{color:var(--muted)}'
      + '.guest{margin:20px 0 4px;color:var(--muted)}.guest b{color:var(--ink);font-size:18px}'
      + '.btn{display:inline-flex;align-items:center;justify-content:center;min-height:52px;'
      + 'padding:12px 22px;border-radius:12px;background:var(--accent);color:#fff;'
      + 'font-weight:700;text-decoration:none;border:0;font-size:16px;cursor:pointer;width:100%}'
      + '.btn.ghost{background:var(--soft);color:var(--accent)}'
      + '.mini{min-height:48px;padding:10px 18px;border-radius:999px;border:1px solid #d8d8d2;'
      + 'background:#fff;font-weight:700;cursor:pointer;margin-top:14px}'
      + '.count{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:16px 0}'
      + '.count div{background:var(--soft);border-radius:12px;padding:12px 4px;text-align:center}'
      + '.count b{display:block;font-size:24px}.count span{font-size:12px;color:var(--muted)}'
      + '.pre{white-space:pre-line;margin:0}'
      + 'label{display:block;font-size:14px;font-weight:700;color:var(--muted);margin:12px 0 6px}'
      + 'input,select{width:100%;min-height:52px;border:1px solid #d8d8d2;border-radius:12px;'
      + 'padding:12px 14px;font-size:16px;background:#fff;color:var(--ink)}'
      + '.row{display:grid;grid-template-columns:1fr 1fr;gap:10px}'
      + '.note{font-size:13px;color:var(--muted)}'
      + 'footer{text-align:center;color:var(--muted);font-size:13px;margin-top:8px}'
      + 'footer a{color:var(--accent);font-weight:700;text-decoration:none}'
      + '</style></head><body><div class="wrap">'
      + '<div class="cover"><div class="kind">Undangan ' + esc(TYPES[d.type]) + '</div>'
      + '<h1>' + esc(d.type === 'pernikahan' ? d.name1 + ' & ' + d.name2 : d.name1) + '</h1>'
      + (d.type !== 'pernikahan' && d.name2 ? '<p class="venue">' + esc(d.name2) + '</p>' : '')
      + photoHtml
      + '<p class="when">' + esc(when) + '</p>'
      + '<p class="venue">' + esc(d.venue) + (d.address ? '<br>' + esc(d.address) : '') + '</p>'
      + guestHtml
      + '<div class="count" id="count" aria-label="Hitung mundur">'
      + '<div><b id="cdD">–</b><span>hari</span></div><div><b id="cdH">–</b><span>jam</span></div>'
      + '<div><b id="cdM">–</b><span>menit</span></div><div><b id="cdS">–</b><span>detik</span></div></div>'
      + '<button type="button" class="btn" id="openBtn">Buka undangan</button>'
      + musicHtml
      + '</div>'
      + '<div id="isi" hidden>'
      + agendaHtml.replace('<section>', '<section class="card">')
      + '<section class="card"><h2>Waktu &amp; tempat</h2>'
      + '<p><b>' + esc(when) + '</b><br>' + esc(d.venue)
      + (d.address ? '<br>' + esc(d.address) : '') + '</p>'
      + mapsHtml
      + '<p style="margin:10px 0 0"><a class="btn ghost" href="/u/' + esc(code) + '/kalender.ics">Tambah ke kalender</a></p>'
      + '</section>'
      + '<section class="card"><h2>Konfirmasi kehadiran</h2>'
      + '<form id="rsvpForm">'
      + '<label for="rsvpName">Nama</label>'
      + '<input id="rsvpName" maxlength="80" required autocomplete="name" value="' + esc(guest) + '">'
      + '<div class="row"><div><label for="rsvpStatus">Kehadiran</label>'
      + '<select id="rsvpStatus"><option value="hadir">Hadir</option>'
      + '<option value="tidak">Tidak bisa hadir</option>'
      + '<option value="ragu">Masih ragu</option></select></div>'
      + '<div><label for="rsvpCount">Jumlah orang</label>'
      + '<input id="rsvpCount" type="number" min="1" max="10" value="1"></div></div>'
      + '<p style="margin:16px 0 0"><button type="submit" class="btn" id="rsvpBtn">Kirim konfirmasi</button></p>'
      + '<p class="note" id="rsvpNote">Nama dan konfirmasimu hanya dilihat penyelenggara acara.</p>'
      + '</form></section>'
      + '</div>'
      + '<footer>Undangan digital dibuat dengan <a href="/">SedotLink</a></footer>'
      + '</div><script>'
      + 'var target=new Date(' + JSON.stringify(targetIso) + ').getTime();'
      + 'function tick(){var ms=target-Date.now();if(ms<0)ms=0;'
      + 'var s=Math.floor(ms/1000);'
      + 'document.getElementById("cdD").textContent=Math.floor(s/86400);'
      + 'document.getElementById("cdH").textContent=Math.floor(s%86400/3600);'
      + 'document.getElementById("cdM").textContent=Math.floor(s%3600/60);'
      + 'document.getElementById("cdS").textContent=s%60;}'
      + 'tick();setInterval(tick,1000);'
      + 'var musik=document.getElementById("musik");'
      + 'document.getElementById("openBtn").addEventListener("click",function(){'
      + 'document.getElementById("isi").hidden=false;'
      + 'this.textContent="Undangan terbuka";this.disabled=true;'
      + 'if(musik){musik.play().catch(function(){});'
      + 'var b=document.getElementById("musikBtn");if(b)b.textContent="Jeda musik";}'
      + 'document.getElementById("isi").scrollIntoView({behavior:"smooth"});});'
      + 'var musikBtn=document.getElementById("musikBtn");'
      + 'if(musikBtn)musikBtn.addEventListener("click",function(){'
      + 'if(musik.paused){musik.play().catch(function(){});this.textContent="Jeda musik";}'
      + 'else{musik.pause();this.textContent="Putar musik";}});'
      + 'document.getElementById("rsvpForm").addEventListener("submit",function(e){'
      + 'e.preventDefault();var btn=document.getElementById("rsvpBtn");'
      + 'var note=document.getElementById("rsvpNote");btn.disabled=true;'
      + 'btn.textContent="Mengirim…";'
      + 'fetch("/api/undangan/' + code + '/rsvp",{method:"POST",'
      + 'headers:{"Content-Type":"application/json"},body:JSON.stringify({'
      + 'name:document.getElementById("rsvpName").value,'
      + 'status:document.getElementById("rsvpStatus").value,'
      + 'count:Number(document.getElementById("rsvpCount").value)||1})})'
      + '.then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})'
      + '.then(function(x){if(!x.ok)throw new Error(x.d.error||"Gagal mengirim.");'
      + 'note.textContent="Terima kasih, konfirmasimu sudah diterima penyelenggara.";'
      + 'btn.textContent="Sudah terkirim";})'
      + '.catch(function(err){note.textContent=err.message;btn.disabled=false;'
      + 'btn.textContent="Kirim konfirmasi";});});'
      + '</script></body></html>';
  }

  function icsFor(d, code) {
    const start = new Date(d.date + 'T' + d.time + ':00+07:00');
    const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);
    const fmt = (dt) => dt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const escIcs = (t) => String(t || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;')
      .replace(/,/g, '\\,').replace(/\n/g, '\\n');
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SedotLink//Undangan//ID',
      'BEGIN:VEVENT', 'UID:' + code + '@sedotlink', 'DTSTAMP:' + fmt(new Date()),
      'DTSTART:' + fmt(start), 'DTEND:' + fmt(end),
      'SUMMARY:' + escIcs('Undangan ' + inviteTitle(d)),
      'LOCATION:' + escIcs(d.venue + (d.address ? ', ' + d.address : '')),
      'DESCRIPTION:' + escIcs(d.agenda || ''),
      'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  }

  function notFound(res) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>Undangan tidak ditemukan — SedotLink</title>'
      + '<style>body{font-family:system-ui,sans-serif;background:#f6f6f4;color:#1c1e24;'
      + 'display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px}'
      + '.card{max-width:420px;text-align:center;background:#fff;border:1px solid #e3e3de;'
      + 'border-radius:16px;padding:32px 24px}a{color:#d81e4f;font-weight:700}</style></head>'
      + '<body><div class="card"><h1>Undangan tidak ditemukan</h1>'
      + '<p>Link undangannya tidak ada atau sudah dihapus.</p>'
      + '<p><a href="/">Kembali ke SedotLink</a></p></div></body></html>');
  }

  async function handleUndangan(req, res, u) {
    // Buat undangan.
    if (u.pathname === '/api/undangan' && req.method === 'POST') {
      const body = await readBody(req);
      const v = validateInvite(body);
      if (v.error) { sendJson(res, 400, { error: v.error }); return true; }
      if (rateLimited(rate, req, 10, 10 * 60 * 1000)) {
        sendJson(res, 429, { error: 'Terlalu banyak undangan dibuat. Tunggu beberapa menit ya.' });
        return true;
      }
      try {
        let code = '';
        for (let i = 0; i < 8 && !code; i++) {
          const cand = randomCode();
          if (!(await readInvite(cand))) code = cand;
        }
        if (!code) { sendJson(res, 500, { error: 'Gagal membuat kode undangan, coba lagi ya.' }); return true; }
        const ownerKey = crypto.randomBytes(12).toString('hex');
        const data = { ...v.data, ownerHash: sha256(ownerKey), createdAt: new Date().toISOString() };
        await writeInvite(code, data);
        const proto = req.headers['x-forwarded-proto']
          || (/^(localhost|127\.)/.test(req.headers.host || '') ? 'http' : 'https');
        const origin = proto + '://' + (req.headers.host || 'sedotlink.vercel.app');
        sendJson(res, 201, {
          code, ownerKey, title: inviteTitle(data),
          url: origin + '/u/' + code,
        });
      } catch (e) {
        sendJson(res, 502, { error: 'Undangan gagal dibuat: ' + e.message });
      }
      return true;
    }

    // RSVP: kirim (publik) & daftar (pemilik, pakai kode rahasia).
    const rsvpMatch = /^\/api\/undangan\/([a-z0-9]{10})\/rsvp$/.exec(u.pathname);
    if (rsvpMatch && req.method === 'POST') {
      const code = rsvpMatch[1];
      const body = await readBody(req);
      const name = clean(body.name, 80);
      const status = ['hadir', 'tidak', 'ragu'].includes(body.status) ? body.status : '';
      const count = Math.min(10, Math.max(1, parseInt(body.count, 10) || 1));
      if (!name) { sendJson(res, 400, { error: 'Isi namamu dulu ya.' }); return true; }
      if (!status) { sendJson(res, 400, { error: 'Pilih kehadiranmu dulu.' }); return true; }
      if (rateLimited(rsvpRate, req, 30, 10 * 60 * 1000)) {
        sendJson(res, 429, { error: 'Terlalu banyak konfirmasi terkirim. Tunggu sebentar ya.' });
        return true;
      }
      try {
        const invite = await readInvite(code);
        if (!invite) { sendJson(res, 404, { error: 'Undangan tidak ditemukan.' }); return true; }
        await addRsvp(code, { name, status, count, at: new Date().toISOString() });
        sendJson(res, 201, { ok: true });
      } catch (e) {
        sendJson(res, 502, { error: 'Konfirmasi gagal terkirim: ' + e.message });
      }
      return true;
    }
    if (rsvpMatch && req.method === 'GET') {
      const code = rsvpMatch[1];
      const key = String(u.searchParams.get('key') || '');
      try {
        const invite = await readInvite(code);
        if (!invite) { sendJson(res, 404, { error: 'Undangan tidak ditemukan.' }); return true; }
        const given = Buffer.from(sha256(key));
        const stored = Buffer.from(String(invite.ownerHash || ''));
        if (!key || given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) {
          sendJson(res, 403, { error: 'Kode pemilik salah. Pakai kode rahasia yang ditampilkan saat undangan dibuat.' });
          return true;
        }
        const list = await listRsvp(code);
        const summary = { hadir: 0, tidak: 0, ragu: 0, orangHadir: 0 };
        for (const r of list) {
          if (summary[r.status] != null) summary[r.status]++;
          if (r.status === 'hadir') summary.orangHadir += r.count || 1;
        }
        sendJson(res, 200, { code, title: inviteTitle(invite), summary, rsvp: list });
      } catch (e) {
        sendJson(res, 502, { error: 'Daftar RSVP gagal diambil: ' + e.message });
      }
      return true;
    }

    // Halaman undangan + kalender.
    const pageMatch = /^\/u\/([a-z0-9]{10})(\/kalender\.ics)?$/.exec(u.pathname);
    if (pageMatch && req.method === 'GET') {
      const code = pageMatch[1];
      let invite = null;
      try { invite = await readInvite(code); } catch {}
      if (!invite) { notFound(res); return true; }
      if (pageMatch[2]) {
        const body = icsFor(invite, code);
        res.writeHead(200, {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Disposition': 'attachment; filename="undangan-sedotlink.ics"',
        });
        res.end(body);
        return true;
      }
      const guest = clean(u.searchParams.get('to') || '', 80);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, must-revalidate',
      });
      res.end(invitePage(invite, code, guest));
      return true;
    }

    return false;
  }

  return { handleUndangan, validateInvite, inviteTitle };
};
