// Hapus latar di server (ONNX WASM) — dipisah dari server.js (v7.8).
// Rapi = RMBG-1.4 terkuantisasi 1024 + refinement mask; Cepat = MODNet q8.
// Mesin + model diunduh saat build ke bin/ (scripts/fetch-binaries.js).
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = function createRemovebg({ HAS_FFMPEG, ffmpegFile, tmpFile, probeMedia, safeFilename }) {
// --- Hapus latar di SERVER (ONNX WASM) -------------------------------------
// Dulu model dijalankan di browser HP (±66 MB: library + WASM +
// model RMBG) dan di HP Bupati selalu "failed to fetch". Sekarang foto kecil
// yang diupload, model jalan di server: Rapi = RMBG-1.4 terkuantisasi
// (1024×1024) + refinement mask, Cepat = MODNet q8 (sisi terpendek 512,
// ±2 dtk). Dulu Rapi memakai silueta 320×320: mask kecil diperbesar ke
// 1600 px sehingga tepi lembek dan berhalo ("kurang rapi" kata Bupati).
// Mesin + model diunduh saat build ke bin/ (scripts/fetch-binaries.js).
const ORT_DIR = path.join(__dirname, 'bin', 'ort');
const MODEL_DIR = path.join(__dirname, 'bin', 'models');
const HAS_REMOVEBG = HAS_FFMPEG
  && fs.existsSync(path.join(ORT_DIR, 'ort.wasm.bundle.min.mjs'))
  && fs.existsSync(path.join(MODEL_DIR, 'modnet-quantized.onnx'))
  && fs.existsSync(path.join(MODEL_DIR, 'rmbg-1.4-q8.onnx'));
let ortLib = null;
const removebgSessions = {};
async function getRemovebgSession(quality) {
  if (removebgSessions[quality]) return removebgSessions[quality];
  if (!ortLib) {
    const { pathToFileURL } = require('url');
    ortLib = await import(pathToFileURL(
      path.join(ORT_DIR, 'ort.wasm.bundle.min.mjs')).href);
    ortLib.env.wasm.numThreads = Math.max(1, Math.min(4, os.cpus().length));
    ortLib.env.wasm.wasmPaths = ORT_DIR + path.sep;
  }
  const modelFile = quality === 'rapi'
    ? 'rmbg-1.4-q8.onnx' : 'modnet-quantized.onnx';
  const modelPath = path.join(MODEL_DIR, modelFile);
  if (!fs.existsSync(modelPath)) {
    throw new Error('Model hapus latar belum tersedia di server ini.');
  }
  const session = await ortLib.InferenceSession.create(
    fs.readFileSync(modelPath), { executionProviders: ['wasm'] });
  removebgSessions[quality] = session;
  return session;
}
// Refinement mask RMBG terkuantisasi: model q8 menghasilkan bintik di
// latar dan lubang kecil di subjek. Median 3×3 + closing + isi lubang +
// buang komponen kecil membersihkannya; interior dipaksa penuh dan area
// jauh di luar subjek dipaksa 0 agar tidak ada sisa latar menempel.
// alpha: Float32Array 0..1 ukuran w×h -> Buffer gray 8-bit.
function refineMask(alpha, w, h) {
  const n = w * h;
  // Median 3×3 (buang bintik satu piksel).
  const med = new Float32Array(n);
  const win = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy)) * w;
        for (let dx = -1; dx <= 1; dx++) {
          win[k++] = alpha[yy + Math.min(w - 1, Math.max(0, x + dx))];
        }
      }
      win.sort();
      med[y * w + x] = win[4];
    }
  }
  let core = new Uint8Array(n);
  for (let i = 0; i < n; i++) core[i] = med[i] > 0.5 ? 1 : 0;
  const morph = (src, dilate) => {
    const dst = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = dilate ? 0 : 1;
        for (let dy = -1; dy <= 1 && (dilate ? !v : v); dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) { if (!dilate) v = 0; continue; }
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) { if (!dilate) v = 0; continue; }
            if (dilate ? src[yy * w + xx] : !src[yy * w + xx]) { v = dilate ? 1 : 0; break; }
          }
        }
        dst[y * w + x] = v;
      }
    }
    return dst;
  };
  // Closing 2× (tutup celah/lubang kecil), lalu opening 1× (buang tonjolan bintik).
  core = morph(morph(morph(morph(core, true), true), false), false);
  // Isi lubang: flood-fill latar dari tepi; yang tidak terjangkau = lubang.
  const fillHoles = (src) => {
    const seen = new Uint8Array(n);
    const stack = [];
    for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
    for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
    while (stack.length) {
      const i = stack.pop();
      if (seen[i] || src[i]) continue;
      seen[i] = 1;
      const x = i % w, y = (i / w) | 0;
      if (x > 0) stack.push(i - 1);
      if (x < w - 1) stack.push(i + 1);
      if (y > 0) stack.push(i - w);
      if (y < h - 1) stack.push(i + w);
    }
    const dst = new Uint8Array(n);
    for (let i = 0; i < n; i++) dst[i] = (src[i] || !seen[i]) ? 1 : 0;
    return dst;
  };
  core = fillHoles(core);
  // Buang komponen kecil (sisa latar); subjek terpisah yang besar tetap.
  {
    const label = new Int32Array(n).fill(-1);
    const sizes = [];
    for (let s = 0; s < n; s++) {
      if (!core[s] || label[s] !== -1) continue;
      const id = sizes.length;
      let size = 0;
      const stack = [s];
      label[s] = id;
      while (stack.length) {
        const i = stack.pop(); size++;
        const x = i % w, y = (i / w) | 0;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1,
          y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        for (const j of nb) {
          if (j >= 0 && core[j] && label[j] === -1) { label[j] = id; stack.push(j); }
        }
      }
      sizes.push(size);
    }
    const minSize = Math.max(300, n * 0.0025);
    const biggest = sizes.indexOf(Math.max(...sizes, 0));
    for (let i = 0; i < n; i++) {
      if (core[i] && sizes[label[i]] < minSize && label[i] !== biggest) core[i] = 0;
    }
  }
  core = fillHoles(morph(morph(core, false), true));
  const inner = morph(morph(core, false), false);
  const outer = morph(morph(core, true), true);
  const gray = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    let v = Math.max(0, Math.min(1, (med[i] - 0.06) / 0.88));
    if (inner[i]) v = 1;
    if (!outer[i]) v = 0;
    gray[i] = Math.round(v * 255);
  }
  return gray;
}

