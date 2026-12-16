import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import opentype from 'opentype.js';
import QRCode from 'qrcode';
import { zipSync, strToU8 } from 'fflate';

// ── Laser-engraving labels (SVG) ──────────────────────────────────────
//
// A 50 × 25 mm tag per equipment item or box, for engraving into
// two-tone plastic. Everything is real vector geometry so any laser
// software (LightBurn, RDWorks, Inkscape…) takes it as is:
//   • the QR code is filled squares, not an image;
//   • text is converted to outlines, so no font is needed on the laser PC;
//   • the label outline is a 0.1 mm red hairline, a separate colour so it
//     can be put on its own cut layer (or switched off).
// Units are millimetres: width="50mm" with a 0–50 viewBox.

const here = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.join(here, '..', '..', 'assets', 'fonts');

let fonts;
function loadFonts() {
  if (fonts) return fonts;
  const read = (f) => {
    const b = fs.readFileSync(path.join(FONT_DIR, f));
    return opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  };
  fonts = { bold: read('DejaVuSansCondensed-Bold.ttf'), regular: read('DejaVuSansCondensed.ttf') };
  return fonts;
}

export const LABEL = { w: 50, h: 25, radius: 2, pad: 2.5, qr: 20 };
const TEXT_X = LABEL.pad + LABEL.qr + 2;          // 24.5
const TEXT_W = LABEL.w - TEXT_X - LABEL.pad;      // 23
const CAP = 0.73;                                 // DejaVu cap height, in em

const ENGRAVE = '#000000';
const CUT = '#ff0000';

const r2 = (n) => Math.round(n * 100) / 100;
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

/** QR code as one path of filled squares (adjacent dark modules merged per row). */
export function qrPathData(text, x, y, size) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const m = size / n;
  const d = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.modules.get(r, c)) { c++; continue; }
      const start = c;
      while (c < n && qr.modules.get(r, c)) c++;
      d.push(`M${r2(x + start * m)} ${r2(y + r * m)}h${r2((c - start) * m)}v${r2(m)}h${r2(-(c - start) * m)}z`);
    }
  }
  return { d: d.join(''), modules: n, moduleMm: m };
}

const widthOf = (font, text, size) => font.getAdvanceWidth(text, size);

/**
 * Break text into at most `maxLines` lines that fit `width`, shrinking the
 * size from `size` down to `min`. At the minimum the last line is cut short
 * with an ellipsis.
 */
export function fitLines(font, text, { width, size, min, maxLines }) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { lines: [], size };
  for (let s = size; s >= min - 1e-9; s = r2(s - 0.1)) {
    const lines = [];
    let cur = '';
    let ok = true;
    for (const w of words) {
      if (widthOf(font, w, s) > width) { ok = false; break; }
      const next = cur ? `${cur} ${w}` : w;
      if (widthOf(font, next, s) <= width) cur = next;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    if (ok && lines.length <= maxLines) return { lines, size: s, fit: true };
  }
  // Still too long at the minimum size: fill the lines, then ellipsise.
  const s = min;
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (widthOf(font, next, s) <= width || !cur) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  const kept = lines.slice(0, maxLines);
  let last = kept[kept.length - 1];
  if (lines.length > maxLines || widthOf(font, last, s) > width) {
    while (last.length > 1 && widthOf(font, `${last}…`, s) > width) last = last.slice(0, -1).trimEnd();
    kept[kept.length - 1] = `${last}…`;
  }
  return { lines: kept, size: s, fit: false };
}

const textPath = (font, text, x, baseline, size) => font.getPath(text, x, baseline, size).toPathData(2);

/**
 * One label as an SVG string.
 * label: { url, title, lines: [string], footer }
 * invert: for plastic whose engraved layer comes out LIGHT (dark top,
 *   light core). Phones want a dark QR on a light ground, so the square
 *   around the code is engraved and the dark modules are left standing,
 *   with an engraved quiet zone round them.
 */
