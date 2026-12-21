import { OPS } from 'pdfjs-dist';

const OCR_TEXT_THRESHOLD = 200;
const MAX_OCR_DIMENSION = 2400;
const MAX_OCR_PIXELS = 5_760_000;
const IMAGE_OPERATIONS = new Set(
  Object.entries(OPS)
    .filter(([name]) => name.toLowerCase().includes('image'))
    .map(([, operation]) => operation),
);

// PDF parsing adapter is injected so extraction limits and cancellation can be tested.
function textFromItems(items) {
  const positioned = items
    .filter((item) => typeof item?.str === 'string' && item.str.length)
    .map((item, index) => ({
      text: item.str.replace(/\u0000/g, ''),
      index,
      x: Number(item.transform?.[4]),
      y: Number(item.transform?.[5]),
      width: Number(item.width),
      height: Math.abs(Number(item.height || item.transform?.[3])),
    }));

  if (!positioned.length) return '';
  if (
    positioned.some(
      (item) => !Number.isFinite(item.x) || !Number.isFinite(item.y),
    )
  )
    return positioned.map((item) => item.text).join(' ');

  positioned.sort((a, b) => b.y - a.y || a.x - b.x || a.index - b.index);
  const lines = [];
  for (const item of positioned) {
    let line = lines.at(-1);
    if (!line || Math.abs(line.y - item.y) > 3) {
      line = { y: item.y, items: [] };
      lines.push(line);
    }
    line.items.push(item);
  }

  return lines
    .map(({ items: lineItems }) => {
      let text = '';
      let previous;
      for (const item of lineItems) {
        if (previous) {
          const right =
            previous.x + (Number.isFinite(previous.width) ? previous.width : 0);
          const gap = item.x - right;
          const fontSize = Math.max(previous.height || 0, item.height || 0, 1);
          text += gap > Math.max(12, fontSize * 1.5) ? '\t' : ' ';
        }
        text += item.text;
        previous = item;
      }
      return text.trimEnd();
    })
    .join('\n');
}

function checkCancelled(signal) {
  if (signal?.aborted)
    throw new DOMException('PDF reading cancelled.', 'AbortError');
}

async function pageHasImageContent(page) {
  const operators = await page.getOperatorList();
  return operators.fnArray.some((operation) => IMAGE_OPERATIONS.has(operation));
}