// buffer foto -> { data PNG transparan, width, height, name } atau { error, code }
async function removeBackgroundBuffer(fileBuf, fileName, quality) {
  const q = quality === 'cepat' ? 'cepat' : 'rapi';
  const inPath = tmpFile(fileBuf, '.upload');
  const tmpPaths = [inPath];
  try {
    const probe = await probeMedia(inPath);
    if (!probe || probe.kind !== 'photo' || !probe.width || !probe.height) {
      return { code: 400, error: 'File ini tidak terbaca sebagai foto. Pilih foto JPG, PNG, atau WebP ya.' };
    }
    // Ukuran hasil: sisi terpanjang maksimal 1600 piksel, rasio dipertahankan.
    const outScale = Math.min(1, 1600 / Math.max(probe.width, probe.height));
    const outW = Math.max(2, Math.round(probe.width * outScale));
    const outH = Math.max(2, Math.round(probe.height * outScale));
    // Ukuran masukan model.
    let inW, inH, mean, std;
    if (q === 'rapi') {
      inW = 1024; inH = 1024;
      mean = [0.5, 0.5, 0.5]; std = [1, 1, 1];
    } else {
      const s = Math.min(512 / Math.min(probe.width, probe.height),
        1024 / Math.max(probe.width, probe.height));
      inW = Math.max(32, Math.round(probe.width * s / 32) * 32);
      inH = Math.max(32, Math.round(probe.height * s / 32) * 32);
      mean = [0.5, 0.5, 0.5]; std = [0.5, 0.5, 0.5];
    }
    // Dekode + resize ke raw RGB (autorotate EXIF lewat ffmpeg).
    const { data: raw } = await ffmpegFile([
      '-hide_banner', '-loglevel', 'error', '-i', inPath,
      '-frames:v', '1', '-vf', `scale=${inW}:${inH}:flags=bilinear`,
      '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    ], '.raw');
    if (raw.length < inW * inH * 3) throw new Error('Foto gagal dibaca server.');
    const session = await getRemovebgSession(q);
    const input = new Float32Array(3 * inW * inH);
    for (let i = 0; i < inW * inH; i++) {
      for (let c = 0; c < 3; c++) {
        input[c * inW * inH + i] = (raw[i * 3 + c] / 255 - mean[c]) / std[c];
      }
    }
    const t0 = Date.now();
    const out = await session.run({
      [session.inputNames[0]]: new ortLib.Tensor('float32', input, [1, 3, inH, inW]),
    });
    const mask = out[session.outputNames[0]];
    const maskData = mask.data;
    const maskW = mask.dims[3] || inW;
    const maskH = mask.dims[2] || inH;
    // Mask float -> raw gray 8-bit dengan normalisasi min-max.
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < maskW * maskH; i++) {
      if (maskData[i] < mn) mn = maskData[i];
      if (maskData[i] > mx) mx = maskData[i];
    }
    const range = Math.max(1e-6, mx - mn);
    let gray;
    if (q === 'rapi') {
      const alpha = new Float32Array(maskW * maskH);
      for (let i = 0; i < maskW * maskH; i++) {
        alpha[i] = Math.max(0, Math.min(1, (maskData[i] - mn) / range));
      }
      gray = refineMask(alpha, maskW, maskH);
    } else {
      gray = Buffer.alloc(maskW * maskH);
      for (let i = 0; i < maskW * maskH; i++) {
        let v = (maskData[i] - mn) / range;
        // Kurva alpha: badan/baju yang alpha-nya tanggung dinaikkan,
        // latar yang mendekati 0 tetap 0.
        v = Math.pow(Math.max(0, Math.min(1, v)), 0.55);
        gray[i] = Math.max(0, Math.min(255, Math.round(v * 255)));
      }
    }
    const maskPath = tmpFile(gray, '.gray');
    tmpPaths.push(maskPath);
    // Foto asli (maks 1600) + mask diskalakan -> PNG transparan.
    const { data } = await ffmpegFile([
      '-hide_banner', '-loglevel', 'error',
      '-i', inPath,
      '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${maskW}x${maskH}`, '-i', maskPath,
      '-filter_complex',
      `[0:v]scale=${outW}:${outH}:flags=lanczos,format=rgba[fg];`
      + `[1:v]scale=${outW}:${outH}:flags=bilinear[mask];`
      + '[fg][mask]alphamerge[out]',
      '-map', '[out]', '-frames:v', '1', '-f', 'image2',
    ], '.png');
    const base = String(fileName || 'foto').replace(/\.[^.]+$/, '') || 'foto';
    return {
      data, width: outW, height: outH, quality: q,
      secs: Math.max(1, Math.round((Date.now() - t0) / 1000)),
      name: safeFilename(base + ' tanpa latar', 'png'),
    };
  } finally {
    tmpPaths.forEach((p) => fs.unlink(p, () => {}));
  }
}

// Parser multipart sederhana bersama (converter + hapus latar).
  return { HAS_REMOVEBG, removeBackgroundBuffer };
};
