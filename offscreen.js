// Crops the screenshot and runs OCR. Everything is bundled locally (MV3 forbids remote code).

let workerPromise = null;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))
  ]);
}

window.addEventListener('error', (e) => console.error('[ocr] window error', e.message));
window.addEventListener('unhandledrejection', (e) => console.error('[ocr] unhandled', e.reason));
console.log('[ocr] offscreen page loaded; Tesseract =', typeof Tesseract);

function getWorker() {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker('eng', 1, {
      workerPath: chrome.runtime.getURL('vendor/worker.min.js'),
      corePath: chrome.runtime.getURL('vendor/core'),
      langPath: chrome.runtime.getURL('vendor/lang'),
      workerBlobURL: false,
      gzip: true,
      logger: (m) => console.log('[ocr]', m.status, m.progress),
      errorHandler: (e) => console.error('[ocr] worker error', e)
    }).catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}


// Runs only when loading fails: reports exactly which piece is broken.
async function diagnose() {
  const out = [];
  const u = (p) => chrome.runtime.getURL(p);
  for (const f of ['vendor/worker.min.js', 'vendor/core/tesseract-core-simd-lstm.wasm.js', 'vendor/lang/eng.traineddata.gz']) {
    try { const r = await fetch(u(f)); const b = await r.arrayBuffer(); out.push(`${f}: HTTP ${r.status}, ${b.byteLength} bytes`); }
    catch (e) { out.push(`${f}: FETCH FAILED ${e}`); }
  }
  try {
    const r = await fetch(u('vendor/core/tesseract-core-simd-lstm.wasm'));
    await WebAssembly.compile(await r.arrayBuffer());
    out.push('wasm compile in page: OK');
  } catch (e) { out.push('wasm compile in page FAILED: ' + e); }
  for (const f of ['vendor/worker.min.js', 'vendor/core/tesseract-core-simd-lstm.wasm.js']) {
    out.push(await new Promise((resolve) => {
      let w;
      try { w = new Worker(u(f)); } catch (e) { return resolve(`new Worker(${f}) threw: ${e}`); }
      const t = setTimeout(() => { w.terminate(); resolve(`worker ${f}: started, no error`); }, 4000);
      w.onerror = (e) => { clearTimeout(t); w.terminate(); resolve(`worker ${f} ERROR: ${e.message || 'load failed'} @ ${e.filename}:${e.lineno}`); };
    }));
  }
  return out.join(' | ');
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function cropAndPrepare(dataUrl, rect, dpr) {
  const img = await loadImage(dataUrl);
  const sx = Math.round(rect.x * dpr), sy = Math.round(rect.y * dpr);
  const sw = Math.round(rect.w * dpr), sh = Math.round(rect.h * dpr);

  // Upscale small selections: Tesseract is far more accurate on larger text.
  const scale = Math.max(1, Math.min(3, 1200 / Math.max(sw, 1)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen' || msg.type !== 'ocr') return;

  (async () => {
    try {
      console.log('[ocr] request received', msg.rect, msg.dpr);
      const canvas = await cropAndPrepare(msg.dataUrl, msg.rect, msg.dpr);
      console.log('[ocr] cropped', canvas.width, canvas.height);
      let worker;
      try {
        worker = await withTimeout(getWorker(), 20000, 'Loading OCR engine timed out');
      } catch (e) {
        workerPromise = null;
        const d = await diagnose();
        console.error('[ocr] diagnostics:', d);
        throw new Error(e.message + ' || DIAG: ' + d);
      }
      console.log('[ocr] worker ready');
      const { data } = await withTimeout(worker.recognize(canvas), 60000, 'Recognition timed out');
      sendResponse({ ok: true, text: data.text.trim(), confidence: data.confidence });
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
  })();

  return true;
});