async function recognizePage(page, worker, canvasFactory, signal) {
  checkCancelled(signal);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(
    2.5,
    MAX_OCR_DIMENSION / Math.max(base.width, base.height),
    Math.sqrt(MAX_OCR_PIXELS / (base.width * base.height)),
  );
  const viewport = page.getViewport({ scale });
  const canvas = canvasFactory();
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw Error('The browser could not allocate an OCR canvas.');
    await page.render({ canvasContext: context, viewport }).promise;
    checkCancelled(signal);
    const result = await worker.recognize(canvas);
    checkCancelled(signal);
    return String(result?.data?.text || '').trim();
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function extractPaperPDF(
  file,
  {
    getDocument,
    parserVersion,
    signal,
    onProgress = () => {},
    createOCRWorker,
    canvasFactory = () => document.createElement('canvas'),
  },
) {
  const check = () => checkCancelled(signal);
  check();
  if (file.size > 20 * 1024 * 1024)
    throw Error('Choose a PDF smaller than 20 MB.');
  onProgress({ stage: 'reading', page: 0, total: 0 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  check();
  if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-')
    throw Error('Choose a valid PDF.');
  const checksum = [
    ...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  ]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  check();
  const task = getDocument({
    data: bytes,
    isEvalSupported: false,
    enableXfa: false,
    cMapUrl: '/assets/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/assets/standard_fonts/',
    wasmUrl: '/assets/wasm/',
  });
  const cancel = () => {
    void task.destroy().catch(() => {});
    void terminateOCRWorker().catch(() => {});
  };
  let ocrWorker;
  let ocrWorkerTerminated = false;
  const terminateOCRWorker = async () => {
    if (!ocrWorker || ocrWorkerTerminated) return;
    ocrWorkerTerminated = true;
    await ocrWorker.terminate();
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const pdf = await task.promise;
    check();
    if (pdf.numPages > 100) throw Error('Upload at most 100 pages at a time.');
    const pages = [],
      sparse = [],
      ocrPages = [],
      ocrTextPages = [],
      emptyOcrPages = [];
    let size = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      check();
      const page = await pdf.getPage(n);
      try {
        const content = await page.getTextContent();
        check();
        let text = textFromItems(content.items);
        if (text.trim().length < OCR_TEXT_THRESHOLD) {
          const hasImage = await pageHasImageContent(page);
          check();
          if (hasImage) {
            if (!createOCRWorker)
              throw Error(
                'This PDF contains scanned pages, but local OCR is unavailable. Try again after reloading the application.',
              );
            if (!ocrWorker) {
              ocrWorker = await createOCRWorker({
                onProgress: (details = {}) =>
                  onProgress({
                    ...details,
                    stage: 'ocr',
                    page: n,
                    total: pdf.numPages,
                  }),
              });
              check();
            }
            onProgress({
              stage: 'ocr',
              page: n,
              total: pdf.numPages,
            });
            const recognized = await recognizePage(
              page,
              ocrWorker,
              canvasFactory,
              signal,
            );
            check();
            ocrPages.push(n);
            if (recognized) {
              ocrTextPages.push(n);
              text = text.trim()
                ? `${text}\n\n[OCR supplemental text]\n${recognized}`
                : recognized;
            } else {
              emptyOcrPages.push(n);
            }
          }
        }
        if (text.length > 50000)
          throw Error(
            `Page ${n} exceeds the text limit. Split the PDF; no text was silently truncated or saved.`,
          );
        size += new TextEncoder().encode(text).length;
        if (size > 500000)
          throw Error(
            'This PDF has too much extracted text. Split it into smaller papers; nothing was saved.',
          );
        pages.push({ page: n, text });
        if (text.trim().length < 40 && !ocrTextPages.includes(n))
          sparse.push(n);
        onProgress({ stage: 'extracting', page: n, total: pdf.numPages });
      } finally {
        page.cleanup();
      }
    }
    if (
      pages.every((p) => p.text.trim().length < 40) &&
      ocrTextPages.length === 0
    )
      throw Error(
        emptyOcrPages.length
          ? `OCR found no usable text on scanned pages ${emptyOcrPages.join(', ')}. Check the original PDF.`
          : 'No usable text was found. The PDF has no extractable text or recognizable image pages.',
      );
    const warnings = [
      'PDF.js preserves available glyphs and spatial order, but equation structure and multi-column reading order may still be ambiguous. Check the original PDF.',
      'Wide horizontal gaps are represented as tabs as a layout aid; table boundaries are not guaranteed.',
    ];
    if (ocrPages.length)
      warnings.push(
        `Local English OCR was applied to image-dominant pages ${ocrPages.join(', ')}. Verify equations, symbols, tables, and numerical values against the original PDF.`,
      );
    if (emptyOcrPages.length)
      warnings.push(
        `OCR returned no text for image-dominant pages ${emptyOcrPages.join(', ')}; those pages may still be incomplete.`,
      );
    if (sparse.length)
      warnings.push(
        `Little or no text on pages ${sparse.join(', ')}; these may be blank or unreadable.`,
      );
    return {
      title: file.name.replace(/\.pdf$/i, '').slice(0, 500),
      metadata: {
        origin: 'uploaded_pdf',
        filename: file.name,
        page_count: pdf.numPages,
        content_sha256: checksum,
        byte_length: file.size,
        extracted_at: new Date().toISOString(),
        parser: 'pdfjs-dist',
        parser_version: parserVersion,
        extraction: 'PDF.js text with local OCR for image-dominant pages',
        ocr: {
          engine: 'Tesseract.js',
          engine_version: '7.0.0',
          language: 'eng',
          model: '4.0.0_best_int',
          pages: ocrPages,
          processed_locally: ocrPages.length > 0,
        },
        layout:
          'Position-aware lines; wide horizontal gaps are separated with tabs.',
        extraction_warnings: warnings,
        sparse_pages: sparse,
      },
      pages,
    };
  } catch (error) {
    check();
    if (error.name === 'PasswordException')
      throw Error('This PDF is password protected. Upload an unlocked copy.');
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await terminateOCRWorker();
    await task.destroy();
  }
}
