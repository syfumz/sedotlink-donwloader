// SedotLink v7.9: stiker WhatsApp, pas foto, scan dokumen, undangan digital.
// Stiker foto/pas foto/scan diproses di browser HP (canvas) kecuali hapus
// latar yang memakai server yang sudah ada; stiker bergerak diproses server
// (ffmpeg) agar ukurannya benar di bawah 500 KB.
(function () {
  'use strict';

  // ---------- util bersama ----------
  function errBox(id, msg) {
    const e = $(id);
    e.textContent = msg || '';
    e.style.display = msg ? 'block' : 'none';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const canvasBlob = (canvas, type, q) =>
    new Promise((r) => canvas.toBlob(r, type, q));
  async function loadBitmap(fileOrBlob) {
    try {
      return await createImageBitmap(fileOrBlob, { imageOrientation: 'from-image' });
    } catch { return createImageBitmap(fileOrBlob); }
  }
  // Hasil generik: pratinjau + meta + Unduh + Bagikan (+ tombol ekstra).
  function renderResult(boxId, blob, name, note, extraBtn) {
    const box = $(boxId);
    box.innerHTML = '';
    const url = URL.createObjectURL(blob);
    const img = document.createElement('img');
    img.className = 'preview';
    img.src = url;
    img.alt = name;
    const meta = document.createElement('div');
    meta.className = 'profilemeta';
    meta.innerHTML = '<b></b><br>';
    meta.querySelector('b').textContent = name;
    meta.append(document.createTextNode(fmtSize(blob.size) + (note ? ' · ' + note : '')));
    const btns = document.createElement('div');
    btns.className = 'resultbtns';
    const dl = document.createElement('a');
    dl.className = 'dl video'; dl.href = url; dl.download = name;
    dl.innerHTML = DL_ICON + '<span>Unduh hasil</span>';
    const share = document.createElement('button');
    share.type = 'button'; share.className = 'sharebtn';
    share.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
    const stat = document.createElement('div');
    stat.className = 'sharestat';
    share.addEventListener('click', () => shareBlob(blob, name, share, stat));
    btns.append(dl, share);
    if (extraBtn) btns.append(extraBtn);
    box.append(img, meta, btns, stat);
    box.style.display = 'block';
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return url;
  }
  // Hapus latar memakai endpoint server yang sudah ada (mode cepat).
  async function removebgFast(file) {
    const small = await shrinkPhoto(file, 1600, 0.92);
    if (small) {
      return postPhotoForm('/api/removebg', small.file, { quality: 'cepat' },
        'mengupload foto untuk dihapus latarnya');
    }
    if (file.size <= 4 * 1024 * 1024) {
      return postPhotoForm('/api/removebg', file, { quality: 'cepat' },
        'mengupload foto untuk dihapus latarnya');
    }
    return photoViaBlob(file, '/api/removebg-blob', { quality: 'cepat' });
  }

  // ZIP tanpa kompresi (store) untuk pack stiker.
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  async function buildZipBlob(files) { // [{name, blob}]
    const enc = new TextEncoder();
    const parts = [], centrals = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      parts.push(new Uint8Array(local.buffer), name, data);
      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true);
      central.setUint16(4, 20, true);
      central.setUint16(6, 20, true);
      central.setUint16(8, 0x0800, true);
      central.setUint32(16, crc, true);
      central.setUint32(20, data.length, true);
      central.setUint32(24, data.length, true);
      central.setUint16(28, name.length, true);
      central.setUint32(42, offset, true);
      centrals.push(new Uint8Array(central.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const centralSize = centrals.reduce((s, b) => s + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...centrals, new Uint8Array(end.buffer)],
      { type: 'application/zip' });
  }

  // ---------- stiker WhatsApp ----------
  const pack = []; // {blob, name}
  function paintPack() {
    const grid = $('stikerPackGrid');
    grid.innerHTML = '';
    pack.forEach((item, i) => {
      const div = document.createElement('div');
      div.className = 'packitem';
      const img = document.createElement('img');
      img.src = URL.createObjectURL(item.blob);
      img.alt = 'Stiker ' + (i + 1);
      const sz = document.createElement('span');
      sz.className = 'sz';
      sz.textContent = fmtSize(item.blob.size);
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', 'Hapus stiker ' + (i + 1) + ' dari pack');
      del.addEventListener('click', () => { pack.splice(i, 1); paintPack(); });
      div.append(img, sz, del);
      grid.appendChild(div);
    });
    $('stikerPackGo').textContent = 'Unduh pack (ZIP) — ' + pack.length + ' stiker';
  }
  function addToPackBtn(blob, name) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini';
    btn.style.minHeight = '56px';
    btn.textContent = '+ Masukkan pack';
    btn.addEventListener('click', () => {
      errBox('stikerPackErr', '');
      if (pack.length >= 30) {
        errBox('stikerPackErr', 'Pack WhatsApp maksimal 30 stiker.');
        return;
      }
      pack.push({ blob, name });
      paintPack();
      btn.textContent = 'Sudah masuk pack ✓';
      btn.disabled = true;
      $('stikerPackGrid').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return btn;
  }

  // Mode foto/video
  function setStikerMode(video) {
    $('modeStikerFoto').classList.toggle('on', !video);
    $('modeStikerVideo').classList.toggle('on', video);
    $('stikerFotoBox').style.display = video ? 'none' : 'block';
    $('stikerVideoBox').style.display = video ? 'block' : 'none';
  }
  $('modeStikerFoto').addEventListener('click', () => setStikerMode(false));
  $('modeStikerVideo').addEventListener('click', () => setStikerMode(true));

  // Stiker dari foto: canvas 512, geser untuk posisi, zoom slider.
  let stikerBmp = null, stikerCutBmp = null, stikerFile = null;
  let stikerOff = { x: 0, y: 0 };
  function drawStiker() {
    const canvas = $('stikerCanvas');
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);
    const bmp = ($('stikerTransparan').checked && stikerCutBmp) ? stikerCutBmp : stikerBmp;
    if (!bmp) return;
    const zoom = Number($('stikerZoom').value) / 100;
    const scale = Math.max(512 / bmp.width, 512 / bmp.height) * zoom;
    const w = bmp.width * scale, h = bmp.height * scale;
    ctx.drawImage(bmp, (512 - w) / 2 + stikerOff.x, (512 - h) / 2 + stikerOff.y, w, h);
    const drawText = (text, y) => {
      if (!text.trim()) return;
      let size = 64;
      ctx.font = '900 ' + size + 'px "Arial Black", Arial, sans-serif';
      while (ctx.measureText(text).width > 480 && size > 24) {
        size -= 4;
        ctx.font = '900 ' + size + 'px "Arial Black", Arial, sans-serif';
      }
      ctx.textAlign = 'center';
      ctx.lineWidth = Math.max(6, size / 7);
      ctx.strokeStyle = '#111';
      ctx.fillStyle = '#fff';
      ctx.strokeText(text, 256, y);
      ctx.fillText(text, 256, y);
    };
    drawText($('stikerTeksAtas').value, 72);
    drawText($('stikerTeksBawah').value, 478);
  }
  $('stikerFotoFile').addEventListener('change', async () => {
    const file = $('stikerFotoFile').files[0];
    errBox('stikerFotoErr', '');
    $('stikerFotoResult').style.display = 'none';
    if (!file) return;
    try {
      stikerBmp = await loadBitmap(file);
      stikerCutBmp = null;
      stikerFile = file;
      stikerOff = { x: 0, y: 0 };
      $('stikerPreviewWrap').style.display = 'block';
      $('stikerFotoGo').style.display = 'block';
      drawStiker();
    } catch {
      errBox('stikerFotoErr', 'Foto ini tidak bisa dibaca browser. Coba JPG/PNG lain ya.');
    }
  });
  ['stikerZoom', 'stikerTeksAtas', 'stikerTeksBawah', 'stikerTransparan']
    .forEach((id) => $(id).addEventListener('input', drawStiker));
  (() => { // geser foto di pratinjau
    const canvas = $('stikerCanvas');
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, ox: stikerOff.x, oy: stikerOff.y };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const k = 512 / canvas.clientWidth;
      stikerOff.x = drag.ox + (e.clientX - drag.x) * k;
      stikerOff.y = drag.oy + (e.clientY - drag.y) * k;
      drawStiker();
    });
    canvas.addEventListener('pointerup', () => { drag = null; });
    canvas.addEventListener('pointercancel', () => { drag = null; });
  })();
  $('stikerFotoGo').addEventListener('click', async () => {
    if (!stikerBmp) return;
    errBox('stikerFotoErr', '');
    const btn = $('stikerFotoGo');
    btn.disabled = true;
    try {
      if ($('stikerTransparan').checked && !stikerCutBmp) {
        btn.innerHTML = '<span class="spinner"></span>Menghapus latar di server…';
        const out = await removebgFast(stikerFile);
        stikerCutBmp = await loadBitmap(out.blob);
      }
      btn.innerHTML = '<span class="spinner"></span>Membuat stiker…';
      drawStiker();
      // WebP 512 di bawah 100 KB: turunkan kualitas sampai muat.
      let blob = null;
      for (const q of [0.92, 0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25, 0.15]) {
        blob = await canvasBlob($('stikerCanvas'), 'image/webp', q);
        if (blob && blob.size < 100 * 1000) break;
      }
      if (!blob) throw new Error('Browser ini tidak bisa membuat WebP.');
      const name = 'SedotLink - stiker.webp';
      renderResult('stikerFotoResult', blob, name,
        'WebP 512×512, siap buat WhatsApp', addToPackBtn(blob, name));
    } catch (e) {
      errBox('stikerFotoErr', friendlyFetchError('membuat stiker', e).message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Buat stiker foto';
    }
  });

  // Stiker bergerak dari video (server).
  let stikerVideoFile = null;
  $('stikerVideoFile').addEventListener('change', () => {
    const file = $('stikerVideoFile').files[0];
    errBox('stikerVideoErr', '');
    $('stikerVideoResult').style.display = 'none';
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      errBox('stikerVideoErr', 'Video melebihi batas 50 MB.');
      return;
    }
    stikerVideoFile = file;
    const info = $('stikerVideoInfo');
    info.textContent = file.name + ' · ' + fmtSize(file.size);
    info.style.display = 'block';
    $('stikerVideoGo').style.display = 'block';
  });
  $('stikerVideoGo').addEventListener('click', async () => {
    if (!stikerVideoFile) return;
    errBox('stikerVideoErr', '');
    const btn = $('stikerVideoGo');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Membuat stiker bergerak…';
    const progress = (pct, text) => {
      const box = $('stikerVideoProgress');
      if (pct === null) { box.style.display = 'none'; return; }
      box.style.display = 'block';
      $('stikerVideoProgressFill').style.width = pct + '%';
      $('stikerVideoProgressText').textContent = text;
    };
    try {
      const start = Math.max(0, Number($('stikerVideoStart').value) || 0);
      const dur = Math.max(0.5, Math.min(10, Number($('stikerVideoDur').value) || 3));
      let blob, name;
      if (stikerVideoFile.size <= 4 * 1024 * 1024) {
        progress(40, 'Mengupload video, server membuat stikernya…');
        const out = await postPhotoForm('/api/sticker-video', stikerVideoFile,
          { start: String(start), dur: String(dur) }, 'mengupload video stiker');
        blob = out.blob; name = out.name;
      } else {
        const uploaded = await uploadToBlob(stikerVideoFile, progress);
        progress(100, 'Server membuat stikernya…');
        const r = await fetchRetry('/api/sticker-video-blob', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            blobUrl: uploaded.url, fileName: stikerVideoFile.name, start, dur }),
        }, 'mengirim video ke server');
        if (!r.ok) {
          let msg = 'Stiker gagal dibuat.';
          try { msg = (await r.json()).error || msg; } catch {}
          throw new Error(msg);
        }
        const out = await r.json();
        const fileRes = await fetchRetry(out.url, undefined, 'mengambil hasil stiker');
        blob = new Blob([await fileRes.arrayBuffer()], { type: 'image/webp' });
        name = out.name;
        fetch('/api/blob-cleanup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: out.url }),
        }).catch(() => {});
      }
      progress(null);
      renderResult('stikerVideoResult', blob, name,
        'WebP animasi 512×512, siap buat WhatsApp', addToPackBtn(blob, name));
    } catch (e) {
      progress(null);
      errBox('stikerVideoErr', friendlyFetchError('membuat stiker bergerak', e).message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Buat stiker bergerak';
    }
  });

  // Unduh pack ZIP: stiker + tray icon 96x96 + petunjuk + metadata.
  $('stikerPackGo').addEventListener('click', async () => {
    errBox('stikerPackErr', '');
    if (pack.length < 3) {
      errBox('stikerPackErr', 'Pack WhatsApp minimal 3 stiker. Sekarang baru '
        + pack.length + ', buat stiker lagi lalu tekan + Masukkan pack.');
      return;
    }
    const packName = $('stikerPackNama').value.trim() || 'Stiker SedotLink';
    const author = $('stikerPackPembuat').value.trim() || 'SedotLink';
    try {
      // Tray icon dari stiker pertama: PNG 96x96 di bawah 50 KB.
      const first = await loadBitmap(pack[0].blob);
      const tray = document.createElement('canvas');
      tray.width = 96; tray.height = 96;
      tray.getContext('2d').drawImage(first, 0, 0, 96, 96);
      let trayBlob = await canvasBlob(tray, 'image/png');
      if (trayBlob && trayBlob.size >= 50 * 1000) {
        trayBlob = await canvasBlob(tray, 'image/webp', 0.8); // cadangan kecil
      }
      const files = pack.map((item, i) => ({
        name: String(i + 1).padStart(2, '0') + '.webp', blob: item.blob }));
      files.push({ name: 'tray.png', blob: trayBlob });
      files.push({
        name: 'info-pack.json',
        blob: new Blob([JSON.stringify({
          name: packName, publisher: author, stickers: pack.length,
          tray_image_file: 'tray.png',
        }, null, 2)], { type: 'application/json' }),
      });
      files.push({
        name: 'CARA-PASANG.txt',
        blob: new Blob([[
          'Pack stiker: ' + packName,
          'Pembuat: ' + author,
          'Jumlah stiker: ' + pack.length,
          '',
          'WhatsApp tidak menerima pack stiker langsung dari web,',
          'jadi pasang lewat aplikasi stiker pihak ketiga:',
          '1. Install aplikasi "Sticker Maker" (atau sejenisnya) dari Play Store.',
          '2. Buat pack baru, lalu tambahkan file 01.webp, 02.webp, dst dari ZIP ini.',
          '3. Pakai tray.png sebagai ikon pack.',
          '4. Tekan "Add to WhatsApp" / "Tambahkan ke WhatsApp".',
          '',
          'Stiker satuan juga bisa dikirim sebagai file WebP, tapi agar muncul',
          'di panel stiker WhatsApp harus lewat pack seperti di atas.',
          '',
          'Dibuat dengan SedotLink — sedotlink.vercel.app',
        ].join('\n')], { type: 'text/plain' }),
      });
      const zip = await buildZipBlob(files);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(zip);
      a.download = 'SedotLink - pack stiker ' + packName.replace(/[\\/:*?"<>|]/g, '') + '.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      errBox('stikerPackErr', 'Pack gagal dibuat: ' + e.message);
    }
  });
  paintPack();

  // ---------- pas foto ----------
  const PAS_SIZES = { '2x3': [236, 354], '3x4': [354, 472], '4x6': [472, 709] };
  let pasFile = null, pasCutBmp = null, pasBg = '#db1514';
  document.querySelectorAll('#pasFotoBg button').forEach((b) => {
    b.addEventListener('click', () => {
      pasBg = b.dataset.bg;
      document.querySelectorAll('#pasFotoBg button')
        .forEach((x) => x.classList.toggle('on', x === b));
      drawPasFoto();
    });
  });
  // Kotak subjek dari alpha (hasil hapus latar) agar wajah terpusat.
  function alphaBBox(bmp) {
    const c = document.createElement('canvas');
    const scale = Math.min(1, 400 / Math.max(bmp.width, bmp.height));
    c.width = Math.max(2, Math.round(bmp.width * scale));
    c.height = Math.max(2, Math.round(bmp.height * scale));
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    try {
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      // Kepadatan per baris/kolom agar bintik alpha sisa tidak
      // mengacaukan kotak subjek.
      const colCount = new Array(c.width).fill(0);
      const rowCount = new Array(c.height).fill(0);
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          if (data[(y * c.width + x) * 4 + 3] > 128) {
            colCount[x]++; rowCount[y]++;
          }
        }
      }
      const colMin = Math.max(2, c.height * 0.01);
      const rowMin = Math.max(2, c.width * 0.01);
      let minX = colCount.findIndex((v) => v > colMin);
      let maxX = c.width - 1 - [...colCount].reverse().findIndex((v) => v > colMin);
      let minY = rowCount.findIndex((v) => v > rowMin);
      let maxY = c.height - 1 - [...rowCount].reverse().findIndex((v) => v > rowMin);
      if (minX < 0 || minY < 0) { minX = 0; minY = 0; maxX = c.width - 1; maxY = c.height - 1; }
      if (maxX < 0) return { x: 0, y: 0, w: bmp.width, h: bmp.height };
      return {
        x: minX / scale, y: minY / scale,
        w: (maxX - minX + 1) / scale, h: (maxY - minY + 1) / scale,
      };
    } catch { return { x: 0, y: 0, w: bmp.width, h: bmp.height }; }
  }
  let pasBBox = null;
  function renderPasFoto(canvas, guide) {
    const [W, H] = PAS_SIZES[$('pasFotoSize').value];
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = pasBg;
    ctx.fillRect(0, 0, W, H);
    if (pasCutBmp && pasBBox) {
      const zoom = Number($('pasFotoZoom').value) / 100;
      const geser = Number($('pasFotoGeser').value) / 100;
      // Tinggi subjek ±82% tinggi pas foto (kepala+bahu), lebar tidak melebihi bingkai.
      const s = Math.min((H * 0.82) / pasBBox.h, (W * 0.96) / pasBBox.w) * zoom;
      const dw = pasCutBmp.width * s, dh = pasCutBmp.height * s;
      const cx = (pasBBox.x + pasBBox.w / 2) * s;
      const top = (pasBBox.y) * s;
      const dx = W / 2 - cx;
      const dy = H * 0.06 - top + geser * H * 0.25;
      ctx.drawImage(pasCutBmp, dx, dy, dw, dh);
    }
    if (guide) {
      ctx.strokeStyle = 'rgba(0,0,0,.45)';
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(W / 2, H * 0.34, W * 0.27, H * 0.24, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    return canvas;
  }
  function drawPasFoto() {
    if (!pasCutBmp) return;
    $('pasFotoPreviewWrap').style.display = 'block';
    renderPasFoto($('pasFotoCanvas'), true);
  }
  ['pasFotoSize', 'pasFotoZoom', 'pasFotoGeser']
    .forEach((id) => $(id).addEventListener('input', drawPasFoto));
  $('pasFotoFile').addEventListener('change', () => {
    const file = $('pasFotoFile').files[0];
    errBox('pasFotoErr', '');
    $('pasFotoResult').style.display = 'none';
    if (!file) return;
    pasFile = file;
    pasCutBmp = null;
    $('pasFotoPreviewWrap').style.display = 'none';
    $('pasFotoGo').style.display = 'block';
  });
  async function jpegUnderTarget(canvas, targetKB) {
    if (!targetKB) return canvasBlob(canvas, 'image/jpeg', 0.92);
    let blob = null;
    for (const q of [0.92, 0.85, 0.78, 0.7, 0.62, 0.54, 0.46, 0.38, 0.3, 0.22]) {
      blob = await canvasBlob(canvas, 'image/jpeg', q);
      if (blob && blob.size < targetKB * 1000) break;
    }
    return blob;
  }
  $('pasFotoGo').addEventListener('click', async () => {
    if (!pasFile) return;
    errBox('pasFotoErr', '');
    const btn = $('pasFotoGo');
    btn.disabled = true;
    try {
      if (!pasCutBmp) {
        btn.innerHTML = '<span class="spinner"></span>Menghapus latar di server…';
        const out = await removebgFast(pasFile);
        pasCutBmp = await loadBitmap(out.blob);
        pasBBox = alphaBBox(pasCutBmp);
      }
      drawPasFoto();
      btn.innerHTML = '<span class="spinner"></span>Membuat pas foto…';
      const sizeLabel = $('pasFotoSize').value.replace('x', '×');
      const targetKB = Number($('pasFotoTarget').value) || 0;
      const single = renderPasFoto(document.createElement('canvas'), false);
      const singleBlob = await jpegUnderTarget(single, targetKB);
      // Lembar cetak 4R (1200×1800 @300dpi) berisi banyak pas foto.
      const sheet = document.createElement('canvas');
      sheet.width = 1200; sheet.height = 1800;
      const sctx = sheet.getContext('2d');
      sctx.fillStyle = '#ffffff';
      sctx.fillRect(0, 0, 1200, 1800);
      const [pw, ph] = PAS_SIZES[$('pasFotoSize').value];
      const gap = 24;
      const cols = Math.floor((1200 - gap) / (pw + gap));
      const rows = Math.floor((1800 - gap) / (ph + gap));
      const ox = (1200 - (cols * pw + (cols - 1) * gap)) / 2;
      const oy = (1800 - (rows * ph + (rows - 1) * gap)) / 2;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          sctx.drawImage(single, ox + c * (pw + gap), oy + r * (ph + gap));
        }
      }
      const sheetBlob = await canvasBlob(sheet, 'image/jpeg', 0.92);
      const name = 'SedotLink - pas foto ' + sizeLabel + '.jpg';
      const sheetBtn = document.createElement('button');
      sheetBtn.type = 'button';
      sheetBtn.className = 'mini';
      sheetBtn.style.minHeight = '56px';
      sheetBtn.textContent = 'Unduh lembar 4R (' + (cols * rows) + ' foto)';
      sheetBtn.addEventListener('click', () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(sheetBlob);
        a.download = 'SedotLink - pas foto ' + sizeLabel + ' lembar 4R.jpg';
        document.body.appendChild(a);
        a.click();
        a.remove();
      });
      renderResult('pasFotoResult', singleBlob, name,
        sizeLabel + ' cm · ' + single.width + '×' + single.height
        + ' piksel @300dpi · lembar 4R ' + fmtSize(sheetBlob.size), sheetBtn);
    } catch (e) {
      errBox('pasFotoErr', friendlyFetchError('membuat pas foto', e).message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Hapus latar & buat pas foto';
    }
  });

  // ---------- scan dokumen ----------
  // Halaman: {bmp, corners:[{x,y}x4] relatif 0..1 (kiri-atas, kanan-atas,
  // kanan-bawah, kiri-bawah)}. Editor canvas + titik sudut bisa digeser.
  let scanPages = [], scanIdx = 0;
  function scanEditorDraw() {
    const page = scanPages[scanIdx];
    const editor = $('scanEditor');
    if (!page) { editor.style.display = 'none'; return; }
    editor.style.display = 'block';
    const canvas = $('scanCanvas');
    const maxW = 900;
    const scale = Math.min(1, maxW / page.bmp.width);
    canvas.width = Math.round(page.bmp.width * scale);
    canvas.height = Math.round(page.bmp.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(page.bmp, 0, 0, canvas.width, canvas.height);
    const pts = page.corners.map((p) => ({ x: p.x * canvas.width, y: p.y * canvas.height }));
    ctx.strokeStyle = '#d81e4f';
    ctx.lineWidth = Math.max(2, canvas.width / 300);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = '#d81e4f';
    pts.forEach((p) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(10, canvas.width / 60), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(4, canvas.width / 150), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d81e4f';
    });
    $('scanPageLabel').textContent = String(scanIdx + 1);
    $('scanPageTotal').textContent = String(scanPages.length);
    const list = $('scanPages');
    list.innerHTML = '';
    scanPages.forEach((_, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Halaman ' + (i + 1);
      b.classList.toggle('on', i === scanIdx);
      b.addEventListener('click', () => { scanIdx = i; scanEditorDraw(); });
      list.appendChild(b);
    });
    $('scanGo').style.display = scanPages.length ? 'block' : 'none';
    $('scanGo').textContent = 'Buat PDF scan (' + scanPages.length + ' halaman)';
  }
  $('scanFile').addEventListener('change', async () => {
    errBox('scanErr', '');
    $('scanResult').style.display = 'none';
    const files = [...$('scanFile').files].slice(0, 20);
    for (const file of files) {
      try {
        const bmp = await loadBitmap(file);
        scanPages.push({
          bmp,
          corners: [
            { x: 0.06, y: 0.06 }, { x: 0.94, y: 0.06 },
            { x: 0.94, y: 0.94 }, { x: 0.06, y: 0.94 },
          ],
        });
      } catch {
        errBox('scanErr', 'Foto "' + file.name + '" tidak bisa dibaca browser, dilewati.');
      }
    }
    scanIdx = Math.max(0, scanPages.length - files.length);
    scanEditorDraw();
    $('scanFile').value = '';
  });
  (() => { // geser titik sudut
    const canvas = $('scanCanvas');
    let dragIdx = -1;
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: (e.clientX - r.left) / r.width,
        y: (e.clientY - r.top) / r.height,
      };
    };
    canvas.addEventListener('pointerdown', (e) => {
      const page = scanPages[scanIdx];
      if (!page) return;
      const p = pos(e);
      let best = 0.08;
      dragIdx = -1;
      page.corners.forEach((c, i) => {
        const d = Math.hypot(c.x - p.x, c.y - p.y);
        if (d < best) { best = d; dragIdx = i; }
      });
      if (dragIdx >= 0) canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (dragIdx < 0) return;
      const p = pos(e);
      scanPages[scanIdx].corners[dragIdx] = {
        x: Math.min(1, Math.max(0, p.x)),
        y: Math.min(1, Math.max(0, p.y)),
      };
      scanEditorDraw();
    });
    const end = () => { dragIdx = -1; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  })();
  $('scanPrev').addEventListener('click', () => {
    scanIdx = Math.max(0, scanIdx - 1); scanEditorDraw();
  });
  $('scanNext').addEventListener('click', () => {
    scanIdx = Math.min(scanPages.length - 1, scanIdx + 1); scanEditorDraw();
  });
  $('scanDelete').addEventListener('click', () => {
    scanPages.splice(scanIdx, 1);
    scanIdx = Math.max(0, Math.min(scanIdx, scanPages.length - 1));
    scanEditorDraw();
  });

  // Homografi: petakan persegi keluaran ke 4 titik sudut sumber.
  function homography(src, dst) {
    // Selesaikan H (3x3, h33=1) yang memetakan src -> dst.
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const { x, y } = src[i], { x: u, y: v } = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    // Eliminasi Gauss.
    for (let col = 0; col < 8; col++) {
      let piv = col;
      for (let r = col + 1; r < 8; r++) {
        if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      }
      [A[col], A[piv]] = [A[piv], A[col]];
      [b[col], b[piv]] = [b[piv], b[col]];
      const d = A[col][col] || 1e-12;
      for (let r = 0; r < 8; r++) {
        if (r === col) continue;
        const f = A[r][col] / d;
        for (let c = col; c < 8; c++) A[r][c] -= f * A[col][c];
        b[r] -= f * b[col];
      }
    }
    const h = b.map((v, i) => v / (A[i][i] || 1e-12));
    return (x, y) => {
      const w = h[6] * x + h[7] * y + 1;
      return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
    };
  }
  // Luruskan satu halaman ke canvas A4 (1240x1754 @150dpi) per ubin afin.
  function warpPage(page, outW, outH) {
    const canvas = document.createElement('canvas');
    canvas.width = outW; canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, outW, outH);
    const srcPts = page.corners.map((p) => ({
      x: p.x * page.bmp.width, y: p.y * page.bmp.height }));
    const map = homography(
      [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }],
      srcPts);
    const cols = 16, rows = 22;
    const tw = outW / cols, th = outH / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x0 = c * tw, y0 = r * th;
        const p00 = map(x0, y0), p10 = map(x0 + tw, y0), p01 = map(x0, y0 + th);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 - 0.5, y0 - 0.5, tw + 1, th + 1);
        ctx.clip();
        // Transform afin sumber->keluaran dari 3 titik sudut ubin.
        const det = (p10.x - p00.x) * (p01.y - p00.y) - (p01.x - p00.x) * (p10.y - p00.y);
        if (Math.abs(det) < 1e-9) { ctx.restore(); continue; }
        const a = (tw * (p01.y - p00.y)) / det;
        const b2 = (-tw * (p01.x - p00.x)) / det;
        const c2 = (-th * (p10.y - p00.y)) / det;
        const d2 = (th * (p10.x - p00.x)) / det;
        ctx.setTransform(a, c2, b2, d2,
          x0 - a * p00.x - b2 * p00.y, y0 - c2 * p00.x - d2 * p00.y);
        ctx.drawImage(page.bmp, 0, 0);
        ctx.restore();
      }
    }
    return canvas;
  }
  function applyScanMode(canvas, mode) {
    if (mode === 'warna') return canvas;
    const ctx = canvas.getContext('2d');
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (mode === 'bw') g = g > 175 ? 255 : Math.max(0, g * 0.55);
      else g = Math.min(255, Math.max(0, (g - 128) * 1.12 + 140)); // abu lebih bersih
      d[i] = d[i + 1] = d[i + 2] = g;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }
  // PDF A4 banyak halaman dari JPEG per halaman.
  async function buildScanPdf(pagesJpeg) { // [{blob,w,h}]
    const PW = 595.28, PH = 841.89;
    const enc = new TextEncoder();
    const chunks = [];
    let length = 0;
    const push = (part) => {
      const bytes = typeof part === 'string' ? enc.encode(part) : part;
      chunks.push(bytes);
      length += bytes.length;
    };
    push('%PDF-1.4\n');
    const offsets = [];
    const n = pagesJpeg.length;
    const pageIds = [], contentIds = [], imageIds = [];
    for (let i = 0; i < n; i++) {
      pageIds.push(3 + i * 3);
      contentIds.push(4 + i * 3);
      imageIds.push(5 + i * 3);
    }
    const obj = (id, bodyParts) => {
      offsets[id] = length;
      push(id + ' 0 obj\n');
      bodyParts.forEach(push);
      push('\nendobj\n');
    };
    obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
    obj(2, ['<< /Type /Pages /Kids [' + pageIds.map((id) => id + ' 0 R').join(' ')
      + '] /Count ' + n + ' >>']);
    for (let i = 0; i < n; i++) {
      const p = pagesJpeg[i];
      const data = new Uint8Array(await p.blob.arrayBuffer());
      obj(pageIds[i], ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH
        + '] /Resources << /XObject << /Im0 ' + imageIds[i] + ' 0 R >> >> /Contents '
        + contentIds[i] + ' 0 R >>']);
      const content = 'q ' + PW + ' 0 0 ' + PH + ' 0 0 cm /Im0 Do Q';
      obj(contentIds[i], ['<< /Length ' + content.length + ' >>\nstream\n'
        + content + '\nendstream']);
      obj(imageIds[i], [
        '<< /Type /XObject /Subtype /Image /Width ' + p.w + ' /Height ' + p.h
        + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '
        + data.length + ' >>\nstream\n',
        data,
        '\nendstream',
      ]);
    }
    const xrefAt = length;
    const total = 3 + n * 3;
    let xref = 'xref\n0 ' + total + '\n0000000000 65535 f \n';
    for (let id = 1; id < total; id++) {
      xref += String(offsets[id] || 0).padStart(10, '0') + ' 00000 n \n';
    }
    xref += 'trailer\n<< /Size ' + total + ' /Root 1 0 R >>\nstartxref\n'
      + xrefAt + '\n%%EOF\n';
    push(xref);
    return new Blob(chunks, { type: 'application/pdf' });
  }
  $('scanGo').addEventListener('click', async () => {
    if (!scanPages.length) return;
    errBox('scanErr', '');
    const btn = $('scanGo');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Membuat PDF scan…';
    try {
      const mode = $('scanMode').value;
      const targetMB = Number($('scanTarget').value) || 0;
      const warped = scanPages.map((page) =>
        applyScanMode(warpPage(page, 1240, 1754), mode));
      // Turunkan kualitas/skala sampai PDF di bawah target.
      const attempts = [
        { scale: 1, q: 0.85 }, { scale: 1, q: 0.72 }, { scale: 0.8, q: 0.68 },
        { scale: 0.66, q: 0.6 }, { scale: 0.5, q: 0.52 }, { scale: 0.42, q: 0.45 },
      ];
      let pdf = null;
      for (const a of attempts) {
        const pagesJpeg = [];
        for (const canvas of warped) {
          let src = canvas;
          if (a.scale < 1) {
            src = document.createElement('canvas');
            src.width = Math.round(canvas.width * a.scale);
            src.height = Math.round(canvas.height * a.scale);
            src.getContext('2d').drawImage(canvas, 0, 0, src.width, src.height);
          }
          pagesJpeg.push({
            blob: await canvasBlob(src, 'image/jpeg', a.q),
            w: src.width, h: src.height,
          });
        }
        pdf = await buildScanPdf(pagesJpeg);
        if (!targetMB || pdf.size < targetMB * 1000 * 1000) break;
      }
      const box = $('scanResult');
      box.innerHTML = '';
      const url = URL.createObjectURL(pdf);
      const meta = document.createElement('div');
      meta.className = 'profilemeta';
      meta.innerHTML = '<b>SedotLink - Scan.pdf</b><br>'
        + esc(scanPages.length + ' halaman A4 · ' + fmtSize(pdf.size)
          + (targetMB ? ' · target di bawah ' + targetMB + ' MB' : ''));
      const btns = document.createElement('div');
      btns.className = 'resultbtns';
      const dl = document.createElement('a');
      dl.className = 'dl video'; dl.href = url; dl.download = 'SedotLink - Scan.pdf';
      dl.innerHTML = DL_ICON + '<span>Unduh PDF scan</span>';
      const share = document.createElement('button');
      share.type = 'button'; share.className = 'sharebtn';
      share.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
      const stat = document.createElement('div');
      stat.className = 'sharestat';
      share.addEventListener('click', () =>
        shareBlob(pdf, 'SedotLink - Scan.pdf', share, stat));
      btns.append(dl, share);
      box.append(meta, btns, stat);
      box.style.display = 'block';
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      errBox('scanErr', 'Scan gagal dibuat: ' + e.message);
    } finally {
      btn.disabled = false;
      scanEditorDraw();
    }
  });

  // ---------- undangan digital ----------
  const UND_LABELS = {
    pernikahan: ['Nama mempelai 1', 'Nama mempelai 2', 'cth. Budi', 'cth. Sari'],
    khitanan: ['Nama anak', 'Nama orang tua (opsional)', 'cth. Rafa', 'cth. Bapak/Ibu Santoso'],
    ulangtahun: ['Nama yang berulang tahun', 'Keterangan (opsional)', 'cth. Nadia', 'cth. Ulang tahun ke-17'],
    pengajian: ['Nama acara / penyelenggara', 'Keterangan (opsional)', 'cth. Pengajian Rutin RT 04', 'cth. Majelis Taklim Al-Ikhlas'],
  };
  $('undType').addEventListener('change', () => {
    const l = UND_LABELS[$('undType').value];
    $('undName1Label').textContent = l[0];
    $('undName2Label').textContent = l[1];
    $('undName1').placeholder = l[2];
    $('undName2').placeholder = l[3];
  });
  async function uploadInviteMedia(file, kind) {
    // Foto dikecilkan dulu di HP agar ringan dibuka tamu.
    let send = file;
    if (kind === 'foto') {
      const small = await shrinkPhoto(file, 1200, 0.85);
      if (small) send = small.file;
      if (send.size > 3 * 1024 * 1024) {
        throw new Error('Foto undangan melebihi 3 MB. Pilih foto yang lebih kecil ya.');
      }
    } else if (file.size > 5 * 1024 * 1024) {
      throw new Error('Musik undangan melebihi 5 MB. Pilih file yang lebih kecil ya.');
    }
    const uploaded = await uploadToBlob(send, () => {}, 'undangan/' + kind + '/');
    return uploaded.url;
  }
  $('undGo').addEventListener('click', async () => {
    errBox('undErr', '');
    const btn = $('undGo');
    btn.disabled = true;
    try {
      const payload = {
        type: $('undType').value,
        name1: $('undName1').value.trim(),
        name2: $('undName2').value.trim(),
        date: $('undDate').value,
        time: $('undTime').value || '09:00',
        venue: $('undVenue').value.trim(),
        address: $('undAddress').value.trim(),
        mapsUrl: $('undMaps').value.trim(),
        agenda: $('undAgenda').value.trim(),
        theme: $('undTheme').value,
        photoUrl: '', musicUrl: '',
      };
      if (!payload.name1) throw new Error('Isi namanya dulu ya.');
      if (!payload.date) throw new Error('Pilih tanggal acaranya dulu.');
      if (!payload.venue) throw new Error('Isi nama tempat acaranya dulu.');
      const photo = $('undPhoto').files[0];
      const music = $('undMusic').files[0];
      if (photo) {
        btn.innerHTML = '<span class="spinner"></span>Mengupload foto…';
        payload.photoUrl = await uploadInviteMedia(photo, 'foto');
      }
      if (music) {
        btn.innerHTML = '<span class="spinner"></span>Mengupload musik…';
        payload.musicUrl = await uploadInviteMedia(music, 'musik');
      }
      btn.innerHTML = '<span class="spinner"></span>Membuat undangan…';
      const r = await fetchRetry('/api/undangan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }, 'membuat undangan');
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Undangan gagal dibuat.');
      // Simpan di perangkat ini agar kode pemilik tidak hilang.
      try {
        const mine = JSON.parse(localStorage.getItem('sedotlink-undangan') || '[]');
        mine.unshift({ code: d.code, url: d.url, ownerKey: d.ownerKey, title: d.title });
        localStorage.setItem('sedotlink-undangan', JSON.stringify(mine.slice(0, 20)));
      } catch {}
      $('undRsvpCode').value = d.code;
      $('undRsvpKey').value = d.ownerKey;
      const box = $('undResult');
      box.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'profilemeta';
      head.innerHTML = '<b>Undangan jadi: ' + esc(d.title) + '</b>';
      const linkRow = document.createElement('div');
      linkRow.className = 'biglink';
      const a = document.createElement('a');
      a.href = d.url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = d.url.replace(/^https?:\/\//, '');
      a.style.color = '#d81e4f';
      linkRow.appendChild(a);
      const keyNote = document.createElement('p');
      keyNote.className = 'sub';
      keyNote.innerHTML = 'Kode pemilik rahasia (buat melihat RSVP, '
        + '<b>ditampilkan sekali ini saja</b> — simpan/screenshot sekarang):';
      const keyBox = document.createElement('div');
      keyBox.className = 'ownerkey';
      keyBox.textContent = d.ownerKey;
      const guestRow = document.createElement('div');
      guestRow.className = 'docform';
      guestRow.innerHTML = '<label>Nama tamu buat sampul undangan (opsional)'
        + '<input type="text" id="undGuestName" maxlength="80" placeholder="cth. Bapak/Ibu Ahmad sekeluarga"></label>';
      const qr = document.createElement('img');
      qr.className = 'undqr';
      qr.alt = 'QR code undangan';
      qr.src = '/api/qr?text=' + encodeURIComponent(d.url);
      const btns = document.createElement('div');
      btns.className = 'resultbtns';
      const guestUrl = () => {
        const g = ($('undGuestName') || {}).value || '';
        return d.url + (g.trim() ? '?to=' + encodeURIComponent(g.trim()) : '');
      };
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button'; copyBtn.className = 'mini'; copyBtn.style.minHeight = '56px';
      copyBtn.textContent = 'Salin link';
      copyBtn.addEventListener('click', () => copyText(guestUrl(), copyBtn));
      const waBtn = document.createElement('button');
      waBtn.type = 'button'; waBtn.className = 'sharebtn';
      waBtn.innerHTML = SHARE_ICON + '<span>Salin teks WhatsApp</span>';
      waBtn.addEventListener('click', () => {
        const g = (($('undGuestName') || {}).value || '').trim();
        const text = 'Assalamualaikum warahmatullahi wabarakatuh.\n\n'
          + (g ? 'Kepada Yth. ' + g + '\n\n' : '')
          + 'Dengan hormat, kami mengundang Bapak/Ibu/Saudara/i untuk hadir pada acara '
          + d.title + '.\n\nUndangan lengkapnya bisa dibuka di sini:\n' + guestUrl()
          + '\n\nMerupakan kehormatan bagi kami apabila berkenan hadir. '
          + 'Terima kasih.\nWassalamualaikum warahmatullahi wabarakatuh.';
        copyText(text, waBtn);
      });
      const qrBtn = document.createElement('a');
      qrBtn.className = 'mini';
      qrBtn.style.cssText = 'min-height:56px;display:inline-flex;align-items:center;'
        + 'justify-content:center;text-decoration:none';
      qrBtn.textContent = 'Unduh QR code';
      qrBtn.href = '/api/qr?text=' + encodeURIComponent(d.url);
      qrBtn.download = 'SedotLink - QR undangan.svg';
      btns.append(copyBtn, waBtn, qrBtn);
      box.append(head, linkRow, keyNote, keyBox, guestRow, qr, btns);
      box.style.display = 'block';
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      errBox('undErr', friendlyFetchError('membuat undangan', e).message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Buat undangan sekarang';
    }
  });
  $('undRsvpGo').addEventListener('click', async () => {
    errBox('undRsvpErr', '');
    const code = $('undRsvpCode').value.trim().toLowerCase();
    const key = $('undRsvpKey').value.trim();
    if (!code || !key) {
      errBox('undRsvpErr', 'Isi kode undangan dan kode pemiliknya dulu.');
      return;
    }
    const btn = $('undRsvpGo');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Mengambil RSVP…';
    try {
      const r = await fetch('/api/undangan/' + encodeURIComponent(code)
        + '/rsvp?key=' + encodeURIComponent(key));
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'RSVP gagal diambil.');
      const box = $('undRsvpResult');
      const label = { hadir: 'Hadir', tidak: 'Tidak hadir', ragu: 'Ragu' };
      let html = '<div class="profilemeta"><b>' + esc(d.title) + '</b><br>'
        + 'Hadir: ' + d.summary.hadir + ' konfirmasi (' + d.summary.orangHadir
        + ' orang) · Tidak hadir: ' + d.summary.tidak + ' · Ragu: '
        + d.summary.ragu + '</div>';
      if (d.rsvp.length) {
        html += '<table class="rsvptable"><thead><tr><th>Nama</th>'
          + '<th>Kehadiran</th><th>Orang</th></tr></thead><tbody>'
          + d.rsvp.map((x) => '<tr><td>' + esc(x.name) + '</td><td>'
            + esc(label[x.status] || x.status) + '</td><td>' + x.count
            + '</td></tr>').join('')
          + '</tbody></table>';
      } else {
        html += '<p class="sub">Belum ada tamu yang konfirmasi.</p>';
      }
      box.innerHTML = html;
      box.style.display = 'block';
    } catch (e) {
      errBox('undRsvpErr', e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lihat daftar RSVP';
    }
  });

  // Untuk pengujian unit lokal (ZIP & homografi & PDF scan).
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildZipBlob, crc32, homography, buildScanPdf };
  }
})();
