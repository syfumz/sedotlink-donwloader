// Rencana konversi SedotLink (dipisah dari server.js agar file deploy tidak terlalu besar).
function createConverterPlan({ FFMPEG, spawn }) {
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

  return { probeMedia, parseConvertOpts, enhancePlan, convertPlan, buildPdfFromJpeg };
}
module.exports = { createConverterPlan };
