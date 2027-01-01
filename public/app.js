const PLATFORMS = [
  ['TikTok', /(^|\.)tiktok\.com$/], ['Instagram', /(^|\.)instagram\.com$/],
  ['Facebook', /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/], ['X / Twitter', /(^|\.)(x\.com|twitter\.com)$/],
  ['Threads', /(^|\.)(threads\.net|threads\.com)$/], ['Pinterest', /(^|\.)(pinterest\.com|pin\.it)$/],
  ['Reddit', /(^|\.)(reddit\.com|redd\.it)$/], ['Snapchat', /(^|\.)snapchat\.com$/],
  ['Likee', /(^|\.)likee\.video$/], ['Bilibili', /(^|\.)(bilibili\.com|b23\.tv)$/],
  ['Telegram', /(^|\.)(t\.me|telegram\.me)$/], ['LinkedIn', /(^|\.)(linkedin\.com|lnkd\.in)$/],
  ['Bigo Live', /(^|\.)bigo\.tv$/], ['Xiaohongshu', /(^|\.)(xiaohongshu\.com|xhslink\.com|rednote\.com)$/],
  ['Dailymotion', /(^|\.)(dailymotion\.com|dai\.ly)$/], ['Vimeo', /(^|\.)vimeo\.com$/],
  ['Twitch', /(^|\.)twitch\.tv$/], ['SoundCloud', /(^|\.)soundcloud\.com$/],
  ['Streamable', /(^|\.)streamable\.com$/], ['Rumble', /(^|\.)rumble\.com$/],
  ['Odysee', /(^|\.)odysee\.com$/], ['Tumblr', /(^|\.)(tumblr\.com|tmblr\.co)$/],
  ['Imgur', /(^|\.)imgur\.com$/], ['Flickr', /(^|\.)(flickr\.com|flic\.kr)$/],
  ['VK', /(^|\.)(vk\.com|vkvideo\.ru|vk\.ru)$/], ['Weibo', /(^|\.)(weibo\.com|weibo\.cn)$/],
  ['Niconico', /(^|\.)(nicovideo\.jp|nico\.ms)$/], ['Bandcamp', /(^|\.)bandcamp\.com$/],
  ['Mixcloud', /(^|\.)mixcloud\.com$/], ['Audiomack', /(^|\.)audiomack\.com$/],
];
const $ = (id) => document.getElementById(id);
const chipsEl = $('chips');
PLATFORMS.forEach(([name]) => {
  const c = document.createElement('span');
  c.className = 'chip'; c.dataset.name = name;
  c.innerHTML = '<i></i>' + name;
  chipsEl.appendChild(c);
});

function detect(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const hit = PLATFORMS.find(([, re]) => re.test(host));
    return hit ? hit[0] : null;
  } catch { return null; }
}
function paintChips() {
  const val = $('url').value.trim();
  const p = detect(val);
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.name === p));
  $('detected').innerHTML = p
    ? 'Platform terdeteksi: <b>' + p + '</b> — tinggal tekan Cari Media.'
    : (val ? 'Link belum dikenali, tapi tetap bisa dicoba.' : '');
}
$('url').addEventListener('input', paintChips);
$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
$('paste').addEventListener('click', async () => {
  try { $('url').value = await navigator.clipboard.readText(); paintChips(); search(); }
  catch { $('url').focus(); }
});
$('go').addEventListener('click', search);
$('clearHistory').addEventListener('click', () => {
  localStorage.removeItem('sedotlink-history'); 
paintHistory();
});

function fmtDuration(s) {
  if (!s) return '';
  const m = Math.floor(s / 60), d = Math.round(s % 60);
  return m + ':' + String(d).padStart(2, '0');
}
function showErr(msg) { const e = $('err'); e.textContent = msg; e.style.display = msg ? 'block' : 'none'; }