export function labelSvg({ url, title, lines = [], footer = 'SCAN TO CHECK OUT / RETURN' }, { invert = false } = {}) {
  const { bold, regular } = loadFonts();
  const { w, h, radius, pad, qr } = LABEL;
  const top = (h - qr) / 2;
  let qrSvg;
  if (invert) {
    const inset = 1.6; // engraved quiet zone inside the square
    const q = qrPathData(url, pad + inset, top + inset, qr - 2 * inset);
    // evenodd: the module squares are holes in the engraved square.
    qrSvg = `<path id="qr" fill-rule="evenodd" d="M${pad} ${top}h${qr}v${qr}h${-qr}z${q.d}"/>`;
  } else {
    qrSvg = `<path id="qr" d="${qrPathData(url, pad, top, qr).d}"/>`;
  }

  const parts = [];
  let y = pad;
  // One line if the name fits at a readable size, else up to two.
  const one = fitLines(bold, title, { width: TEXT_W, size: 3.4, min: 2.8, maxLines: 1 });
  const name = one.fit ? one : fitLines(bold, title, { width: TEXT_W, size: 3.4, min: 2.2, maxLines: 2 });
  for (const line of name.lines) {
    y += name.size * CAP;
    parts.push(textPath(bold, line, TEXT_X, y, name.size));
    y += name.size * 0.38;
  }
  y += 0.5;
  for (const t of lines.filter(Boolean).slice(0, 2)) {
    const f = fitLines(regular, t, { width: TEXT_W, size: 2.3, min: 1.8, maxLines: 1 });
    if (!f.lines.length) continue;
    y += f.size * CAP;
    if (y > h - pad - 2.6) break; // keep clear of the footer
    parts.push(textPath(regular, f.lines[0], TEXT_X, y, f.size));
    y += f.size * 0.42;
  }
  if (footer) {
    const f = fitLines(bold, footer, { width: TEXT_W, size: 1.7, min: 1.4, maxLines: 1 });
    parts.push(textPath(bold, f.lines[0], TEXT_X, h - pad, f.size));
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">`,
    `  <title>${esc(title)}</title>`,
    `  <desc>${esc(url)}</desc>`,
    `  <g id="engrave" fill="${ENGRAVE}" stroke="none">`,
    `    ${qrSvg}`,
    `    <path id="text" d="${parts.join('')}"/>`,
    '  </g>',
    `  <rect id="cut" x="0.05" y="0.05" width="${w - 0.1}" height="${h - 0.1}" rx="${radius}" ry="${radius}" fill="none" stroke="${CUT}" stroke-width="0.1"/>`,
    '</svg>',
    '',
  ].join('\n');
}

/** A safe, unique file name per label. */
export function labelFileNames(labels) {
  const seen = new Map();
  return labels.map((l) => {
    const base = String(l.fileBase || l.title || 'label')
      .normalize('NFKD').replace(/[^\w\s.-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'label';
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return `${n > 1 ? `${base}-${n}` : base}.svg`;
  });
}

/** Zip of one SVG per label. Resolves to a Buffer. */
export function labelsZip(labels, { invert = false } = {}) {
  const names = labelFileNames(labels);
  const files = {};
  labels.forEach((l, i) => { files[names[i]] = strToU8(labelSvg(l, { invert })); });
  files['README.txt'] = strToU8([
    'Equipment labels for laser engraving — 50 x 25 mm, units in mm.',
    '',
    'Black (#000000): engrave — QR code and text, already converted to outlines.',
    invert
      ? 'QR is INVERTED: the square around the code is engraved, for plastic whose engraved layer comes out light.'
      : 'QR is normal: the code\'s squares are engraved, for plastic whose engraved layer comes out dark.',
    'Red (#ff0000), 0.1 mm hairline: label outline — put it on a cut layer, or turn it off.',
    '',
    'Each QR code opens that item\'s page in Ops Schedule (sign-in required).',
    'Test-scan one engraved label before running the batch.',
    '',
  ].join('\n'));
  return Buffer.from(zipSync(files, { level: 6 }));
}
