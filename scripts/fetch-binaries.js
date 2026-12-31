// Unduh binary standalone saat build (Vercel serverless tidak punya
// yt-dlp/ffmpeg bawaan): yt-dlp resmi + ffmpeg static (eugeneware/ffmpeg-static,
// build johnvansickle) untuk konversi MP3 + cover, plus mesin ONNX WASM dan
// model hapus latar (RMBG-1.4 + MODNet terkuantisasi) yang jalan di SERVER —
// HP pengguna tidak lagi mengunduh puluhan MB model (itu yang membuat alat
// foto "failed to fetch" di HP).
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');

const BIN_DIR = path.join(__dirname, '..', 'bin');
fs.mkdirSync(BIN_DIR, { recursive: true });

const TARGETS = [
  {
    name: 'yt-dlp',
    url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
    dest: path.join(BIN_DIR, 'yt-dlp'),
    gunzip: false,
  },
  {
    name: 'ffmpeg',
    url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-x64.gz',
    dest: path.join(BIN_DIR, 'ffmpeg'),
    gunzip: true,
  },
  {
    name: 'ort bundle',
    url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.wasm.bundle.min.mjs',
    dest: path.join(BIN_DIR, 'ort', 'ort.wasm.bundle.min.mjs'),
    minSize: 10000,
  },
  {
    name: 'ort wasm loader',
    url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.mjs',
    dest: path.join(BIN_DIR, 'ort', 'ort-wasm-simd-threaded.mjs'),
    minSize: 10000,
  },
  {
    name: 'ort wasm',
    url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.wasm',
    dest: path.join(BIN_DIR, 'ort', 'ort-wasm-simd-threaded.wasm'),
    minSize: 1000000,
  },
  {
    name: 'model MODNet',
    url: 'https://huggingface.co/Xenova/modnet/resolve/main/onnx/model_quantized.onnx',
    dest: path.join(BIN_DIR, 'models', 'modnet-quantized.onnx'),
    minSize: 1000000,
  },
  {
    name: 'model RMBG-1.4',
    url: 'https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_quantized.onnx',
    dest: path.join(BIN_DIR, 'models', 'rmbg-1.4-q8.onnx'),
    minSize: 1000000,
  },
];

function download(url, redirects) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'sedotlink-build' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 10) {
        res.resume();
        return resolve(download(res.headers.location, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' untuk ' + url));
      }
      resolve(res);
    }).on('error', reject);
  });
}

async function fetchOne(t) {
  fs.mkdirSync(path.dirname(t.dest), { recursive: true });
  if (fs.existsSync(t.dest) && fs.statSync(t.dest).size > (t.minSize || 1000000)) {
    console.log(t.name, 'sudah ada, lewati.');
    return;
  }
  const res = await download(t.url, 0);
  const tmp = t.dest + '.tmp';
  const out = fs.createWriteStream(tmp);
  const src = t.gunzip ? res.pipe(zlib.createGunzip()) : res;
  await new Promise((resolve, reject) => {
    src.pipe(out);
    out.on('finish', resolve);
    src.on('error', reject);
    out.on('error', reject);
  });
  fs.renameSync(tmp, t.dest);
  fs.chmodSync(t.dest, 0o755);
  console.log(t.name, 'terunduh:', t.dest, fs.statSync(t.dest).size, 'byte');
}

(async () => {
  for (const t of TARGETS) await fetchOne(t);
})().catch((e) => {
  console.error('Gagal unduh binary:', e.message);
  process.exit(1);
});