async function search() {
  const url = $('url').value.trim();
  showErr('');
  $('result').style.display = 'none';
  clearPlayer();
  if (!url) return showErr('Tempel link-nya dulu.');
  const btn = $('go');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Mencari media…';
  $('skeleton').style.display = 'block';
  try {
    const r = await fetch('/api/info', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Gagal mengambil media.');
    render(url, data);
    saveHistory(url, data);
  } catch (e) {
    showErr(e.message + ' Kalau link-nya dari akun privat atau butuh login, media memang tidak bisa diambil.');
  } finally {
    btn.disabled = false; btn.textContent = 'Cari Media';
    $('skeleton').style.display = 'none';
  }
}

function dlUrl(url, title, kind, height) {
  const q = new URLSearchParams({ url, title, kind });
  if (height) q.set('height', height);
  return '/api/download?' + q.toString();
}

const DL_ICON = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v11"/><path d="m6.5 10 5.5 5.5L17.5 10"/><path d="M4 20h16"/></svg>';

// Cegah seleksi/salin teks di luar kolom input (klik & tombol tetap jalan).
['selectstart', 'copy', 'contextmenu', 'dragstart'].forEach((ev) => {
  document.addEventListener(ev, (e) => {
    if (e.target.closest && e.target.closest('input, textarea')) return;
    e.preventDefault();
  });
});

function clearPlayer() {
  const player = $('player');
  player.pause();
  player.removeAttribute('src');
  player.removeAttribute('poster');
  player.load();
  $('playerWrap').style.display = 'none';
  $('playerErr').style.display = 'none';
}
$('player').addEventListener('error', () => {
  if ($('player').getAttribute('src')) $('playerErr').style.display = 'block';
}, true);

function render(url, d) {
  // Pratinjau memutar file video aslinya yang akan diunduh (bukan pemutar
  // platform): tonton dulu, baru tekan tombol unduh di bawah.
  const wrap = $('playerWrap'), player = $('player');
  if (d.preview_url) {
    $('playerBadge').textContent = d.platform;
    $('playerErr').textContent = 'Pratinjau tidak bisa diputar di browser ini, tapi tombol unduh di bawah tetap bisa dipakai.';
    $('playerErr').style.display = 'none';
    player.style.display = '';
    if (d.thumbnail) player.poster = d.thumbnail;
    player.src = d.preview_url;
    wrap.style.display = 'block';
  } else if ((d.hasVideo || (d.heights || []).length) && !(d.images || []).length) {
    // Video ada tapi pratinjau tidak tersedia: bilang terus terang,
    // jangan diam saja seperti tidak ada videonya.
    clearPlayer();
    $('playerBadge').textContent = d.platform;
    player.style.display = 'none';
    const err = $('playerErr');
    err.textContent = 'Pratinjau tidak tersedia untuk video ini, tapi tombol unduh di bawah tetap bisa dipakai.';
    err.style.display = 'block';
    wrap.style.display = 'block';
  } else {
    clearPlayer();
  }
  $('platform').textContent = d.platform;
  $('title').textContent = d.title;
  $('thumb').src = d.thumbnail || '';
  $('thumb').style.display = d.thumbnail ? 'block' : 'none';
  const dur = $('dur');
  dur.textContent = fmtDuration(d.duration);
  dur.style.display = d.duration ? 'block' : 'none';
  $('meta').textContent = [d.uploader ? 'oleh ' + d.uploader : '',
    d.duration ? 'Durasi ' + fmtDuration(d.duration) : ''].filter(Boolean).join(' · ');
  const box = $('downloads');
  box.innerHTML = '';
  const add = (label, href, cls) => {
    const wrap = document.createElement('div');
    wrap.className = 'dlwrap' + (cls === 'video' ? ' video' : '');
    const a = document.createElement('a');
    a.className = 'dl ' + cls; a.href = href;
    a.innerHTML = DL_ICON + '<span>' + label + '</span>';
    const share = document.createElement('button');
    share.type = 'button'; share.className = 'dlshare';
    share.title = 'Bagikan langsung ke WhatsApp/Telegram/aplikasi lain';
    share.setAttribute('aria-label', 'Bagikan ' + label);
    share.innerHTML = SHARE_ICON;
    share.addEventListener('click', () => shareFromUrl(href, 'SedotLink - ' + d.title, share, $('shareStat')));
    wrap.append(a, share);
    box.appendChild(wrap);
  };
  const hasVideo = d.hasVideo || (d.heights || []).length || d.preview_url;
  if (hasVideo) {
    add('Unduh Video Terbaik', dlUrl(url, d.title, 'video'), 'video');
    (d.heights || []).slice(0, 3).forEach((h) => add('Video ' + h + 'p', dlUrl(url, d.title, 'video', h), 'alt'));
  }
  if (d.hasAudio) {
    add('Unduh Audio Saja', dlUrl(url, d.title, 'audio'), 'audio');
    add('Unduh MP3 + Cover', dlUrl(url, d.title, 'mp3'), 'mp3');
  }
  renderGallery(d);
  $('result').style.display = 'block';
  $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// --- Galeri foto & slideshow ---------------------------------------------
let currentPhotos = [];
function triggerDownload(href) {
  const a = document.createElement('a');
  a.href = href;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function renderGallery(d) {
  const gallery = $('gallery'), grid = $('galleryGrid');
  currentPhotos = Array.isArray(d.images) ? d.images : [];
  grid.innerHTML = '';
  if (!currentPhotos.length) { gallery.style.display = 'none'; return; }
  const liveCount = currentPhotos.filter((im) => im.live).length;
  $('galleryTitle').textContent = 'Foto (' + currentPhotos.length + ')'
    + (liveCount ? ' · ' + liveCount + ' Live Photo' : '');
  $('downloadAllLive').style.display = liveCount ? '' : 'none';
  currentPhotos.forEach((im, i) => {
    const item = document.createElement('div');
    item.className = 'gitem';
    const img = document.createElement('img');
    img.src = im.thumb; img.alt = 'Foto ' + (i + 1); img.loading = 'lazy'; img.draggable = false;
    const n = document.createElement('span');
    n.className = 'n'; n.textContent = i + 1;
    item.append(img, n);
    if (im.live && im.live_download) {
      // Slide bergerak: badge LIVE + tombol live photo-nya sendiri,
      // di samping tombol foto diam biasa.
      const badge = document.createElement('span');
      badge.className = 'livebadge'; badge.textContent = 'LIVE';
      const liveBtn = document.createElement('a');
      liveBtn.className = 'livebtn';
      liveBtn.href = im.live_download;
      liveBtn.innerHTML = DL_ICON + '<span>Unduh Live Photo</span>';
      item.append(badge, liveBtn);
    }
    const a = document.createElement('a');
    a.href = im.download;
    a.innerHTML = DL_ICON + '<span>' + (im.live ? 'Unduh Foto' : 'Unduh') + '</span>';
    item.appendChild(a);
    const shareA = document.createElement('a');
    shareA.href = '#';
    shareA.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
    shareA.addEventListener('click', (e) => {
      e.preventDefault();
      shareFromUrl(im.live && im.live_download ? im.live_download : im.download,
        'SedotLink - foto ' + (i + 1), shareA, $('shareStat'));
    });
    item.appendChild(shareA);
    grid.appendChild(item);
  });
  gallery.style.display = 'block';
}
$('downloadAllPhotos').addEventListener('click', async () => {
  for (const im of currentPhotos) {
    triggerDownload(im.download);
    await new Promise((r) => setTimeout(r, 900));
  }
});
$('downloadAllLive').addEventListener('click', async () => {
  for (const im of currentPhotos) {
    if (!im.live || !im.live_download) continue;
    triggerDownload(im.live_download);
    await new Promise((r) => setTimeout(r, 1200));
  }
});

// --- Antrian banyak link ---------------------------------------------------
let queueItems = [];
function extractUrls(text) {
  const found = String(text || '').match(/https?:\/\/[^\s"'<>]+/gi) || [];
  const cleaned = found.map((u) => u.replace(/[),.;]+$/, ''));
  return [...new Set(cleaned)].slice(0, 10);
}
function queueStatus(item, label, cls) {
  item.statusEl.textContent = label;
  item.statusEl.className = 'qstatus' + (cls ? ' ' + cls : '');
}
async function processQueue() {
  const urls = extractUrls($('queueInput').value);
  const list = $('queueList');
  list.innerHTML = '';
  queueItems = [];
  $('queueDownloadAll').disabled = true;
  if (!urls.length) {
    list.innerHTML = '<div class="qitem"><div class="qerr">Tidak ada link yang terbaca. Tempel link-nya, satu per baris.</div></div>';
    return;
  }
  const btn = $('queueGo');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Memproses antrian…';
  for (const url of urls) {
    const el = document.createElement('div');
    el.className = 'qitem';
    el.innerHTML = '<div class="qtop"><div style="min-width:0"><div class="qtitle"></div>' +
      '<div class="qurl"></div></div><span class="qstatus">Menunggu</span></div>';
    el.querySelector('.qtitle').textContent = detect(url) || 'Media';
    el.querySelector('.qurl').textContent = url;
    list.appendChild(el);
    queueItems.push({ url, el, statusEl: el.querySelector('.qstatus'), data: null });
  }
  // Proses info bergantian, satu per satu, biar server tidak kewalahan.
  for (const item of queueItems) {
    queueStatus(item, 'Mencari…', 'busy');
    try {
      const r = await fetch('/api/info', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: item.url }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Gagal mengambil media.');
      item.data = data;
      item.el.querySelector('.qtitle').textContent = data.title;
      queueStatus(item, 'Siap', 'ok');
      const btns = document.createElement('div');
      btns.className = 'qbtns';
      const addBtn = (label, href, cls) => {
        const a = document.createElement('a');
        a.href = href; a.textContent = label; if (cls) a.className = cls;
        btns.appendChild(a);
      };
      if (data.hasVideo || (data.heights || []).length || data.preview_url) {
        addBtn('Video terbaik', dlUrl(item.url, data.title, 'video'), 'main');
      }
      if (data.hasAudio) {
        addBtn('Audio', dlUrl(item.url, data.title, 'audio'));
        addBtn('MP3 + Cover', dlUrl(item.url, data.title, 'mp3'), 'mp3');
      }
      if ((data.images || []).length) {
        addBtn('Foto (' + data.images.length + ')', data.images[0].download);
      }
      (data.images || []).forEach((im, i) => {
        if (im.live && im.live_download) addBtn('Live Photo ' + (i + 1), im.live_download, 'mp3');
      });
      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
      shareBtn.addEventListener('click', () => {
        const href = (data.hasVideo || (data.heights || []).length || data.preview_url)
          ? dlUrl(item.url, data.title, 'video')
          : (data.images && data.images.length ? data.images[0].download
            : dlUrl(item.url, data.title, 'audio'));
        shareFromUrl(href, 'SedotLink - ' + data.title, shareBtn, $('shareStat'));
      });
      btns.appendChild(shareBtn);
      item.el.appendChild(btns);
      saveHistory(item.url, data);
    } catch (e) {
      queueStatus(item, 'Gagal', 'fail');
      const err = document.createElement('div');
      err.className = 'qerr'; err.textContent = e.message;
      item.el.appendChild(err);
    }
  }
  btn.disabled = false;
  btn.textContent = 'Proses antrian';
  $('queueDownloadAll').disabled = !queueItems.some((i) => i.data);
}
$('queueGo').addEventListener('click', processQueue);
$('queueDownloadAll').addEventListener('click', async () => {
  for (const item of queueItems) {
    if (!item.data) continue;
    const d = item.data;
    const href = (d.hasVideo || (d.heights || []).length || d.preview_url)
      ? dlUrl(item.url, d.title, 'video')
      : (d.images && d.images.length ? d.images[0].download : dlUrl(item.url, d.title, 'audio'));
    triggerDownload(href);
    await new Promise((r) => setTimeout(r, 1200));
  }
});

// --- Install PWA + share target ---------------------------------------------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('installHint').style.display = 'none';
});
$('installBtn').addEventListener('click', async () => {
  if (installPrompt) {
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
  } else {
    const hint = $('installHint');
    hint.style.display = hint.style.display === 'block' ? 'none' : 'block';
    hint.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
});
if (window.matchMedia('(display-mode: standalone)').matches) {
  $('installBtn').style.display = 'none';
}
// --- Update paksa (v7.7.0): klien lama pernah bertahan di versi rusak
// karena service worker tidak pernah diperiksa ulang. Sekarang: periksa
// SW baru tiap halaman dibuka/kembali terlihat, muat ulang sekali saat
// SW baru mengambil alih, dan bandingkan versi halaman dengan server.
const PAGE_VERSION = '7.9.0';
if ('serviceWorker' in navigator) {
  let swReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloaded || sessionStorage.getItem('sl-sw-reloaded')) return;
    swReloaded = true;
    sessionStorage.setItem('sl-sw-reloaded', '1');
    location.reload();
  });
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
      const check = () => reg.update().catch(() => {});
      check();
      document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
      setInterval(check, 30 * 60 * 1000);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (nw) nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) nw.postMessage({ type: 'SKIP_WAITING' });
        });
      });
    } catch (e) { /* SW gagal: halaman tetap jalan dari jaringan */ }
  });
}
async function hardReload() {
  try {
    if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map((k) => caches.delete(k))); }
    if ('serviceWorker' in navigator) { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map((r) => r.unregister())); }
  } catch (e) {}
  location.reload();
}
(async function versionCheck() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    if (!r.ok) return;
    const h = await r.json();
    if (!h.version || h.version === PAGE_VERSION) return;
    const bar = document.createElement('div');
    bar.setAttribute('role', 'alert');
    bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:9999;background:#1d1430;color:#fff;border:1px solid #a855f7;border-radius:16px;padding:14px 16px;display:flex;gap:12px;align-items:center;justify-content:space-between;box-shadow:0 12px 32px rgba(0,0,0,.45);font-size:15px';
    bar.innerHTML = '<span>Versi baru SedotLink (' + h.version + ') tersedia. Muat ulang biar perbaikan terpakai.</span>';
    const btn = document.createElement('button');
    btn.textContent = 'Muat Ulang';
    btn.style.cssText = 'flex:0 0 auto;min-height:48px;padding:0 18px;border:0;border-radius:12px;background:linear-gradient(90deg,#a855f7,#ec4899,#f97316);color:#fff;font-weight:700;font-size:15px;cursor:pointer';
    btn.addEventListener('click', hardReload);
    bar.appendChild(btn);
    document.body.appendChild(bar);
  } catch (e) { /* offline: abaikan */ }
})();
// Dibuka dari menu Bagikan aplikasi lain: ?url= / ?text= / ?title=
(function fromShareTarget() {
  const q = new URLSearchParams(location.search);
  const shared = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
  const found = extractUrls(shared);
  if (found.length) {
    $('url').value = found[0];
    paintChips();
    history.replaceState(null, '', location.pathname);
    search();
  }
})();

