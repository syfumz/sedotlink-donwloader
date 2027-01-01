// SedotLink: Kompres foto & video + CV & surat lamaran (v7.8).
// Foto dikompres di browser HP (canvas) agar cepat & privat; format yang
// tidak bisa dibaca browser (HEIC) lewat server target 'kompres'.
// CV/surat: PDF A4 dibuat langsung di browser (generator PDF sendiri,
// tanpa library luar), data hanya di localStorage perangkat pengguna.
(function () {
  'use strict';

  // ---------- util ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function safeName(s) {
    return String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // ---------- generator PDF A4 sederhana ----------
  // Teks Helvetica, wrap per lebar, multi-halaman, foto JPEG opsional.
  // Lebar karakter Helvetica (per 1000 em) untuk huruf umum.
  var HELV = { ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667,
    "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278,
    '/': 278, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
    '[': 278, '\\': 278, ']': 278, '^': 469, '_': 556, '`': 333, '{': 334, '|': 260,
    '}': 334, '~': 584, '–': 556, '—': 1000, '•': 350, '·': 278, '“': 400, '”': 400,
    '‘': 191, '’': 191 };
  function charW(ch, bold) {
    var code = ch.charCodeAt(0);
    var w;
    if (HELV[ch] != null) w = HELV[ch];
    else if (code >= 48 && code <= 57) w = 556;
    else if ('iljtfI.,:;!|\''.indexOf(ch) >= 0) w = 278;
    else if ('mwMW'.indexOf(ch) >= 0) w = 889;
    else if (code >= 65 && code <= 90) w = 722;
    else if (code >= 97 && code <= 122) w = 556;
    else w = 556;
    return w * (bold ? 1.04 : 1);
  }
  function textW(s, size, bold) {
    var w = 0;
    for (var i = 0; i < s.length; i++) w += charW(s[i], bold);
    return w * size / 1000;
  }
  function wrapText(s, size, maxW, bold) {
    var lines = [];
    String(s || '').split(/\n/).forEach(function (para) {
      if (!para.trim()) { lines.push(''); return; }
      var words = para.split(/\s+/), cur = '';
      words.forEach(function (word) {
        var trial = cur ? cur + ' ' + word : word;
        if (textW(trial, size, bold) <= maxW || !cur) cur = trial;
        else { lines.push(cur); cur = word; }
      });
      if (cur) lines.push(cur);
    });
    return lines;
  }
  function pdfEsc(s) {
    // WinAnsi: buang karakter di luar Latin-1 yang tidak dikenal.
    return String(s || '').replace(/[^\x20-\x7E\xA0-\xFF–—•·“”‘’]/g, '')
      .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
      .replace(/–/g, '\\226').replace(/—/g, '\\227').replace(/•/g, '\\225')
      .replace(/·/g, '\\267').replace(/“/g, '\\223').replace(/”/g, '\\224')
      .replace(/‘/g, '\\221').replace(/’/g, '\\222');
  }
  // blocks: {text,size,bold,color:[r,g,b],gap,align:'left'|'right',rule:bool,
  //          photo:{jpeg:Uint8Array,w,h,sizePt,align}}
  function buildPdf(blocks) {
    var PW = 595.28, PH = 841.89, M = 54, CW = PW - M * 2;
    var pages = [[]], y = PH - M;
    function newPage() { pages.push([]); y = PH - M; }
    function ensure(h) { if (y - h < M) newPage(); }
    var photoObj = null;
    blocks.forEach(function (b) {
      if (b.photo) {
        var s = b.photo.sizePt || 92;
        ensure(s + (b.gap || 0));
        var x = b.photo.align === 'right' ? PW - M - s : M;
        pages[pages.length - 1].push({ photo: b.photo, x: x, y: y - s, s: s });
        photoObj = b.photo;
        y -= s + (b.gap || 0);
        return;
      }
      if (b.rule) {
        ensure(10);
        pages[pages.length - 1].push({ rule: true, x: M, y: y - 4, w: CW,
          color: b.color || [0.85, 0.87, 0.9] });
        y -= 10 + (b.gap || 0);
        return;
      }
      var size = b.size || 11, lh = size * 1.45;
      var maxW = b.maxW || CW;
      wrapText(b.text, size, maxW, b.bold).forEach(function (line) {
        ensure(lh);
        var x = M + (b.indent || 0);
        if (b.align === 'right') x = PW - M - textW(line, size, b.bold);
        if (b.align === 'center') x = (PW - textW(line, size, b.bold)) / 2;
        pages[pages.length - 1].push({ text: line, x: x, y: y - size,
          size: size, bold: !!b.bold, color: b.color || [0.1, 0.12, 0.16] });
        y -= lh;
      });
      y -= b.gap || 0;
    });

    // Susun objek PDF.
    var objects = []; // index 1-based, isi string latin1 atau Uint8Array gabungan
    function addObj(content) { objects.push(content); return objects.length; }
    var fontReg = 3, fontBold = 4;
    var photoId = photoObj ? 5 : 0;
    var pageIds = [], contentIds = [];
    var nextId = photoObj ? 6 : 5;
    pages.forEach(function () { pageIds.push(nextId++); contentIds.push(nextId++); });
    function streamFor(items) {
      var out = '';
      items.forEach(function (it) {
        if (it.photo) {
          out += 'q ' + it.s + ' 0 0 ' + it.s + ' ' + it.x.toFixed(1) + ' '
            + it.y.toFixed(1) + ' cm /Im0 Do Q\n';
        } else if (it.rule) {
          out += it.color.join(' ') + ' RG 0.8 w ' + it.x + ' ' + it.y.toFixed(1)
            + ' m ' + (it.x + it.w) + ' ' + it.y.toFixed(1) + ' l S\n';
        } else if (it.text) {
          out += 'BT /' + (it.bold ? 'F2' : 'F1') + ' ' + it.size + ' Tf '
            + it.color.join(' ') + ' rg ' + it.x.toFixed(1) + ' ' + it.y.toFixed(1)
            + ' Td (' + pdfEsc(it.text) + ') Tj ET\n';
        }
      });
      return out;
    }
    objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
    objects[1] = '<< /Type /Pages /Kids [' + pageIds.map(function (i) { return i + ' 0 R'; }).join(' ')
      + '] /Count ' + pageIds.length + ' >>';
    objects[fontReg - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objects[fontBold - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    if (photoObj) {
      objects[photoId - 1] = { photo: photoObj };
    }
    pages.forEach(function (items, i) {
      var res = '<< /Font << /F1 ' + fontReg + ' 0 R /F2 ' + fontBold + ' 0 R >>'
        + (photoObj ? ' /XObject << /Im0 ' + photoId + ' 0 R >>' : '') + ' >>';
      objects[pageIds[i] - 1] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '
        + PW + ' ' + PH + '] /Resources ' + res + ' /Contents ' + contentIds[i] + ' 0 R >>';
      var content = streamFor(items);
      objects[contentIds[i] - 1] = '<< /Length ' + content.length + ' >>\nstream\n'
        + content + 'endstream';
    });
    // Rakit byte dengan offset persis.
    var enc = function (s) {
      var a = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 0xff;
      return a;
    };
    var parts = [enc('%PDF-1.4\n')], length = parts[0].length, offs = [];
    objects.forEach(function (obj, idx) {
      offs[idx + 1] = length;
      var head = enc((idx + 1) + ' 0 obj\n'), tail = enc('\nendobj\n');
      var chunks;
      if (obj && obj.photo) {
        var p = obj.photo;
        chunks = [enc('<< /Type /XObject /Subtype /Image /Width ' + p.w
          + ' /Height ' + p.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8'
          + ' /Filter /DCTDecode /Length ' + p.jpeg.length + ' >>\nstream\n'),
          p.jpeg, enc('\nendstream')];
      } else {
        chunks = [enc(String(obj))];
      }
      parts.push(head); length += head.length;
      chunks.forEach(function (c) { parts.push(c); length += c.length; });
      parts.push(tail); length += tail.length;
    });
    var xrefAt = length;
    var xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
    for (var i = 1; i <= objects.length; i++) {
      xref += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    }
    xref += 'trailer\n<< /Size ' + (objects.length + 1)
      + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
    parts.push(enc(xref));
    var total = parts.reduce(function (s, p) { return s + p.length; }, 0);
    var out = new Uint8Array(total), pos = 0;
    parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  function cvBlocks(d) {
    var accent = d.template === 'modern' ? [0.78, 0.12, 0.32]
      : d.template === 'minimal' ? [0.35, 0.4, 0.48] : [0.1, 0.12, 0.16];
    var muted = [0.36, 0.42, 0.5];
    var blocks = [];
    var headW = d.photo ? 487.28 - 108 : 487.28;
    if (d.photo) {
      // Foto di kanan atas: blok foto lalu nama di kiri (y manual sederhana:
      // foto digambar, lalu teks nama menyusul di bawahnya bila sempit).
      blocks.push({ photo: { jpeg: d.photo.jpeg, w: d.photo.w, h: d.photo.h,
        sizePt: 92, align: 'right' }, gap: -92 });
    }
    blocks.push({ text: d.nama || 'Nama Lengkap', size: 24, bold: true, maxW: headW });
    if (d.jabatan) blocks.push({ text: d.jabatan, size: 13, bold: true,
      color: accent, maxW: headW, gap: 2 });
    var contact = [d.hp, d.email, d.alamat].filter(Boolean).join('  ·  ');
    if (contact) blocks.push({ text: contact, size: 10.5, color: muted, maxW: headW });
    if (d.photo) blocks.push({ text: '', size: 10, gap: 12 });
    blocks.push({ rule: true, color: accent, gap: 8 });
    function section(title, bodyBlocks) {
      if (!bodyBlocks.length) return;
      blocks.push({ text: title.toUpperCase(), size: 11.5, bold: true,
        color: accent, gap: 4 });
      bodyBlocks.forEach(function (b) { blocks.push(b); });
      blocks.push({ text: '', size: 6, gap: 4 });
    }
    if (d.ringkasan) section('Ringkasan', [{ text: d.ringkasan, size: 11 }]);
    section('Pendidikan', (d.edu || []).filter(function (e) { return e.judul || e.tempat; })
      .flatMap(function (e) {
        var arr = [{ text: [e.judul, e.tempat].filter(Boolean).join(' — '),
          size: 11.5, bold: true }];
        if (e.tahun) arr.push({ text: e.tahun, size: 10.5, color: muted });
        if (e.desc) arr.push({ text: e.desc, size: 11 });
        arr.push({ text: '', size: 5, gap: 3 });
        return arr;
      }));
    section('Pengalaman', (d.exp || []).filter(function (e) { return e.judul || e.tempat; })
      .flatMap(function (e) {
        var arr = [{ text: [e.judul, e.tempat].filter(Boolean).join(' — '),
          size: 11.5, bold: true }];
        if (e.tahun) arr.push({ text: e.tahun, size: 10.5, color: muted });
        if (e.desc) arr.push({ text: e.desc, size: 11 });
        arr.push({ text: '', size: 5, gap: 3 });
        return arr;
      }));
    if (d.skill) section('Keterampilan', [{ text: d.skill, size: 11 }]);
    if (d.bahasa) section('Bahasa', [{ text: d.bahasa, size: 11 }]);
    return blocks;
  }

  function suratText(d) {
    var lampiran = (d.lampiran || []).map(function (x, i) {
      return (i + 1) + '. ' + x;
    }).join('\n');
    return [
      (d.kota || 'Kota') + ', ' + (d.tanggal || 'tanggal'),
      '',
      'Kepada Yth.',
      'Bapak/Ibu HRD ' + (d.perusahaan || 'Perusahaan'),
      'di tempat',
      '',
      'Dengan hormat,',
      '',
      'Berdasarkan informasi lowongan pekerjaan yang saya terima, dengan ini saya '
        + 'mengajukan lamaran untuk posisi ' + (d.posisi || 'yang Bapak/Ibu butuhkan')
        + ' di ' + (d.perusahaan || 'perusahaan Bapak/Ibu') + '.',
      '',
      'Saya yang bertanda tangan di bawah ini:',
      'Nama            : ' + (d.nama || '-'),
      'Pendidikan      : ' + (d.pendidikan || '-'),
      'Alamat          : ' + (d.alamat || '-'),
      'No. HP          : ' + (d.hp || '-'),
      'Email           : ' + (d.email || '-'),
      '',
      'Sebagai bahan pertimbangan, bersama surat ini saya lampirkan:',
      lampiran || '-',
      '',
      'Besar harapan saya untuk dapat mengikuti tahap seleksi selanjutnya dan '
        + 'menjelaskan kemampuan saya secara langsung. Atas perhatian Bapak/Ibu, '
        + 'saya mengucapkan terima kasih.',
      '',
      'Hormat saya,',
      '',
      '',
      '(' + (d.nama || 'Nama') + ')',
    ].join('\n');
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildPdf: buildPdf, cvBlocks: cvBlocks,
      suratText: suratText, wrapText: wrapText };
  }
  if (typeof document === 'undefined') return;

  // ---------- kompres foto (di HP) ----------
  var kompresMode = 'foto';
  function setKompresMode(mode) {
    kompresMode = mode;
    $('modeKompresFoto').classList.toggle('on', mode === 'foto');
    $('modeKompresVideo').classList.toggle('on', mode === 'video');
    $('kompresFotoBox').style.display = mode === 'foto' ? 'block' : 'none';
    $('kompresVideoBox').style.display = mode === 'video' ? 'block' : 'none';
  }
  $('modeKompresFoto').addEventListener('click', () => setKompresMode('foto'));
  $('modeKompresVideo').addEventListener('click', () => setKompresMode('video'));

  function segSelect(boxId, attr, customId) {
    var box = $(boxId);
    box.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        if (customId) $(customId).value = '';
      });
    });
    return function () {
      var custom = customId ? parseFloat($(customId).value) : NaN;
      if (custom > 0) return custom;
      var on = box.querySelector('button.on');
      return on ? parseFloat(on.dataset[attr]) : 0;
    };
  }
  var fotoTargetKB = segSelect('kompresFotoTargets', 'kb', 'kompresFotoCustom');
  var videoTargetMB = segSelect('kompresVideoTargets', 'mb', 'kompresVideoCustom');

  function errBox(id, msg) {
    var e = $(id);
    e.textContent = msg || '';
    e.style.display = msg ? 'block' : 'none';
  }
  // Kompres satu foto di canvas: dimensi terbesar dulu, kualitas tertinggi
  // yang masih di bawah target.
  async function compressPhotoClient(file, targetKB, format) {
    var bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) { bmp = await createImageBitmap(file); }
    var target = targetKB * 1000;
    var mime = format === 'webp' ? 'image/webp' : 'image/jpeg';
    var widths = [...new Set([bmp.width, 2048, 1600, 1280, 1024, 800, 640, 480, 320, 240]
      .filter((w) => w <= bmp.width))];
    if (!widths.length) widths = [bmp.width];
    var encode = async function (w, q) {
      var h = Math.max(2, Math.round(bmp.height * w / bmp.width));
      var canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext('2d');
      if (mime === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
      ctx.drawImage(bmp, 0, 0, w, h);
      var blob = await new Promise((r) => canvas.toBlob(r, mime, q));
      return blob ? { blob: blob, w: w, h: h } : null;
    };
    var best = null;
    for (var wi = 0; wi < widths.length && !best; wi++) {
      var lo = 0.3, hi = 0.95, found = null;
      for (var i = 0; i < 7; i++) {
        var mid = (lo + hi) / 2;
        var out = await encode(widths[wi], mid);
        if (!out) break;
        if (out.blob.size <= target) { found = out; lo = mid; } else hi = mid;
      }
      if (found) best = found;
    }
    if (!best) best = await encode(widths[widths.length - 1], 0.3);
    var orig = { w: bmp.width, h: bmp.height };
    if (bmp.close) bmp.close();
    return { blob: best.blob, w: best.w, h: best.h, origW: orig.w, origH: orig.h };
  }
  async function compressPhotoServer(file, targetKB, format) {
    var fields = { target: 'kompres', targetkb: String(Math.round(targetKB)), format: format };
    if (file.size > 4 * 1024 * 1024) {
      var via = await convertViaBlob(file, 'kompres',
        { targetkb: fields.targetkb, format: format });
      return { blob: via.blob, name: via.name };
    }
    var form = new FormData();
    form.append('file', file);
    Object.entries(fields).forEach(([k, v]) => form.append(k, v));
    var r = await fetchRetry('/api/convert', { method: 'POST', body: form },
      'mengupload foto untuk dikompres di server');
    if (!r.ok) {
      var msg = 'Kompres di server gagal.';
      try { msg = (await r.json()).error || msg; } catch (e) {}
      throw new Error(msg);
    }
    return { blob: await r.blob(),
      name: filenameFromDisposition(r, 'SedotLink - foto kompres.' + format) };
  }

  var kompresFotoFiles = [], kompresFotoResults = [];
  $('kompresFotoFile').addEventListener('change', function () {
    kompresFotoFiles = [...$('kompresFotoFile').files].slice(0, 10);
    errBox('kompresFotoErr', $('kompresFotoFile').files.length > 10
      ? 'Maksimal 10 foto sekali kompres, 10 pertama yang diproses.' : '');
    $('kompresFotoResult').innerHTML = '';
    $('kompresFotoAll').style.display = 'none';
    $('kompresFotoGo').style.display = kompresFotoFiles.length ? 'block' : 'none';
    $('kompresFotoGo').textContent = kompresFotoFiles.length > 1
      ? 'Kompres ' + kompresFotoFiles.length + ' foto sekarang' : 'Kompres foto sekarang';
  });
  $('kompresFotoGo').addEventListener('click', async function () {
    if (!kompresFotoFiles.length) return;
    var targetKB = fotoTargetKB();
    var format = $('kompresFotoFormat').value;
    if (!(targetKB >= 10)) return errBox('kompresFotoErr', 'Target minimal 10 KB ya.');
    errBox('kompresFotoErr', '');
    var btn = $('kompresFotoGo');
    btn.disabled = true;
    var box = $('kompresFotoResult');
    box.innerHTML = '';
    kompresFotoResults = [];
    for (var i = 0; i < kompresFotoFiles.length; i++) {
      var file = kompresFotoFiles[i];
      btn.innerHTML = '<span class="spinner"></span>Foto ' + (i + 1) + ' dari '
        + kompresFotoFiles.length + '…';
      var item = document.createElement('div');
      item.className = 'batchitem';
      box.appendChild(item);
      try {
        var out, viaServer = false;
        try {
          out = await compressPhotoClient(file, targetKB, format);
        } catch (e) {
          // HEIC/format yang tidak dibaca browser: lewat server.
          viaServer = true;
          var srv = await compressPhotoServer(file, targetKB, format);
          out = { blob: srv.blob, name: srv.name };
          var dims = await new Promise(function (resolve) {
            var im = new Image();
            im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
            im.onerror = () => resolve({});
            im.src = URL.createObjectURL(out.blob);
          });
          out.w = dims.w; out.h = dims.h;
        }
        var base = safeName(file.name.replace(/\.[^.]+$/, '')) || 'foto';
        var name = out.name || ('SedotLink - ' + base + ' kompres.' + format);
        var url = URL.createObjectURL(out.blob);
        var under = out.blob.size <= targetKB * 1000;
        item.innerHTML = '<img alt="Hasil kompres">'
          + '<div class="binfo"><div class="bname"></div><div class="bmeta"></div>'
          + '<div class="bbtns"></div></div>';
        item.querySelector('img').src = url;
        item.querySelector('.bname').textContent = name;
        item.querySelector('.bmeta').innerHTML =
          fmtSize(file.size) + (out.origW ? ' (' + out.origW + '×' + out.origH + ')' : '')
          + ' → <b>' + fmtSize(out.blob.size) + '</b>'
          + (out.w ? ' (' + out.w + '×' + out.h + ')' : '')
          + (under ? ' · di bawah target ' + targetKB + ' KB ✓'
                   : ' · <span class="over">masih di atas target, ini terkecil yang bisa</span>')
          + (viaServer ? ' · diproses server' : ' · diproses di HP-mu');
        var dl = document.createElement('a');
        dl.className = 'mini'; dl.href = url; dl.download = name;
        dl.style.textDecoration = 'none';
        dl.innerHTML = DL_ICON + '<span>Unduh</span>';
        var share = document.createElement('button');
        share.type = 'button'; share.className = 'mini';
        share.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
        var stat = document.createElement('div');
        stat.className = 'sharestat';
        (function (blob, nm, sh, st) {
          sh.addEventListener('click', () => shareBlob(blob, nm, sh, st));
        })(out.blob, name, share, stat);
        item.querySelector('.bbtns').append(dl, share);
        item.querySelector('.binfo').appendChild(stat);
        kompresFotoResults.push({ url: url, name: name });
      } catch (e) {
        item.innerHTML = '<div class="binfo"><div class="bname"></div>'
          + '<div class="bmeta"><span class="over"></span></div></div>';
        item.querySelector('.bname').textContent = file.name;
        item.querySelector('.over').textContent = 'Gagal: ' + (e.message || e);
      }
    }
    btn.disabled = false;
    btn.textContent = 'Kompres lagi';
    if (kompresFotoResults.length > 1) {
      $('kompresFotoAll').style.display = 'block';
      $('kompresFotoAll').textContent = 'Unduh semua ' + kompresFotoResults.length + ' hasil';
    }
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('kompresFotoAll').addEventListener('click', async function () {
    for (var i = 0; i < kompresFotoResults.length; i++) {
      var a = document.createElement('a');
      a.href = kompresFotoResults[i].url;
      a.download = kompresFotoResults[i].name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise((r) => setTimeout(r, 450));
    }
  });

  // ---------- kompres video ----------
  var kompresVideoFile = null;
  $('kompresVideoFile').addEventListener('change', function () {
    var file = $('kompresVideoFile').files[0];
    errBox('kompresVideoErr', '');
    $('kompresVideoResult').style.display = 'none';
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      kompresVideoFile = null;
      $('kompresVideoGo').style.display = 'none';
      $('kompresVideoInfo').style.display = 'none';
      return errBox('kompresVideoErr', 'Video "' + file.name + '" ukurannya '
        + fmtSize(file.size) + ', melebihi batas 50 MB.');
    }
    kompresVideoFile = file;
    var info = $('kompresVideoInfo');
    info.innerHTML = '';
    var v = document.createElement('video');
    v.src = URL.createObjectURL(file);
    v.controls = true; v.playsInline = true; v.preload = 'metadata';
    v.style.cssText = 'width:100%;max-height:300px;border-radius:14px;background:#000;display:block';
    var meta = document.createElement('div');
    meta.className = 'meta2';
    meta.textContent = file.name + ' · ' + fmtSize(file.size);
    v.addEventListener('loadedmetadata', function () {
      meta.textContent = file.name + ' · ' + v.videoWidth + '×' + v.videoHeight
        + ' · ' + fmtDuration(v.duration) + ' · ' + fmtSize(file.size);
    });
    info.append(v, meta);
    info.style.display = 'block';
    $('kompresVideoGo').style.display = 'block';
  });
  function setKompresVideoProgress(pct, text) {
    var box = $('kompresVideoProgress');
    if (pct === null) { box.style.display = 'none'; return; }
    box.style.display = 'block';
    $('kompresVideoProgressFill').style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('kompresVideoProgressText').textContent = text;
  }
  $('kompresVideoGo').addEventListener('click', async function () {
    if (!kompresVideoFile) return;
    var targetMB = videoTargetMB();
    if (!(targetMB >= 1)) return errBox('kompresVideoErr', 'Target minimal 1 MB ya.');
    if (kompresVideoFile.size <= targetMB * 1024 * 1024) {
      return errBox('kompresVideoErr', 'Video ini sudah ' + fmtSize(kompresVideoFile.size)
        + ', di bawah target ' + targetMB + ' MB. Tidak perlu dikompres.');
    }
    errBox('kompresVideoErr', '');
    var btn = $('kompresVideoGo');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Mengompres video…';
    var result = $('kompresVideoResult');
    result.style.display = 'none';
    result.innerHTML = '';
    try {
      var opts = { targetmb: String(targetMB), res: $('kompresVideoRes').value };
      var blob, name;
      if (kompresVideoFile.size > 4 * 1024 * 1024) {
        var via = await convertViaBlob(kompresVideoFile, 'mp4', opts,
          setKompresVideoProgress);
        blob = via.blob; name = via.name;
      } else {
        setKompresVideoProgress(40, 'Mengupload video, lalu server mengompresnya…');
        var form = new FormData();
        form.append('file', kompresVideoFile);
        form.append('target', 'mp4');
        Object.entries(opts).forEach(([k, v]) => form.append(k, v));
        var r = await fetchRetry('/api/convert', { method: 'POST', body: form },
          'mengupload video untuk dikompres');
        if (!r.ok) {
          var msg = 'Kompres video gagal.';
          try { msg = (await r.json()).error || msg; } catch (e) {}
          throw new Error(msg);
        }
        blob = await r.blob();
        name = filenameFromDisposition(r, 'SedotLink - video kompres.mp4');
      }
      setKompresVideoProgress(null);
      var url = URL.createObjectURL(blob);
      var under = blob.size <= targetMB * 1024 * 1024;
      result.innerHTML = '<video class="preview" controls playsinline></video>'
        + '<div class="profilemeta"><b></b><br></div>'
        + '<div class="resultbtns"></div><div class="sharestat"></div>';
      result.querySelector('video').src = url;
      result.querySelector('.profilemeta b').textContent = name;
      result.querySelector('.profilemeta').append(document.createTextNode(
        fmtSize(kompresVideoFile.size) + ' → ' + fmtSize(blob.size)
        + (under ? ' · di bawah target ' + targetMB + ' MB ✓'
                 : ' · masih sedikit di atas target ' + targetMB + ' MB')));
      var dl = document.createElement('a');
      dl.className = 'dl video'; dl.href = url; dl.download = name;
      dl.innerHTML = DL_ICON + '<span>Unduh hasil</span>';
      var share = document.createElement('button');
      share.type = 'button'; share.className = 'sharebtn';
      share.innerHTML = SHARE_ICON + '<span>Bagikan</span>';
      var stat = result.querySelector('.sharestat');
      share.addEventListener('click', () => shareBlob(blob, name, share, stat));
      result.querySelector('.resultbtns').append(dl, share);
      result.style.display = 'block';
      result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      setKompresVideoProgress(null);
      errBox('kompresVideoErr', friendlyFetchError('mengompres video', e).message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Kompres video sekarang';
    }
  });

  // ---------- CV & surat lamaran ----------
  function setDocMode(mode) {
    $('modeCv').classList.toggle('on', mode === 'cv');
    $('modeSurat').classList.toggle('on', mode === 'surat');
    $('cvBox').style.display = mode === 'cv' ? 'block' : 'none';
    $('suratBox').style.display = mode === 'surat' ? 'block' : 'none';
  }
  $('modeCv').addEventListener('click', () => setDocMode('cv'));
  $('modeSurat').addEventListener('click', () => setDocMode('surat'));

  var cvPhoto = null; // {jpeg:Uint8Array,w,h,dataUrl}
  function rowItem(data, labels) {
    var wrap = document.createElement('div');
    wrap.className = 'rowitem';
    wrap.innerHTML =
      '<div class="docgrid">'
      + '<label>' + labels[0] + '<input type="text" data-f="judul"></label>'
      + '<label>' + labels[1] + '<input type="text" data-f="tempat"></label></div>'
      + '<label>Tahun<input type="text" data-f="tahun" placeholder="cth. 2023 – 2026"></label>'
      + '<label>Keterangan (opsional)<textarea data-f="desc" style="min-height:64px"></textarea></label>'
      + '<button type="button" class="delrow">Hapus baris ini</button>';
    ['judul', 'tempat', 'tahun', 'desc'].forEach(function (f) {
      wrap.querySelector('[data-f="' + f + '"]').value = (data && data[f]) || '';
    });
    wrap.querySelector('.delrow').addEventListener('click', function () {
      wrap.remove(); refreshCv();
    });
    return wrap;
  }
  function readRows(listId) {
    return [...$(listId).querySelectorAll('.rowitem')].map(function (row) {
      var o = {};
      ['judul', 'tempat', 'tahun', 'desc'].forEach(function (f) {
        o[f] = row.querySelector('[data-f="' + f + '"]').value.trim();
      });
      return o;
    });
  }
  function readCv() {
    return {
      nama: $('cvNama').value.trim(), jabatan: $('cvJabatan').value.trim(),
      hp: $('cvHp').value.trim(), email: $('cvEmail').value.trim(),
      alamat: $('cvAlamat').value.trim(), ringkasan: $('cvRingkasan').value.trim(),
      edu: readRows('cvEduList'), exp: readRows('cvExpList'),
      skill: $('cvSkill').value.trim(), bahasa: $('cvBahasa').value.trim(),
      template: $('cvTemplate').value,
      photo: cvPhoto,
    };
  }
  function renderCvPreview(d) {
    var accent = d.template === 'modern' ? '#c71f52'
      : d.template === 'minimal' ? '#59667a' : '#1c2433';
    function items(list) {
      return list.filter((e) => e.judul || e.tempat).map(function (e) {
        return '<div class="cvitem"><b>' + esc([e.judul, e.tempat].filter(Boolean).join(' — '))
          + '</b>' + (e.tahun ? '<div class="cvwhen">' + esc(e.tahun) + '</div>' : '')
          + (e.desc ? '<p>' + esc(e.desc) + '</p>' : '') + '</div>';
      }).join('');
    }
    function section(title, html) {
      return html ? '<h4 style="color:' + accent + '">' + title + '</h4>' + html : '';
    }
    $('cvPreview').innerHTML =
      '<div class="cvhead"><div style="flex:1;min-width:0">'
      + '<h3>' + esc(d.nama || 'Nama Lengkap') + '</h3>'
      + (d.jabatan ? '<div class="cvrole" style="color:' + accent + '">' + esc(d.jabatan) + '</div>' : '')
      + '<div class="cvcontact">' + esc([d.hp, d.email, d.alamat].filter(Boolean).join(' · ')) + '</div>'
      + '</div>'
      + (cvPhoto ? '<img src="' + cvPhoto.dataUrl + '" alt="Foto CV">' : '')
      + '</div>'
      + '<hr style="border:0;border-top:2px solid ' + accent + ';margin:14px 0 4px">'
      + section('Ringkasan', d.ringkasan ? '<p>' + esc(d.ringkasan) + '</p>' : '')
      + section('Pendidikan', items(d.edu))
      + section('Pengalaman', items(d.exp))
      + section('Keterampilan', d.skill ? '<p>' + esc(d.skill) + '</p>' : '')
      + section('Bahasa', d.bahasa ? '<p>' + esc(d.bahasa) + '</p>' : '');
  }
  function saveDoc() {
    try {
      var d = readCv();
      var store = Object.assign({}, d, {
        photo: cvPhoto ? { dataUrl: cvPhoto.dataUrl } : null,
      });
      localStorage.setItem('sedotlink-cv', JSON.stringify(store));
      localStorage.setItem('sedotlink-surat', JSON.stringify(readSuratRaw()));
    } catch (e) { /* penyimpanan penuh: abaikan */ }
  }
  function refreshCv() {
    renderCvPreview(readCv());
    saveDoc();
  }
  $('cvEduAdd').addEventListener('click', function () {
    $('cvEduList').appendChild(rowItem({}, ['Sekolah / kampus', 'Jurusan']));
    refreshCv();
  });
  $('cvExpAdd').addEventListener('click', function () {
    $('cvExpList').appendChild(rowItem({}, ['Posisi', 'Perusahaan / tempat']));
    refreshCv();
  });
  $('cvFoto').addEventListener('change', async function () {
    var file = $('cvFoto').files[0];
    if (!file) { cvPhoto = null; refreshCv(); return; }
    try {
      var bmp;
      try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch (e) { bmp = await createImageBitmap(file); }
      var side = Math.min(bmp.width, bmp.height);
      var canvas = document.createElement('canvas');
      canvas.width = 400; canvas.height = 400;
      canvas.getContext('2d').drawImage(bmp,
        (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 400, 400);
      if (bmp.close) bmp.close();
      var blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.88));
      var buf = new Uint8Array(await blob.arrayBuffer());
      cvPhoto = { jpeg: buf, w: 400, h: 400, dataUrl: canvas.toDataURL('image/jpeg', 0.88) };
      errBox('cvErr', '');
    } catch (e) {
      cvPhoto = null;
      errBox('cvErr', 'Foto itu tidak bisa dibaca browser ini. Coba foto JPG/PNG lain ya.');
    }
    refreshCv();
  });
  function downloadPdf(bytes, name) {
    var blob = new Blob([bytes], { type: 'application/pdf' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  $('cvDownload').addEventListener('click', function () {
    var d = readCv();
    if (!d.nama) return errBox('cvErr', 'Isi nama lengkapnya dulu ya.');
    errBox('cvErr', '');
    downloadPdf(buildPdf(cvBlocks(d)),
      'SedotLink - CV ' + safeName(d.nama) + '.pdf');
  });

  function readSuratRaw() {
    return {
      kota: $('suratKota').value.trim(), tanggal: $('suratTanggal').value.trim(),
      perusahaan: $('suratPerusahaan').value.trim(),
      posisi: $('suratPosisi').value.trim(), nama: $('suratNama').value.trim(),
      pendidikan: $('suratPendidikan').value.trim(),
      hp: $('suratHp').value.trim(), email: $('suratEmail').value.trim(),
      alamat: $('suratAlamat').value.trim(),
      lampiran: [...$('suratLampiran').querySelectorAll('input:checked')]
        .map((c) => c.value),
      isi: $('suratIsi').value,
    };
  }
  function regenSurat() {
    var d = readSuratRaw();
    $('suratIsi').value = suratText(d);
    saveDoc();
  }
  $('suratRegen').addEventListener('click', regenSurat);
  $('suratDownload').addEventListener('click', function () {
    var d = readSuratRaw();
    if (!d.nama) return errBox('suratErr', 'Isi nama kamu dulu ya.');
    errBox('suratErr', '');
    var isi = $('suratIsi').value.trim() || suratText(d);
    downloadPdf(buildPdf([{ text: isi, size: 11.5, gap: 0 }]),
      'SedotLink - Surat Lamaran ' + safeName(d.nama) + '.pdf');
  });

  // Muat data tersimpan + dengarkan perubahan untuk pratinjau langsung.
  (function initDoc() {
    var saved = null, savedSurat = null;
    try { saved = JSON.parse(localStorage.getItem('sedotlink-cv') || 'null'); } catch (e) {}
    try { savedSurat = JSON.parse(localStorage.getItem('sedotlink-surat') || 'null'); } catch (e) {}
    if (saved) {
      $('cvNama').value = saved.nama || ''; $('cvJabatan').value = saved.jabatan || '';
      $('cvHp').value = saved.hp || ''; $('cvEmail').value = saved.email || '';
      $('cvAlamat').value = saved.alamat || '';
      $('cvRingkasan').value = saved.ringkasan || '';
      $('cvSkill').value = saved.skill || ''; $('cvBahasa').value = saved.bahasa || '';
      if (saved.template) $('cvTemplate').value = saved.template;
      (saved.edu && saved.edu.length ? saved.edu : [{}]).forEach(function (e) {
        $('cvEduList').appendChild(rowItem(e, ['Sekolah / kampus', 'Jurusan']));
      });
      (saved.exp && saved.exp.length ? saved.exp : [{}]).forEach(function (e) {
        $('cvExpList').appendChild(rowItem(e, ['Posisi', 'Perusahaan / tempat']));
      });
      if (saved.photo && saved.photo.dataUrl) {
        var img = new Image();
        img.onload = async function () {
          var canvas = document.createElement('canvas');
          canvas.width = 400; canvas.height = 400;
          canvas.getContext('2d').drawImage(img, 0, 0, 400, 400);
          var blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.88));
          cvPhoto = { jpeg: new Uint8Array(await blob.arrayBuffer()),
            w: 400, h: 400, dataUrl: saved.photo.dataUrl };
          refreshCv();
        };
        img.src = saved.photo.dataUrl;
      }
    } else {
      $('cvEduList').appendChild(rowItem({}, ['Sekolah / kampus', 'Jurusan']));
      $('cvExpList').appendChild(rowItem({}, ['Posisi', 'Perusahaan / tempat']));
    }
    if (savedSurat) {
      $('suratKota').value = savedSurat.kota || '';
      $('suratTanggal').value = savedSurat.tanggal || '';
      $('suratPerusahaan').value = savedSurat.perusahaan || '';
      $('suratPosisi').value = savedSurat.posisi || '';
      $('suratNama').value = savedSurat.nama || '';
      $('suratPendidikan').value = savedSurat.pendidikan || '';
      $('suratHp').value = savedSurat.hp || '';
      $('suratEmail').value = savedSurat.email || '';
      $('suratAlamat').value = savedSurat.alamat || '';
      if (savedSurat.lampiran) {
        $('suratLampiran').querySelectorAll('input').forEach(function (c) {
          c.checked = savedSurat.lampiran.includes(c.value);
        });
      }
      $('suratIsi').value = savedSurat.isi || '';
    }
    if (!$('suratTanggal').value) {
      $('suratTanggal').value = new Date().toLocaleDateString('id-ID',
        { day: 'numeric', month: 'long', year: 'numeric' });
    }
    if (!$('suratIsi').value.trim()) regenSurat();
    $('panelDoc').addEventListener('input', function (e) {
      if (e.target.id === 'suratIsi') { saveDoc(); return; }
      refreshCv();
      // Isi surat mengikuti data selama belum diedit manual jauh-jauh:
      // perbarui hanya bila kolom surat yang berubah.
      if (/^surat/.test(e.target.id || '')
          || e.target.closest('#suratLampiran')) regenSurat();
    });
    $('panelDoc').addEventListener('change', function () { refreshCv(); });
    refreshCv();
  })();
})();
