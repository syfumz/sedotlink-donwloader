// SedotLink: Pendekin Link + Alat Foto (hapus latar & jernihkan).
// --- Pendekin link -------------------------------------------------------------
function shortErr(msg) {
  const e = $('shortErr');
  e.textContent = msg || '';
  e.style.display = msg ? 'block' : 'none';
}
function loadMyShorts() {
  try { return JSON.parse(localStorage.getItem('sedotlink-shorts') || '[]'); }
  catch { return []; }
}
function saveMyShorts(list) {
  try { localStorage.setItem('sedotlink-shorts', JSON.stringify(list.slice(0, 50))); } catch {}
}
async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) { const old = btn.textContent; btn.textContent = 'Tersalin ✓';
      setTimeout(() => { btn.textContent = old; }, 1600); }
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta);
    ta.select(); document.execCommand('copy'); ta.remove();
    if (btn) btn.textContent = 'Tersalin ✓';
  }
}
function shareLink(url, btn) {
  if (navigator.share) {
    navigator.share({ title: 'SedotLink', url }).catch(() => {});
  } else {
    copyText(url, btn);
  }
}
async function paintMyShorts() {
  const list = loadMyShorts();
  const box = $('shortList');
  box.innerHTML = '';
  if (!list.length) return;
  const head = document.createElement('h3');
  head.textContent = 'Link saya di perangkat ini';
  head.style.margin = '6px 0 0';
  box.appendChild(head);
  for (const item of list) {
    const el = document.createElement('div');
    el.className = 'shortitem';
    const top = document.createElement('div');
    top.className = 'row';
    const a = document.createElement('a');
    a.href = item.shortUrl; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = item.shortUrl.replace(/^https?:\/\//, '');
    a.style.fontWeight = '900'; a.style.color = '#ffb3c1'; a.style.wordBreak = 'break-all';
    const clicks = document.createElement('span');
    clicks.className = 'clicks';
    clicks.textContent = '… klik';
    top.append(a, clicks);
    const u = document.createElement('div');
    u.className = 'u'; u.textContent = '→ ' + item.url;
    const row = document.createElement('div');
    row.className = 'row';
    const cp = document.createElement('button');
    cp.type = 'button'; cp.className = 'mini'; cp.textContent = 'Salin';
    cp.addEventListener('click', () => copyText(item.shortUrl, cp));
    const sh = document.createElement('button');
    sh.type = 'button'; sh.className = 'mini'; sh.textContent = 'Bagikan';
    sh.addEventListener('click', () => shareLink(item.shortUrl, sh));
    const st = document.createElement('a');
    st.className = 'mini'; st.textContent = 'Statistik';
    st.href = item.shortUrl + '+'; st.target = '_blank'; st.rel = 'noopener';
    st.style.textDecoration = 'none'; st.style.display = 'inline-flex';
    st.style.alignItems = 'center';
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'mini'; del.textContent = 'Hapus dari daftar';
    del.addEventListener('click', () => {
      saveMyShorts(loadMyShorts().filter((x) => x.code !== item.code));
      paintMyShorts();
    });
    row.append(cp, sh, st, del);
    el.append(top, u, row);
    box.appendChild(el);
    fetch('/api/short/' + encodeURIComponent(item.code))
      .then((r) => r.json())
      .then((d) => { clicks.textContent = (d.clicks ?? '?') + ' klik'; })
      .catch(() => { clicks.textContent = '? klik'; });
  }
}
async function makeShort() {
  const url = $('shortInput').value.trim();
  const alias = $('shortAlias').value.trim();
  shortErr('');
  if (!url) return shortErr('Tempel link panjangnya dulu.');
  const btn = $('shortGo');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Memendekkan…';
  try {
    const r = await fetch('/api/short', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, alias }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Shortlink gagal dibuat.');
    const box = $('shortResult');
    box.innerHTML = '';
    const big = document.createElement('div');
    big.className = 'biglink';
    const a = document.createElement('a');
    a.href = d.shortUrl; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = d.shortUrl.replace(/^https?:\/\//, '');
    a.style.color = '#ffb3c1';
    big.appendChild(a);
    const meta = document.createElement('div');
    meta.className = 'u';
    meta.style.cssText = 'color:var(--muted);font-size:13px;word-break:break-all;margin:6px 0 10px';
    meta.textContent = '→ ' + d.url + ' · statistik: ' + d.shortUrl.replace(/^https?:\/\//, '') + '+';
    const row = document.createElement('div');
    row.className = 'row';
    row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
    const cp = document.createElement('button');
    cp.type = 'button'; cp.className = 'mini'; cp.textContent = 'Salin link';
    cp.addEventListener('click', () => copyText(d.shortUrl, cp));
    const sh = document.createElement('button');
    sh.type = 'button'; sh.className = 'sharebtn';
    sh.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
    sh.addEventListener('click', () => shareLink(d.shortUrl, sh));
    row.append(cp, sh);
    box.append(big, meta, row);
    box.style.display = 'block';
    const list = loadMyShorts().filter((x) => x.code !== d.code);
    list.unshift({ code: d.code, shortUrl: d.shortUrl, url: d.url });
    saveMyShorts(list);
    paintMyShorts();
    $('shortAlias').value = '';
  } catch (e) {
    shortErr(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Pendekin sekarang';
  }
}
$('shortGo').addEventListener('click', makeShort);
$('shortInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') makeShort(); });
$('shortAlias').addEventListener('keydown', (e) => { if (e.key === 'Enter') makeShort(); });
paintMyShorts();

// --- Alat foto: hapus latar & jernihkan ---------------------------------------
// Keduanya diproses di SERVER. Dulu hapus latar mengunduh model ±66 MB ke
// browser HP dan selalu "failed to fetch" di HP Bupati; sekarang foto
// dikecilkan dulu di HP (ratusan KB) lalu diupload, hasilnya PNG/JPEG.
let photoMode = 'removebg';
let photoSelected = null;
function photoErr(msg) {
  const e = $('photoErr');
  e.textContent = msg || '';
  e.style.display = msg ? 'block' : 'none';
}
function setPhotoMode(mode) {
  photoMode = mode;
  $('modeRemovebg').classList.toggle('on', mode === 'removebg');
  $('modeEnhance').classList.toggle('on', mode === 'enhance');
  $('removebgQualityRow').style.display = mode === 'removebg' ? 'flex' : 'none';
  $('enhanceFactorRow').style.display = mode === 'enhance' ? 'flex' : 'none';
  $('photoModeDesc').textContent = mode === 'removebg'
    ? 'Latar foto dihapus jadi PNG transparan, siap buat stiker atau tempelan. '
      + 'Foto dikecilkan dulu di HP-mu lalu diproses di server, jadi tidak ada '
      + 'unduhan model besar. Mode Rapi sekitar 5–15 detik, Cepat sekitar 3 detik.'
    : 'Foto buram atau kecil diperbesar 2×/4×, noise dikurangi, lalu ditajamkan. '
      + 'Detail yang sudah hilang tidak bisa dikarang kembali, tapi hasilnya lebih '
      + 'besar dan lebih tegas. Maksimal 50 MB.';
  $('photoGo').textContent = mode === 'removebg' ? 'Hapus latar sekarang' : 'Jernihkan sekarang';
  $('photoResult').style.display = 'none';
  $('photoResult').innerHTML = '';
  photoErr('');
}
$('modeRemovebg').addEventListener('click', () => setPhotoMode('removebg'));
$('modeEnhance').addEventListener('click', () => setPhotoMode('enhance'));
$('photoFile').addEventListener('change', () => {
  const file = $('photoFile').files[0];
  photoErr('');
  $('photoResult').style.display = 'none';
  $('photoResult').innerHTML = '';
  if (!file) return;
  const looksImage = file.type.startsWith('image/')
    || /\.(jpe?g|png|webp|heic|heif|avif|bmp|gif|tiff?)$/i.test(file.name);
  if (!looksImage) {
    photoSelected = null;
    $('photoGo').style.display = 'none';
    return photoErr('Pilih file foto ya (JPG, PNG, atau WebP).');
  }
  if (file.size > 50 * 1024 * 1024) {
    photoSelected = null;
    $('photoGo').style.display = 'none';
    return photoErr('Foto "' + file.name + '" ukurannya ' + fmtSize(file.size)
      + ', melebihi batas 50 MB.');
  }
  photoSelected = file;
  const info = $('photoInfo');
  info.innerHTML = '';
  const img = document.createElement('img');
  img.src = URL.createObjectURL(file);
  img.alt = 'Foto pilihan';
  img.style.cssText = 'width:100%;max-height:320px;object-fit:contain;border-radius:14px;display:block';
  const meta = document.createElement('div');
  meta.className = 'meta2';
  meta.textContent = file.name + ' · ' + fmtSize(file.size);
  img.addEventListener('load', () => {
    meta.textContent = file.name + ' · ' + img.naturalWidth + '×' + img.naturalHeight
      + ' piksel · ' + fmtSize(file.size);
  });
  img.addEventListener('error', () => {
    // HEIC/HEIF dari galeri sering tidak bisa ditampilkan browser,
    // tapi server tetap bisa memprosesnya.
    img.remove();
    meta.textContent = file.name + ' · ' + fmtSize(file.size)
      + ' · pratinjau tidak tersedia untuk format ini, tetap bisa diproses';
  });
  info.append(img, meta);
  info.style.display = 'block';
  $('photoGo').style.display = 'block';
});
function setPhotoProgress(pct, text) {
  const box = $('photoProgress');
  if (pct === null) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  $('photoProgressFill').style.width = Math.max(0, Math.min(100, pct)) + '%';
  $('photoProgressText').textContent = text;
}
function renderPhotoResult(blob, name, note, compareBeforeUrl) {
  const result = $('photoResult');
  result.innerHTML = '';
  const objUrl = URL.createObjectURL(blob);
  if (compareBeforeUrl) {
    const wrap = document.createElement('div');
    wrap.className = 'compare';
    const after = document.createElement('img');
    after.src = objUrl; after.alt = 'Sesudah dijernihkan';
    const beforeWrap = document.createElement('div');
    beforeWrap.className = 'before';
    beforeWrap.style.width = '50%';
    const before = document.createElement('img');
    before.src = compareBeforeUrl; before.alt = 'Sebelum';
    beforeWrap.appendChild(before);
    const tagB = document.createElement('span');
    tagB.className = 'tag'; tagB.textContent = 'Sebelum'; tagB.style.left = '10px';
    const tagA = document.createElement('span');
    tagA.className = 'tag'; tagA.textContent = 'Sesudah'; tagA.style.right = '10px';
    const range = document.createElement('input');
    range.type = 'range'; range.min = '0'; range.max = '100'; range.value = '50';
    range.setAttribute('aria-label', 'Geser pembanding sebelum sesudah');
    range.addEventListener('input', () => {
      beforeWrap.style.width = range.value + '%';
      before.style.width = wrap.clientWidth + 'px';
    });
    wrap.append(after, beforeWrap, tagB, tagA, range);
    result.appendChild(wrap);
    requestAnimationFrame(() => { before.style.width = wrap.clientWidth + 'px'; });
  } else {
    const wrap = document.createElement('div');
    wrap.className = 'checker';
    const img = document.createElement('img');
    img.src = objUrl; img.alt = 'Hasil tanpa latar';
    wrap.appendChild(img);
    result.appendChild(wrap);
  }
  const meta = document.createElement('div');
  meta.className = 'profilemeta';
  meta.innerHTML = '<b></b><br>';
  meta.querySelector('b').textContent = name;
  meta.append(document.createTextNode(fmtSize(blob.size) + (note ? ' · ' + note : '')));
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
// Kecilkan foto di HP sebelum upload: sisi terpanjang maks maxSide,
// JPEG kualitas q. Mengembalikan File kecil, atau null bila browser
// tidak bisa membaca formatnya (mis. HEIC) — pemanggil memakai file asli.
async function shrinkPhoto(file, maxSide, q) {
  try {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch { bmp = await createImageBitmap(file); }
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.max(2, Math.round(bmp.width * scale));
    const h = Math.max(2, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (!blob) return null;
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
    return { file: new File([blob], name, { type: 'image/jpeg' }), w, h };
  } catch { return null; }
}
// POST multipart dengan coba-ulang; hasil blob + nama dari server.
async function postPhotoForm(path, file, fields, step) {
  const form = new FormData();
  form.append('file', file);
  Object.entries(fields).forEach(([k, v]) => form.append(k, v));
  const r = await fetchRetry(path, { method: 'POST', body: form }, step);
  if (!r.ok) {
    let msg = 'Server gagal memproses foto ini.';
    try { msg = (await r.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return {
    blob: await r.blob(),
    name: filenameFromDisposition(r, 'SedotLink - hasil'),
    width: r.headers.get('x-sedotlink-width'),
    height: r.headers.get('x-sedotlink-height'),
    secs: r.headers.get('x-sedotlink-secs'),
  };
}
// Jalur file asli besar: upload langsung ke Blob, server memproses dari sana.
async function photoViaBlob(file, endpoint, extra) {
  const uploaded = await uploadToBlob(file, setPhotoProgress);
  setPhotoProgress(100, 'Memproses di server… jangan tutup halaman ini.');
  const r = await fetchRetry(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blobUrl: uploaded.url, fileName: file.name, ...extra }),
  }, 'mengirim foto ke server untuk diproses');
  if (!r.ok) {
    let msg = 'Server gagal memproses foto ini.';
    try { msg = (await r.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  const out = await r.json();
  setPhotoProgress(100, 'Mengambil hasil dari server…');
  const fileRes = await fetchRetry(out.url, undefined, 'mengambil hasil dari server');
  if (!fileRes.ok) throw new Error('Hasil tidak bisa diambil dari penyimpanan. Coba lagi ya.');
  const blob = new Blob([await fileRes.arrayBuffer()], { type: out.mime });
  fetch('/api/blob-cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: out.url }),
  }).catch(() => {});
  return { blob, name: out.name, width: out.width, height: out.height, secs: out.secs };
}
$('photoGo').addEventListener('click', async () => {
  if (!photoSelected) return;
  photoErr('');
  const btn = $('photoGo');
  btn.disabled = true;
  const t0 = Date.now();
  const ticker = setInterval(() => {
    const el = $('photoProgressText');
    if (el && $('photoProgress').style.display !== 'none'
        && !/\(\d+ detik\)$/.test(el.textContent)) {
      el.textContent += ' (' + Math.round((Date.now() - t0) / 1000) + ' detik)';
    }
  }, 1000);
  try {
    if (photoMode === 'removebg') {
      btn.innerHTML = '<span class="spinner"></span>Menghapus latar…';
      const quality = $('removebgQuality').value;
      setPhotoProgress(10, 'Menyiapkan foto di HP-mu…');
      const small = await shrinkPhoto(photoSelected, 1600, 0.92);
      let out;
      if (small) {
        setPhotoProgress(35, 'Mengupload foto kecil (' + fmtSize(small.file.size)
          + '), lalu server menghapus latarnya…');
        out = await postPhotoForm('/api/removebg', small.file, { quality },
          'mengupload foto untuk dihapus latarnya');
      } else if (photoSelected.size <= 4 * 1024 * 1024) {
        setPhotoProgress(35, 'Mengupload foto, lalu server menghapus latarnya…');
        out = await postPhotoForm('/api/removebg', photoSelected, { quality },
          'mengupload foto untuk dihapus latarnya');
      } else {
        out = await photoViaBlob(photoSelected, '/api/removebg-blob', { quality });
      }
      setPhotoProgress(null);
      renderPhotoResult(out.blob, out.name,
        (out.width && out.height ? out.width + '×' + out.height + ' piksel · ' : '')
        + 'PNG transparan · diproses server'
        + (out.secs ? ' ' + out.secs + ' detik' : ''));
    } else {
      btn.innerHTML = '<span class="spinner"></span>Menjernihkan…';
      const target = $('enhanceFactor').value;
      setPhotoProgress(10, 'Menyiapkan foto di HP-mu…');
      // Foto HP besar dikecilkan dulu (maks 2560px) supaya upload dan
      // hasil unduhannya ringan; itu penyebab "failed to fetch" kemarin.
      const small = photoSelected.size > 1536 * 1024
        ? await shrinkPhoto(photoSelected, 2560, 0.92) : null;
      const sendFile = small ? small.file : photoSelected;
      let out;
      if (sendFile.size > 4 * 1024 * 1024) {
        out = await photoViaBlob(sendFile, '/api/convert-blob', { target, opts: {} });
      } else {
        setPhotoProgress(40, 'Mengupload foto (' + fmtSize(sendFile.size)
          + '), lalu server menjernihkannya…');
        out = await postPhotoForm('/api/convert', sendFile, { target },
          'mengupload foto untuk dijernihkan');
      }
      setPhotoProgress(null);
      const dims = await new Promise((resolve) => {
        const im = new Image();
        im.onload = () => resolve(im.naturalWidth + '×' + im.naturalHeight);
        im.onerror = () => resolve('');
        im.src = URL.createObjectURL(out.blob);
      });
      renderPhotoResult(out.blob, out.name,
        (dims ? dims + ' piksel · ' : '') + 'geser untuk bandingkan sebelum/sesudah',
        URL.createObjectURL(photoSelected));
    }
  } catch (e) {
    setPhotoProgress(null);
    photoErr(friendlyFetchError(
      photoMode === 'removebg' ? 'menghapus latar' : 'menjernihkan foto', e).message);
  } finally {
    clearInterval(ticker);
    btn.disabled = false;
    btn.textContent = photoMode === 'removebg'
      ? 'Hapus latar sekarang' : 'Jernihkan sekarang';
  }
});
