import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

// ── Box QR labels ────────────────────────────────────────────────────
// One label per box (kit): a large QR code that opens the check-out page
// for that box, the box name, and what is in it. Labels sit on an A4 sheet
// two across and four down, with light cut lines, so a sheet can go on
// sticker paper or be cut up and laminated.

const INK = '#12263a';
const MUTE = '#5b6b7b';
const RULE = '#c7d1dc';

const COLS = 2;
const ROWS = 4;
const MARGIN = 28;
const GAP = 12;
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const LABEL_W = (PAGE_W - 2 * MARGIN - (COLS - 1) * GAP) / COLS;
const LABEL_H = (PAGE_H - 2 * MARGIN - (ROWS - 1) * GAP) / ROWS;
const QR = 128;
const MAX_ITEMS = 7;

export const scanUrl = (baseUrl, kitId) =>
  `${String(baseUrl).replace(/\/+$/, '')}/v2/?scan=${encodeURIComponent(kitId)}`;

/**
 * kits: [{ id, name, items: [{ name }] }]
 * Resolves to a PDF Buffer.
 */
export async function buildKitLabelsPdf({ kits, baseUrl }) {
  const qrs = await Promise.all(
    kits.map((k) => QRCode.toBuffer(scanUrl(baseUrl, k.id), {
      type: 'png', margin: 1, scale: 10, errorCorrectionLevel: 'M',
    }))
  );

  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    info: { Title: kits.length === 1 ? `Box label – ${kits[0].name}` : 'Box labels' },
  });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  kits.forEach((kit, i) => {
    const slot = i % (COLS * ROWS);
    if (i > 0 && slot === 0) doc.addPage();
    const col = slot % COLS;
    const row = Math.floor(slot / COLS);
    const x = MARGIN + col * (LABEL_W + GAP);
    const y = MARGIN + row * (LABEL_H + GAP);

    doc.save().lineWidth(0.6).dash(3, { space: 3 }).strokeColor(RULE)
      .roundedRect(x, y, LABEL_W, LABEL_H, 6).stroke().restore();

    const pad = 12;
    const qrY = y + (LABEL_H - QR) / 2 - 6;
    doc.image(qrs[i], x + pad, qrY, { width: QR, height: QR });
    doc.font('Helvetica').fontSize(6.5).fillColor(MUTE)
      .text('Scan to check out / return', x + pad, qrY + QR + 3, { width: QR, align: 'center' });

    const tx = x + pad + QR + 12;
    const tw = LABEL_W - (tx - x) - pad;
    doc.font('Helvetica-Bold').fontSize(14).fillColor(INK)
      .text(kit.name, tx, y + pad + 2, { width: tw, height: 52, ellipsis: true });

    const items = kit.items || [];
    let ty = doc.y + 6;
    doc.font('Helvetica-Bold').fontSize(6.5).fillColor(MUTE)
      .text(`CONTENTS · ${items.length} ITEM${items.length === 1 ? '' : 'S'}`, tx, ty, { width: tw, characterSpacing: 0.4 });
    ty = doc.y + 3;
    doc.font('Helvetica').fontSize(8).fillColor(INK);
    const shown = items.slice(0, MAX_ITEMS);
    for (const it of shown) {
      doc.text(`• ${it.name}`, tx, ty, { width: tw, lineBreak: false, ellipsis: true });
      ty += 10.5;
    }
    if (items.length > shown.length) {
      doc.fillColor(MUTE).text(`+ ${items.length - shown.length} more`, tx, ty, { width: tw, lineBreak: false });
    }
  });

  if (!kits.length) {
    doc.font('Helvetica').fontSize(12).fillColor(MUTE).text('No boxes to label.', MARGIN, MARGIN);
  }
  doc.end();
  return done;
}