function saveHistory(url, d) {
  const key = 'sedotlink-history';
  let list = [];
  try { list = JSON.parse(localStorage.getItem(key) || '[]'); } catch {}
  list = [{ url, title: d.title, platform: d.platform }, ...list.filter((x) => x.url !== url)].slice(0, 8);
  localStorage.setItem(key, JSON.stringify(list));
  paintHistory();
}
function paintHistory() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem('sedotlink-history') || '[]'); } catch {}
  $('historyWrap').style.display = list.length ? 'block' : 'none';
  $('history').innerHTML = list.map((x) =>
    '<div class="hitem"><span><b>' + String(x.platform).replace(/</g, '&lt;') + '</b> · ' +
    String(x.title).replace(/</g, '&lt;') + '</span>' +
    '<a href="#" data-url="' + encodeURIComponent(x.url) + '">Buka lagi</a></div>').join('');
  document.querySelectorAll('#history a').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    $('url').value = decodeURIComponent(a.dataset.url);
    paintChips(); search();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
}
// --- Bagikan langsung (Web Share API dengan file) ---------------------------
// File hasil diambil sebagai blob dari endpoint unduh yang sama, lalu
// dibagikan ke WhatsApp/Telegram/aplikasi lain. Bila browser tidak
// mendukung share file, fallback membagikan link halamannya.
const SHARE_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="m8.6 10.6 6.8-3.2M8.6 13.4l6.8 3.2"/></svg>';
function filenameFromDisposition(res, fallback) {
  const cd = res.headers.get('Content-Disposition') || '';
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="([^"]+)"/i.exec(cd);
  if (m) { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }
  return fallback || 'SedotLink';
}
async function shareFromUrl(url, fallbackName, btn, statEl) {
  const say = (msg) => { if (statEl) { statEl.textContent = msg; statEl.style.display = msg ? 'block' : 'none'; } };
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Menyiapkan file…'; }
  say('Menyiapkan file untuk dibagikan…');
  try {
    const r = await fetch(url);
    if (!r.ok) {
      let msg = 'File gagal disiapkan.';
      try { msg = (await r.json()).error || msg; } catch {}
      throw new Error(msg);
    }
    const blob = await r.blob();
    const name = filenameFromDisposition(r, fallbackName);
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      say('');
    } else if (navigator.share) {
      await navigator.share({ title: 'SedotLink', text: name, url: location.href });
      say('Browser ini belum mendukung bagikan file langsung, jadi yang dibagikan link SedotLink-nya. File-nya tetap bisa diunduh pakai tombol unduh.');
    } else {
      say('Browser ini belum mendukung bagikan langsung. Unduh dulu file-nya pakai tombol unduh, lalu bagikan dari galeri/file manager.');
    }
  } catch (e) {
    if (e && e.name === 'AbortError') say('');
    else say(e.message || 'Gagal membagikan.');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = old; }
  }
}
async function shareBlob(blob, name, btn, statEl) {
  const say = (msg) => { if (statEl) { statEl.textContent = msg; statEl.style.display = msg ? 'block' : 'none'; } };
  try {
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      say('');
    } else if (navigator.share) {
      await navigator.share({ title: 'SedotLink', text: name, url: location.href });
      say('Browser ini belum mendukung bagikan file langsung, jadi yang dibagikan link SedotLink-nya. File-nya tetap bisa diunduh pakai tombol unduh.');
    } else {
      say('Browser ini belum mendukung bagikan langsung. Unduh dulu file-nya, lalu bagikan dari galeri/file manager.');
    }
  } catch (e) {
    if (!e || e.name !== 'AbortError') say((e && e.message) || 'Gagal membagikan.');
    else say('');
  }
}

