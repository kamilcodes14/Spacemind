import test from 'node:test';
import assert from 'node:assert/strict';
import { OPS } from 'pdfjs-dist';
import { extractPaperPDF } from '../../frontend/pdf-extract.js';
const text =
  'This is an observational astronomy paper with useful extracted text and units.';
const file = (data = '%PDF-test') => ({
  name: 'paper.pdf',
  size: data.length,
  arrayBuffer: async () => new TextEncoder().encode(data).buffer,
});
function parser(rows) {
  let destroyed = 0,
    cleaned = 0;
  return {
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: rows.length,
        getPage: async (n) => {
          const row = rows[n - 1];
          return {
            getTextContent: async () => ({
              items: Array.isArray(row)
                ? row
                : (row?.items ?? [{ str: row, transform: [1, 0, 0, 1, 0, 0] }]),
            }),
            getOperatorList: async () => ({
              fnArray: row?.image ? [OPS.paintImageXObject] : [],
            }),
            getViewport: ({ scale }) => ({
              width: 612 * scale,
              height: 792 * scale,
            }),
            render: () => ({ promise: Promise.resolve() }),
            cleanup: () => cleaned++,
          };
        },
      }),
      destroy: async () => {
        destroyed++;
      },
    }),
    counts: () => ({ destroyed, cleaned }),
  };
}
test('PDF identity is byte-based, sparse pages and parser provenance are recorded', async () => {
  const p = parser([text, '']);
  const progress = [];
  const a = await extractPaperPDF(file(), {
    ...p,
    parserVersion: 'test',
    onProgress: (x) => progress.push(x),
  });
  assert.equal(a.metadata.content_sha256.length, 64);
  assert.deepEqual(a.metadata.sparse_pages, [2]);
  assert.equal(a.metadata.page_count, 2);
  assert.equal(a.metadata.parser_version, 'test');
  assert.equal(progress.at(-1).page, 2);
  assert.equal(p.counts().cleaned, 2);
  assert.equal(p.counts().destroyed, 1);
  const b = await extractPaperPDF(file('%PDF-other'), {
    ...parser([text]),
    parserVersion: 'test',
  });
  assert.notEqual(a.metadata.content_sha256, b.metadata.content_sha256);
});
test('oversized pages are rejected instead of silently truncated', async () => {
  await assert.rejects(
    extractPaperPDF(file(), {
      ...parser(['a'.repeat(50001)]),
      parserVersion: 'test',
    }),
    /silently truncated/,
  );
});
test('PDF text preserves scientific glyphs and spatial column gaps', async () => {
  const items = [
    { str: 'time', transform: [1, 0, 0, 10, 10, 700], width: 25, height: 10 },
    { str: 'flux', transform: [1, 0, 0, 10, 100, 700], width: 25, height: 10 },
    {
      str: 'uncertainty',
      transform: [1, 0, 0, 10, 190, 700],
      width: 55,
      height: 10,
    },
    { str: '2.4 d', transform: [1, 0, 0, 10, 10, 680], width: 28, height: 10 },
    { str: '1.03', transform: [1, 0, 0, 10, 100, 680], width: 20, height: 10 },
    {
      str: '± 0.02',
      transform: [1, 0, 0, 10, 190, 680],
      width: 35,
      height: 10,
    },
    {
      str: 'R₁/R₂ = 2.4 × 10⁻³; Δλ = 656.3 nm',
      transform: [1, 0, 0, 10, 10, 650],
      width: 180,
      height: 10,
    },
  ];
  const result = await extractPaperPDF(file(), {
    ...parser([items]),
    parserVersion: 'test',
  });
  assert.match(result.pages[0].text, /time\tflux\tuncertainty/);
  assert.match(result.pages[0].text, /2\.4 d\t1\.03\t± 0\.02/);
  assert.match(result.pages[0].text, /R₁\/R₂ = 2\.4 × 10⁻³; Δλ = 656\.3 nm/);
  assert.match(result.metadata.layout, /tabs/);
  assert.ok(
    result.metadata.extraction_warnings.some((warning) =>
      /table boundaries/.test(warning),
    ),
  );
});
test('text PDFs retain the existing extraction path without initializing OCR', async () => {
  let ocrCreated = false;
  const result = await extractPaperPDF(file(), {
    ...parser([text]),
    parserVersion: 'test',
    createOCRWorker: async () => {
      ocrCreated = true;
      throw Error('not expected');
    },
  });
  assert.equal(result.pages[0].text, text);
  assert.deepEqual(result.metadata.ocr.pages, []);
  assert.equal(result.metadata.ocr.processed_locally, false);
  assert.equal(ocrCreated, false);
});
test('scanned pages are rasterized and OCRed locally with page provenance', async () => {
  let created = 0,
    recognized = 0,
    terminated = 0;
  const progress = [];
  const result = await extractPaperPDF(file(), {
    ...parser([{ items: [], image: true }]),
    parserVersion: 'test',
    createOCRWorker: async ({ onProgress }) => {
      created++;
      onProgress({ status: 'recognizing text', progress: 0.5 });
      return {
        recognize: async (canvas) => {
          recognized++;
          assert.ok(canvas.width <= 2400);
          assert.ok(canvas.height <= 2400);
          return { data: { text: 'A synthetic scanned astronomy spectrum.' } };
        },
        terminate: async () => {
          terminated++;
        },
      };
    },
    canvasFactory: () => ({ width: 0, height: 0, getContext: () => ({}) }),
    onProgress: (details) => progress.push(details),
  });
  assert.equal(created, 1);
  assert.equal(recognized, 1);
  assert.equal(terminated, 1);
  assert.ok(
    progress.some(
      (details) =>
        details.stage === 'ocr' &&
        details.page === 1 &&
        details.progress === 0.5,
    ),
  );
  assert.match(result.pages[0].text, /synthetic scanned astronomy spectrum/);
  assert.deepEqual(result.metadata.ocr, {
    engine: 'Tesseract.js',
    engine_version: '7.0.0',
    language: 'eng',
    model: '4.0.0_best_int',
    pages: [1],
    processed_locally: true,
  });
  assert.deepEqual(result.metadata.sparse_pages, []);
  assert.match(
    result.metadata.extraction_warnings.join(' '),
    /Verify equations, symbols, tables/,
  );
  assert.doesNotMatch(
    result.metadata.extraction_warnings.join(' '),
    /Little or no text/,
  );
});
test('mixed PDFs retain native text and record the scanned page number', async () => {
  const progress = [];
  const result = await extractPaperPDF(file(), {
    ...parser([text, { items: [], image: true }]),
    parserVersion: 'test',
    createOCRWorker: async () => ({
      recognize: async () => ({
        data: { text: 'Scanned supplemental results.' },
      }),
      terminate: async () => {},
    }),
    canvasFactory: () => ({ width: 0, height: 0, getContext: () => ({}) }),
    onProgress: (p) => progress.push(p),
  });
  assert.equal(result.pages[0].text, text);
  assert.match(result.pages[1].text, /Scanned supplemental results/);
  assert.deepEqual(result.metadata.ocr.pages, [2]);
  assert.ok(progress.some((p) => p.stage === 'ocr' && p.page === 2));
});
test('empty OCR output and malformed PDFs fail honestly', async () => {
  await assert.rejects(
    extractPaperPDF(file(), {
      ...parser([{ items: [], image: true }]),
      parserVersion: 'test',
      createOCRWorker: async () => ({
        recognize: async () => ({ data: { text: '' } }),
        terminate: async () => {},
      }),
      canvasFactory: () => ({ width: 0, height: 0, getContext: () => ({}) }),
    }),
    /OCR found no usable text/,
  );
  await assert.rejects(
    extractPaperPDF(file('not pdf'), {
      ...parser([text]),
      parserVersion: 'test',
    }),
    /valid PDF/,
  );
});
test('image pages fail explicitly if local OCR is not configured', async () => {
  await assert.rejects(
    extractPaperPDF(file(), {
      ...parser([{ items: [], image: true }]),
      parserVersion: 'test',
    }),
    /local OCR is unavailable/,
  );
});
test('cancellation terminates OCR and prevents a result from being returned', async () => {
  const c = new AbortController();
  let terminated = 0;
  await assert.rejects(
    extractPaperPDF(file(), {
      ...parser([{ items: [], image: true }]),
      parserVersion: 'test',
      signal: c.signal,
      createOCRWorker: async () => ({
        recognize: async () => {
          c.abort();
          return { data: { text: 'should not be saved' } };
        },
        terminate: async () => {
          terminated++;
        },
      }),
      canvasFactory: () => ({ width: 0, height: 0, getContext: () => ({}) }),
    }),
    { name: 'AbortError' },
  );
  assert.equal(terminated, 1);
});
test('cancellation prevents extraction results from being saved', async () => {
  const c = new AbortController();
  c.abort();
  await assert.rejects(
    extractPaperPDF(file(), { ...parser([text]), signal: c.signal }),
    { name: 'AbortError' },
  );
  const d = new AbortController();
  await assert.rejects(
    extractPaperPDF(file(), {
      ...parser([text, text]),
      signal: d.signal,
      onProgress: (p) => {
        if (p.page === 1) d.abort();
      },
    }),
    { name: 'AbortError' },
  );
});
