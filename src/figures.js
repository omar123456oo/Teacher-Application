'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');

const MAX_PAGES = 150;
const MAX_FIGURES = 80;
const PAGE_WIDTH = 1800; // pixels, so cropped screenshots stay readable
const MIN_WIDTH = 0.2; // share of the page: skips logos and icons
const MIN_HEIGHT = 0.06;

const PDFJS = path.dirname(require.resolve('pdfjs-dist/package.json'));
const asset = (name) => `${path.join(PDFJS, name)}${path.sep}`;

async function openPdf(data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    verbosity: 0,
    standardFontDataUrl: asset('standard_fonts'),
    cMapUrl: asset('cmaps'),
    cMapPacked: true,
    wasmUrl: asset('wasm'),
  });
  return { pdfjs, task, doc: await task.promise };
}

// Follows the drawing operators of a page and returns each picture's box as shares of the page.
async function pictureBoxes(page, { OPS, Util }) {
  const [x0, y0, x1, y1] = page.view;
  const [width, height] = [x1 - x0, y1 - y0];
  const { fnArray, argsArray } = await page.getOperatorList();
  const paints = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject]);
  const boxes = [];
  const stack = [];
  let matrix = [1, 0, 0, 1, 0, 0];

  fnArray.forEach((fn, i) => {
    const args = argsArray[i];
    if (fn === OPS.save) stack.push(matrix);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) matrix = stack.pop() || matrix;
    else if (fn === OPS.transform) matrix = Util.transform(matrix, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (args[0]) matrix = Util.transform(matrix, args[0]);
    } else if (paints.has(fn)) {
      const [a, b, c, d, e, f] = matrix;
      const xs = [e, e + a, e + c, e + a + c];
      const ys = [f, f + b, f + d, f + b + d];
      const left = Math.max(0, (Math.min(...xs) - x0) / width);
      const right = Math.min(1, (Math.max(...xs) - x0) / width);
      const top = Math.max(0, 1 - (Math.max(...ys) - y0) / height);
      const bottom = Math.min(1, 1 - (Math.min(...ys) - y0) / height);
      boxes.push({ x: left, y: top, w: right - left, h: bottom - top });
    }
  });
  return boxes.filter((b) => b.w >= MIN_WIDTH && b.h >= MIN_HEIGHT);
}

// The text line just below a picture is normally its caption.
async function captionBelow(page, box) {
  const [x0, y0, x1, y1] = page.view;
  const { items } = await page.getTextContent();
  const below = items
    .filter((t) => t.str?.trim())
    .map((t) => ({ text: t.str, x: (t.transform[4] - x0) / (x1 - x0), y: 1 - (t.transform[5] - y0) / (y1 - y0) }))
    .filter((t) => t.y > box.y + box.h && t.y < box.y + box.h + 0.05);
  if (!below.length) return '';
  const line = Math.min(...below.map((t) => t.y));
  return below.filter((t) => t.y - line < 0.006).sort((a, b) => a.x - b.x)
    .map((t) => t.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

async function renderCrop(page, box) {
  const viewport = page.getViewport({ scale: PAGE_WIDTH / page.getViewport({ scale: 1 }).width });
  const full = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvas: full, viewport }).promise;
  const [x, y, w, h] = [box.x * full.width, box.y * full.height, box.w * full.width, box.h * full.height];
  const crop = createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  crop.getContext('2d').drawImage(full, x, y, w, h, 0, 0, crop.width, crop.height);
  return crop.encode('webp', 90);
}

async function pdfFigures(material, render) {
  const { pdfjs, task, doc } = await openPdf(material.data);
  try {
    const found = [];
    const pages = Math.min(doc.numPages, MAX_PAGES);
    for (let n = 1; n <= pages && found.length < MAX_FIGURES; n += 1) {
      const page = await doc.getPage(n);
      for (const box of await pictureBoxes(page, pdfjs)) {
        found.push({
          file: material.name,
          page: n,
          caption: await captionBelow(page, box),
          ext: '.webp',
          bytes: render ? await renderCrop(page, box) : null,
        });
      }
      page.cleanup();
    }
    return found;
  } finally {
    await task.destroy();
  }
}

// Lists the pictures inside the materials: uploaded images, and pictures embedded in PDFs.
// With `dir`, each picture is also saved there as <id><ext>.
async function readFigures(materials, dir) {
  const found = [];
  for (const m of materials) {
    if (m.mimeType?.startsWith('image/')) {
      found.push({ file: m.name, page: 0, caption: '', ext: path.extname(m.name).toLowerCase(), bytes: m.data });
    } else if (m.mimeType === 'application/pdf') {
      try {
        found.push(...await pdfFigures(m, Boolean(dir)));
      } catch (err) {
        // A damaged or locked PDF gives no pictures, but its module still works.
        console.error(`figures of ${m.name}: ${err.message}`);
      }
    }
  }
  const figures = found.slice(0, MAX_FIGURES).map((f, i) => ({ ...f, id: `f${i + 1}` }));
  if (dir) {
    await fs.mkdir(dir, { recursive: true });
    await Promise.all(figures.map((f) => fs.writeFile(path.join(dir, f.id + f.ext), f.bytes)));
  }
  return figures.map(({ bytes, ...rest }) => rest);
}

module.exports = { readFigures };