// --- Tab mode ----------------------------------------------------------------
document.querySelectorAll('.tabs button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b ? 'true' : 'false'); });
    ['panelDownload', 'panelConverter', 'panelProfile', 'panelShort', 'panelPhoto', 'panelDoc'].forEach((id) => {
      $(id).classList.toggle('on', id === b.dataset.panel);
    });
  });
});

// --- Converter file dari HP ----------------------------------------------------
const CONVERT_TARGETS = {
  video: [
    ['Video', [['mp4', 'MP4'], ['webm', 'WEBM'], ['mkv', 'MKV'], ['mov', 'MOV'],
      ['avi', 'AVI'], ['mp4mute', 'MP4 tanpa suara']]],
    ['Animasi & gambar', [['gif', 'GIF'], ['asticker', 'Stiker animasi WebP'],
      ['frame', 'Ambil frame JPG']]],
    ['Audio', [['mp3', 'MP3'], ['mp3cover', 'MP3 + cover frame'], ['m4a', 'M4A'],
      ['flac', 'FLAC'], ['wav', 'WAV']]],
  ],
  audio: [
    ['Audio', [['mp3', 'MP3'], ['m4a', 'M4A'], ['aac', 'AAC'], ['ogg', 'OGG'],
      ['opus', 'OPUS'], ['flac', 'FLAC'], ['wav', 'WAV'], ['aiff', 'AIFF']]],
  ],
  photo: [
    ['Foto', [['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP'], ['bmp', 'BMP'],
      ['tiff', 'TIFF'], ['ico', 'ICO'], ['pdf', 'PDF'], ['sticker', 'Stiker WebP 512'],
      ['jernih2', 'Jernihkan 2×'], ['jernih4', 'Jernihkan 4×']]],
  ],
  unknown: [
    ['Umum', [['mp3', 'MP3'], ['mp4', 'MP4'], ['webm', 'WEBM'], ['gif', 'GIF'],
      ['jpg', 'JPG'], ['webp', 'WebP'], ['pdf', 'PDF']]],
  ],
};
// Pengaturan yang muncul per target hasil.
function convertOptDefs(kind, target) {
  const defs = [];
  const trim = [
    ['start', 'Mulai dari detik', 'number', 0],
    ['dur', 'Durasi detik (0 = habis)', 'number', 0],
  ];
  const audioSet = [
    ['bitrate', 'Bitrate audio', 'select', [['128', '128 kbps'], ['192', '192 kbps'], ['320', '320 kbps']], '192'],
    ['channels', 'Kanal', 'select', [['0', 'Asli'], ['1', 'Mono'], ['2', 'Stereo']], '0'],
    ['loudnorm', 'Normalisasi volume', 'checkbox'],
  ];
  const resSet = [['res', 'Resolusi maks', 'select',
    [['0', 'Asli'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']], '0']];
  if (['mp4', 'webm', 'mkv', 'mov', 'avi', 'mp4mute'].includes(target)) {
    defs.push(...trim, ...resSet);
    if (target === 'mp4') {
      defs.push(['targetmb', 'Target ukuran', 'select',
        [['0', 'Bebas (kualitas)'], ['5', 'Di bawah 5 MB'], ['10', 'Di bawah 10 MB'],
         ['16', 'Di bawah 16 MB']], '0']);
    }
  } else if (target === 'gif') {
    defs.push(...trim,
      ['gifw', 'Lebar GIF', 'select', [['320', '320 px'], ['480', '480 px'], ['640', '640 px']], '480'],
      ['giffps', 'FPS GIF', 'select', [['8', '8 fps'], ['12', '12 fps'], ['15', '15 fps'], ['24', '24 fps']], '12']);
  } else if (target === 'asticker') {
    defs.push(['start', 'Mulai dari detik', 'number', 0],
      ['dur', 'Durasi detik (0 = 3 detik)', 'number', 0]);
  } else if (target === 'frame') {
    defs.push(['frameat', 'Ambil di detik ke', 'number', 1],
      ['width', 'Lebar hasil', 'select',
        [['0', 'Asli'], ['320', '320 px'], ['640', '640 px'], ['800', '800 px'],
         ['1080', '1080 px'], ['1600', '1600 px']], '0'],
      ['quality', 'Kualitas JPG (40–100)', 'number', 85]);
  } else if (['mp3', 'mp3cover', 'm4a', 'aac', 'opus'].includes(target)) {
    defs.push(...trim, ...audioSet);
    if (target === 'mp3cover') defs.push(['frameat', 'Cover dari detik ke', 'number', 1]);
  } else if (['ogg', 'flac', 'wav', 'aiff'].includes(target)) {
    defs.push(...trim, audioSet[1], audioSet[2]);
  } else if (['jpg', 'webp'].includes(target)) {
    defs.push(['width', 'Lebar hasil', 'select',
        [['0', 'Asli'], ['320', '320 px'], ['640', '640 px'], ['800', '800 px'],
         ['1080', '1080 px'], ['1600', '1600 px']], '0'],
      ['quality', 'Kualitas (40–100)', 'number', 85]);
  } else if (['png', 'bmp', 'tiff', 'pdf'].includes(target)) {
    defs.push(['width', 'Lebar hasil', 'select',
      [['0', 'Asli'], ['320', '320 px'], ['640', '640 px'], ['800', '800 px'],
       ['1080', '1080 px'], ['1600', '1600 px']], '0']);
  }
  return defs;
}
let convertKind = 'unknown';
function renderConvertOpts() {
  const box = $('convertOpts');
  const defs = convertOptDefs(convertKind, convertTarget);
  box.innerHTML = '';
  if (!defs.length) { box.style.display = 'none'; return; }
  const title = document.createElement('div');
  title.className = 'opttitle';
  title.textContent = 'Pengaturan (opsional)';
  const grid = document.createElement('div');
  grid.className = 'optgrid';
  defs.forEach(([name, label, type, options, dflt]) => {
    const wrap = document.createElement('label');
    if (type === 'checkbox') {
      wrap.className = 'check';
      const input = document.createElement('input');
      input.type = 'checkbox'; input.name = 'opt_' + name;
      const span = document.createElement('span');
      span.textContent = label;
      wrap.append(input, span);
    } else if (type === 'select') {
      wrap.textContent = label;
      const sel = document.createElement('select');
      sel.name = 'opt_' + name;
      options.forEach(([v, text]) => {
        const op = document.createElement('option');
        op.value = v; op.textContent = text;
        if (v === dflt) op.selected = true;
        sel.appendChild(op);
      });
      wrap.appendChild(sel);
    } else {
      wrap.textContent = label;
      const input = document.createElement('input');
      input.type = 'number'; input.name = 'opt_' + name;
      input.min = '0'; input.step = 'any'; input.value = options;
      wrap.appendChild(input);
    }
    grid.appendChild(wrap);
  });
  box.append(title, grid);
  box.style.display = 'block';
}
let convertSelected = null;
let convertTarget = '';
function fmtSize(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' byte';
}
function convertErr(msg) {
  const e = $('convertErr');
  e.textContent = msg || '';
  e.style.display = msg ? 'block' : 'none';
}
$('convertFile').addEventListener('change', () => {
  const file = $('convertFile').files[0];
  convertErr('');
  $('convertResult').style.display = 'none';
  $('convertResult').innerHTML = '';
  if (!file) return;
  if (file.size > 50 * 1024 * 1024) {
    convertSelected = null;
    $('convertInfo').style.display = 'none';
    $('convertTargets').style.display = 'none';
    $('convertOpts').style.display = 'none';
    $('convertGo').style.display = 'none';
    return convertErr('File "' + file.name + '" ukurannya ' + fmtSize(file.size)
      + ', melebihi batas 50 MB. Pilih file yang lebih kecil ya.');
  }
  convertSelected = file;
  const kind = file.type.startsWith('video/') || file.type === 'image/gif' ? 'video'
    : file.type.startsWith('audio/') ? 'audio'
    : file.type.startsWith('image/') ? 'photo' : 'unknown';
  const kindLabel = { video: 'Video', audio: 'Audio', photo: 'Foto', unknown: 'File' }[kind];
  const info = $('convertInfo');
  info.innerHTML = '';
  const nameEl = document.createElement('div');
  nameEl.textContent = file.name;
  nameEl.style.fontWeight = '800';
  const metaEl = document.createElement('div');
  metaEl.className = 'meta2';
  metaEl.textContent = kindLabel + ' · ' + fmtSize(file.size);
  info.append(nameEl, metaEl);
  info.style.display = 'block';
  convertKind = kind;
  const box = $('convertTargets');
  box.innerHTML = '';
  convertTarget = '';
  CONVERT_TARGETS[kind].forEach(([group, items]) => {
    const head = document.createElement('div');
    head.className = 'targetgroup';
    head.textContent = group;
    box.appendChild(head);
    items.forEach(([value, label]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label;
      if (!convertTarget) { b.classList.add('on'); convertTarget = value; }
      b.addEventListener('click', () => {
        box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        convertTarget = value;
        renderConvertOpts();
      });
      box.appendChild(b);
    });
  });
  box.style.display = 'flex';
  renderConvertOpts();
  $('convertGo').style.display = 'block';
});
function setConvertProgress(pct, text) {
  const box = $('convertProgress');
  const pbox = $('photoProgress');
  if (pct === null) {
    box.style.display = 'none';
    if (pbox) pbox.style.display = 'none';
    return;
  }
  box.style.display = 'block';
  $('convertProgressFill').style.width = Math.max(0, Math.min(100, pct)) + '%';
  $('convertProgressText').textContent = text;
  if (pbox) {
    pbox.style.display = 'block';
    $('photoProgressFill').style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('photoProgressText').textContent = text;
  }
}
function renderConvertResult(blob, name) {
  const result = $('convertResult');
  result.innerHTML = '';
  const objUrl = URL.createObjectURL(blob);
  if (blob.type === 'application/pdf') {
    const fr = document.createElement('iframe');
    fr.className = 'preview'; fr.src = objUrl;
    fr.style.width = '100%'; fr.style.height = '420px'; fr.style.border = '0';
    result.appendChild(fr);
  } else if (blob.type.startsWith('video/') || blob.type === 'image/gif') {
    const v = document.createElement(blob.type === 'image/gif' ? 'img' : 'video');
    v.className = 'preview'; v.src = objUrl;
    if (v.tagName === 'VIDEO') { v.controls = true; v.playsInline = true; }
    result.appendChild(v);
  } else if (blob.type.startsWith('image/')) {
    const img = document.createElement('img');
    img.className = 'preview'; img.src = objUrl; img.alt = 'Hasil konversi';
    result.appendChild(img);
  } else if (blob.type.startsWith('audio/')) {
    const a = document.createElement('audio');
    a.controls = true; a.src = objUrl;
    result.appendChild(a);
  }
  const meta = document.createElement('div');
  meta.className = 'profilemeta';
  meta.innerHTML = '<b></b><br>' + fmtSize(blob.size) + ' · siap diunduh atau dibagikan';
  meta.querySelector('b').textContent = name;
  const btns = document.createElement('div');
  btns.className = 'resultbtns';
  const dl = document.createElement('a');
  dl.className = 'dl video'; dl.href = objUrl; dl.download = name;
  dl.innerHTML = DL_ICON + '<span>Unduh hasil</span>';
  const share = document.createElement('button');
  share.type = 'button'; share.className = 'sharebtn';
  share.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
  const stat = document.createElement('div');
  stat.className = 'sharestat';
  share.addEventListener('click', () => shareBlob(blob, name, share, stat));
  btns.append(dl, share);
  result.append(meta, btns, stat);
  result.style.display = 'block';
  result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function collectConvertOpts() {
  const opts = {};
  document.querySelectorAll('#convertOpts [name^="opt_"]').forEach((el) => {
    opts[el.name.slice(4)] = el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
  });
  return opts;
}
// Fetch dengan coba-ulang sekali dan pesan error yang menyebut langkahnya,
// bukan "failed to fetch" mentah dari browser.
function friendlyFetchError(step, e) {
  const m = String((e && e.message) || e || '');
  if (/failed to fetch|networkerror|load failed/i.test(m)) {
    return new Error('Koneksi putus saat ' + step
      + '. Cek internetmu, lalu tekan tombolnya lagi ya.');
  }
  return e instanceof Error ? e : new Error(m);
}
async function fetchRetry(url, opts, step) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await fetch(url, opts); }
    catch (e) {
      lastErr = e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
    }
  }
  throw friendlyFetchError(step, lastErr);
}
// Upload file LANGSUNG ke Vercel Blob (tidak lewat server SedotLink),
// jadi file di atas ±4,5 MB tidak ditolak platform.
async function uploadToBlob(file, onProgress, prefix) {
  const progress = onProgress || setConvertProgress;
  const ext = (file.name.match(/\.([A-Za-z0-9]{1,8})$/) || [, 'bin'])[1].toLowerCase();
  const pathname = (prefix || 'converter/in/') + Date.now().toString(36) + '-'
    + Math.random().toString(36).slice(2, 12) + '.' + ext;
  const tokenRes = await fetchRetry('/api/blob-upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'blob.generate-client-token',
      payload: {
        pathname,
        clientPayload: JSON.stringify({ size: file.size }),
        multipart: false,
      },
    }),
  });
  if (!tokenRes.ok) {
    let msg = 'Gagal menyiapkan upload ke penyimpanan.';
    try { msg = (await tokenRes.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  const { clientToken } = await tokenRes.json();
  const storeId = String(clientToken || '').split('_')[3] || '';
  const contentType = file.type || 'application/octet-stream';
  progress(0, 'Mengupload ke penyimpanan… 0%');
  const uploaded = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', 'https://vercel.com/api/blob/?pathname=' + encodeURIComponent(pathname));
    xhr.setRequestHeader('authorization', 'Bearer ' + clientToken);
    xhr.setRequestHeader('x-api-version', '13');
    xhr.setRequestHeader('x-vercel-blob-store-id', storeId);
    xhr.setRequestHeader('x-vercel-blob-access', 'public');
    xhr.setRequestHeader('x-content-type', contentType);
    xhr.setRequestHeader('x-content-length', String(file.size));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round(e.loaded / e.total * 100);
        progress(pct, 'Mengupload ke penyimpanan… ' + pct + '% ('
          + fmtSize(e.loaded) + ' dari ' + fmtSize(e.total) + ')');
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch { reject(new Error('Upload selesai tapi respons penyimpanan tidak terbaca.')); }
      } else {
        reject(new Error('Upload ke penyimpanan gagal (HTTP ' + xhr.status + '). Coba lagi ya.'));
      }
    };
    xhr.onerror = () => reject(new Error('Upload ke penyimpanan gagal karena jaringan. Coba lagi ya.'));
    xhr.send(file);
  });
  progress(100, 'Upload selesai, memproses di server…');
  return uploaded;
}
async function convertViaBlob(file, target, opts, onProgress) {
  const progress = onProgress || setConvertProgress;
  const uploaded = await uploadToBlob(file, progress);
  const r = await fetchRetry('/api/convert-blob', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      blobUrl: uploaded.url, fileName: file.name, target, opts,
    }),
  }, 'mengirim file ke server untuk diproses');
  if (!r.ok) {
    let msg = 'Konversi gagal.';
    try { msg = (await r.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  const out = await r.json();
  progress(100, 'Mengambil hasil dari server…');
  const fileRes = await fetchRetry(out.url, undefined, 'mengambil hasil dari server');
  if (!fileRes.ok) throw new Error('Hasil konversi tidak bisa diambil dari penyimpanan.');
  const blob = new Blob([await fileRes.arrayBuffer()], { type: out.mime });
  // Hasil sudah di tangan browser: bersihkan salinan di penyimpanan.
  fetch('/api/blob-cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: out.url }),
  }).catch(() => {});
  return { blob, name: out.name };
}
$('convertGo').addEventListener('click', async () => {
  if (!convertSelected || !convertTarget) return;
  convertErr('');
  const btn = $('convertGo');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Mengonversi…';
  const result = $('convertResult');
  result.style.display = 'none';
  result.innerHTML = '';
  try {
    const opts = collectConvertOpts();
    let blob, name;
    if (convertSelected.size > 4 * 1024 * 1024) {
      // File besar: upload langsung ke penyimpanan Blob.
      ({ blob, name } = await convertViaBlob(convertSelected, convertTarget, opts));
    } else {
      const form = new FormData();
      form.append('file', convertSelected);
      form.append('target', convertTarget);
      Object.entries(opts).forEach(([k, v]) => form.append(k, v));
      const r = await fetch('/api/convert', { method: 'POST', body: form });
      if (!r.ok) {
        let msg = 'Konversi gagal.';
        try { msg = (await r.json()).error || msg; } catch {}
        throw new Error(msg);
      }
      blob = await r.blob();
      name = filenameFromDisposition(r, 'SedotLink - hasil');
    }
    setConvertProgress(null);
    renderConvertResult(blob, name);
  } catch (e) {
    setConvertProgress(null);
    convertErr(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Konversi sekarang';
  }
});

// --- Foto profil HD --------------------------------------------------------------
function profileErr(msg) {
  const e = $('profileErr');
  e.textContent = msg || '';
  e.style.display = msg ? 'block' : 'none';
}
async function fetchProfile() {
  const input = $('profileInput').value.trim();
  profileErr('');
  if (!input) return profileErr('Ketik username atau tempel link profilnya dulu.');
  const btn = $('profileGo');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Mengambil foto profil…';
  const result = $('profileResult');
  result.style.display = 'none';
  result.innerHTML = '';
  try {
    const r = await fetch('/api/profile', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: $('profilePlatform').value, input }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Foto profil gagal diambil.');
    const img = document.createElement('img');
    img.className = 'profileimg'; img.src = d.preview_url;
    img.alt = 'Foto profil ' + d.platform + ' @' + d.username;
    const meta = document.createElement('div');
    meta.className = 'profilemeta';
    meta.innerHTML = '<b></b><br>Ukuran asli yang didapat: ' + d.width + '×' + d.height
      + ' piksel · ' + fmtSize(d.size);
    meta.querySelector('b').textContent = (d.name ? d.name + ' · ' : '')
      + d.platform + ' @' + d.username;
    const btns = document.createElement('div');
    btns.className = 'resultbtns';
    const dl = document.createElement('a');
    dl.className = 'dl video'; dl.href = d.download_url;
    dl.innerHTML = DL_ICON + '<span>Unduh foto profil</span>';
    const share = document.createElement('button');
    share.type = 'button'; share.className = 'sharebtn';
    share.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
    const stat = document.createElement('div');
    stat.className = 'sharestat';
    share.addEventListener('click', () => shareFromUrl(
      d.download_url, 'SedotLink - Foto profil ' + d.platform + ' ' + d.username + '.jpg', share, stat));
    btns.append(dl, share);
    result.append(img, meta, btns, stat);
    result.style.display = 'block';
    result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    profileErr(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ambil foto profil';
  }
}
$('profileGo').addEventListener('click', fetchProfile);
$('profileInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchProfile(); });

paintHistory();
