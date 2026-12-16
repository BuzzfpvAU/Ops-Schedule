import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { requireAdmin } from '../middleware/auth.js';
import { findConflicts } from '../services/conflicts.js';
import {
  aestToday, addDays, dateRange, bookingRange, ensureBookingDay,
} from '../services/bookings.js';
import { lookupPlace } from '../services/geocodeSite.js';
import { isOverdue, maybeSweepOverdue } from '../services/checkoutOverdue.js';
import { buildKitLabelsPdf, scanUrl } from '../services/kitLabelPdf.js';
import { labelSvg, labelsZip } from '../services/engraveLabels.js';

// ── Equipment check-out / return by QR code ───────────────────────────
//
// Two kinds of label:
//   • a box (an equipment kit) opens /v2/?scan=<kitId>;
//   • a single item opens /v2/?item=<equipmentId>, showing its details too.
// Either asks who is taking it and for which job. Checking out books what
// is taken on that job from today to the end of the job's window, so the
// Equipment timeline and clash detection see it; returning ends the
// check-out and drops any days after today that the check-out itself had
// booked.
//
// Both kinds live in kit_checkouts: a box check-out has kit_id, an item
// check-out has item_id. kit_checkout_items lists what went out either way,
// which is how "is this item out?" is answered for items in boxes too.
//
// Each check-out carries an estimated return date (the booking runs to it,
// and gear not back by then is flagged and alerted on) and, when the phone
// shares it, the GPS position at check-out and at return. Positions also go
// on the Equipment map as a "scan" ping for every item involved.
//
// Mounted behind requireAuth. Shared viewer accounts can look but not book.

const router = Router();

const OPEN_JOBS = `
  SELECT id, code, job_number, name, client, status, planned_start, planned_end
  FROM jobs
  WHERE active = 1 AND archived = 0 AND status != 'cancelled'
`;

function baseUrl(req) {
  if (process.env.APP_URL) return process.env.APP_URL;
  const proto = req.get('x-forwarded-proto')?.split(',')[0] || req.protocol;
  return `${proto}://${req.get('host')}`;
}

export const itemUrl = (base, itemId) =>
  `${String(base).replace(/\/+$/, '')}/v2/?item=${encodeURIComponent(itemId)}`;

const noViewers = (req, res, next) => {
  if (req.user?.isViewer) return res.status(403).json({ error: 'Viewer accounts cannot check gear in or out' });
  next();
};

function kitItems(db, kitId) {
  return db.prepare(`
    SELECT tm.id, tm.name, tm.equipment_category, tm.serial_number, tm.serviceable, tm.active
    FROM equipment_kit_items eki
    JOIN team_members tm ON tm.id = eki.equipment_id
    WHERE eki.kit_id = ?
    ORDER BY tm.name
  `).all(kitId);
}

function openKitCheckout(db, kitId) {
  return db.prepare(`
    SELECT * FROM kit_checkouts WHERE kit_id = ? AND returned_at = '' ORDER BY out_at DESC LIMIT 1
  `).get(kitId) || null;
}

// The open check-out an item is part of — on its own or inside a box.
function openForItem(db, itemId) {
  return db.prepare(`
    SELECT kc.* FROM kit_checkouts kc
    JOIN kit_checkout_items ki ON ki.checkout_id = kc.id
    WHERE ki.equipment_id = ? AND kc.returned_at = ''
    ORDER BY kc.out_at DESC LIMIT 1
  `).get(itemId) || null;
}

function withJob(db, co) {
  if (!co) return co;
  const job = co.job_id
    ? db.prepare('SELECT id, code, job_number, name FROM jobs WHERE id = ?').get(co.job_id)
    : null;
  const items = db.prepare(
    'SELECT equipment_id, equipment_name FROM kit_checkout_items WHERE checkout_id = ? ORDER BY equipment_name'
  ).all(co.id);
  return { ...co, kind: co.item_id ? 'item' : 'box', overdue: isOverdue(co), job: job || null, items };
}

// { lat, lng, accuracy } from the phone, or null when it sent none or junk.
function parsePosition(p) {
  const lat = Number(p?.lat);
  const lng = Number(p?.lng);
  if (!p || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const acc = Number(p.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) && acc >= 0 ? Math.round(acc) : null };
}
const locationNote = (v) => String(v || '').trim().slice(0, 80);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function checkDueDate(due, today) {
  if (!due) return 'Enter an estimated return date';
  if (!DATE_RE.test(due) || Number.isNaN(Date.parse(due))) return 'The return date is not a valid date';
  if (due < today) return 'The return date cannot be in the past';
  if (due > addDays(today, 366)) return 'The return date is more than a year away';
  return null;
}

// Put a scan position on the map for each item, then look the place name
// up in the background and fill it in on the check-out and the pings.
function recordPosition(db, { checkoutId, side, pos, itemIds }) {
  if (!pos) return;
  const seen = new Date().toISOString();
  const ins = db.prepare(`
    INSERT INTO equipment_locations (id, team_member_id, lat, lng, accuracy, source, seen_at)
    VALUES (?, ?, ?, ?, ?, 'scan', ?)
  `);
  const pingIds = itemIds.map((itemId) => {
    const id = uuidv4();
    ins.run(id, itemId, pos.lat, pos.lng, pos.accuracy, seen);
    return id;
  });
  Promise.resolve(lookupPlace(pos.lat, pos.lng)).then((place) => {
    if (!place) return;
    db.prepare(`UPDATE kit_checkouts SET ${side}_place = ? WHERE id = ?`).run(place, checkoutId);
    const upd = db.prepare('UPDATE equipment_locations SET place = ? WHERE id = ?');
    for (const id of pingIds) upd.run(place, id);
  }).catch(() => {});
}

const outText = (co) =>
  `${co.item_id ? '' : `in box ${co.kit_name} `}with ${co.member_name} (${co.job_ref})`;

// Turn what was typed into a job. An explicit job_id (picked from the list)
// must be an open job; otherwise the text is matched to an open job's code
// or job number, ignoring case. No match is not an error: the check-out is
// logged against the text and books nothing.
function resolveJob(db, { job_id, job_text }) {
  if (job_id) {
    const job = db.prepare(`${OPEN_JOBS} AND id = ?`).get(job_id);
    if (!job) return { error: 'That job is archived, cancelled or no longer exists' };
    return { job, ref: job.job_number || job.code };
  }
  const text = String(job_text || '').trim();
  if (!text) return { error: 'Enter the job number' };
  const matches = db.prepare(`${OPEN_JOBS} AND (lower(code) = lower(?) OR lower(job_number) = lower(?))`).all(text, text);
  if (matches.length === 1) return { job: matches[0], ref: text };
  return { job: null, ref: text };
}

// ── Lookups ──

// Jobs gear can be checked out to: active, not archived, not cancelled.
router.get('/jobs', (req, res) => {
  res.json(req.db.prepare(`${OPEN_JOBS} ORDER BY code`).all());
});

// Everything out right now, boxes and items alike, overdue first.
router.get('/open', (req, res) => {
  const db = req.db;
  maybeSweepOverdue(db);
  const rows = db.prepare(`SELECT * FROM kit_checkouts WHERE returned_at = '' ORDER BY due_date, out_at`).all();
  const out = rows.map((r) => withJob(db, r));
  out.sort((a, b) => (b.overdue - a.overdue) || String(a.due_date).localeCompare(String(b.due_date)));
  res.json(out);
});

// Every box with its contents and current check-out (the admin overview).
router.get('/kits', (req, res) => {
  const db = req.db;
  maybeSweepOverdue(db);
  const kits = db.prepare('SELECT id, name, notes FROM equipment_kits ORDER BY name').all();
  res.json(kits.map((k) => ({ ...k, items: kitItems(db, k.id), open: withJob(db, openKitCheckout(db, k.id)) })));
});

// One box: what its scan page shows.
router.get('/kits/:kitId', (req, res) => {
  const db = req.db;
  maybeSweepOverdue(db);
  const kit = db.prepare('SELECT id, name, notes FROM equipment_kits WHERE id = ?').get(req.params.kitId);
  if (!kit) return res.status(404).json({ error: 'This box is not in the register (it may have been deleted)' });
  const items = kitItems(db, kit.id).map((i) => {
    const o = openForItem(db, i.id);
    return o && o.kit_id !== kit.id ? { ...i, out_elsewhere: outText(o) } : i;
  });
  const history = db.prepare(`
    SELECT * FROM kit_checkouts WHERE kit_id = ? ORDER BY out_at DESC LIMIT 10
  `).all(kit.id);
  res.json({ kit, items, open: withJob(db, openKitCheckout(db, kit.id)), history });
});

// One item: its register details plus check-out state. What its label opens.
router.get('/items/:itemId', (req, res) => {
  const db = req.db;
  maybeSweepOverdue(db);
  const item = db.prepare(`
    SELECT id, name, equipment_category, serial_number, description, contents, dimensions, weight,
           serviceable, active, dangerous_goods, un_codes, info_url, sds_url
    FROM team_members WHERE id = ? AND is_equipment = 1
  `).get(req.params.itemId);
  if (!item) return res.status(404).json({ error: 'This item is not in the equipment register' });
  const boxes = db.prepare(`
    SELECT k.id, k.name FROM equipment_kit_items eki JOIN equipment_kits k ON k.id = eki.kit_id
    WHERE eki.equipment_id = ? ORDER BY k.name
  `).all(item.id);
  const inspection = db.prepare(`
    SELECT id, number, inspected_at, inspected_by_name, defect_count, marked_unserviceable
    FROM equipment_inspections WHERE equipment_id = ? ORDER BY inspected_at DESC LIMIT 1
  `).get(item.id) || null;
  const history = db.prepare(`
    SELECT kc.* FROM kit_checkouts kc
    JOIN kit_checkout_items ki ON ki.checkout_id = kc.id
    WHERE ki.equipment_id = ? ORDER BY kc.out_at DESC LIMIT 10
  `).all(item.id);
  res.json({ item, boxes, inspection, open: withJob(db, openForItem(db, item.id)), history });
});

// ── Check out ──
// Body: { kit_id | item_id, member_id, job_id?, job_text?, due_date, notes?,
//         position?: { lat, lng, accuracy }, location_note? }
router.post('/', noViewers, (req, res) => {
  const db = req.db;
  const b = req.body || {};
  if (!!b.kit_id === !!b.item_id) return res.status(400).json({ error: 'Give either kit_id or item_id' });

  let label;      // what the record is called: the box or the item
  let items;      // what goes out
  const leftOut = [];
  if (b.kit_id) {
    const kit = db.prepare('SELECT id, name FROM equipment_kits WHERE id = ?').get(b.kit_id);
    if (!kit) return res.status(404).json({ error: 'Box not found' });
    if (openKitCheckout(db, kit.id)) {
      return res.status(409).json({ error: 'This box is already checked out — return it first' });
    }
    label = { kit_id: kit.id, item_id: '', name: kit.name };
    // An item already out on its own (or in another box) is not in this
    // box right now: leave it off rather than booking it twice.
    items = [];
    for (const i of kitItems(db, kit.id)) {
      const o = openForItem(db, i.id);
      if (o) leftOut.push({ id: i.id, name: i.name, out: outText(o) });
      else items.push(i);
    }
  } else {
    const item = db.prepare(`
      SELECT id, name, serviceable FROM team_members WHERE id = ? AND is_equipment = 1
    `).get(b.item_id);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    const o = openForItem(db, item.id);
    if (o) {
      return res.status(409).json({
        error: o.item_id
          ? 'This item is already checked out — return it first'
          : `This item is out in box ${o.kit_name} with ${o.member_name} — return the box first`,
      });
    }
    label = { kit_id: '', item_id: item.id, name: item.name };
    items = [item];
  }

  const memberId = b.member_id || req.user.memberId;
  const member = db.prepare(
    'SELECT id, name FROM team_members WHERE id = ? AND is_equipment = 0 AND active = 1'
  ).get(memberId);
  if (!member) return res.status(400).json({ error: 'Choose who is taking it' });

  const resolved = resolveJob(db, b);
  if (resolved.error) return res.status(400).json({ error: resolved.error });
  const { job, ref } = resolved;

  const today = aestToday();
  const due = String(b.due_date || '').trim();
  const dueError = checkDueDate(due, today);
  if (dueError) return res.status(400).json({ error: dueError });
  const pos = parsePosition(b.position);

  const id = uuidv4();
  const conflicts = [];
  let booked = null;

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO kit_checkouts (id, kit_id, item_id, kit_name, job_id, job_ref, member_id, member_name, notes,
        out_by_id, out_by_name, due_date, out_lat, out_lng, out_accuracy, out_location_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, label.kit_id, label.item_id, label.name, job?.id || '', ref, member.id, member.name,
      String(b.notes || '').trim(), req.user.memberId, req.user.name || '',
      due, pos?.lat ?? null, pos?.lng ?? null, pos?.accuracy ?? null, pos ? '' : locationNote(b.location_note) || 'not shared');

    // Book from today to the estimated return date.
    const to = due;
    if (job && items.length) booked = { from: today, to };

    const insItem = db.prepare(`
      INSERT INTO kit_checkout_items (checkout_id, equipment_id, equipment_name, created_assignment)
      VALUES (?, ?, ?, ?)
    `);
    for (const item of items) {
      let created = 0;
      if (job) {
        const has = db.prepare('SELECT id FROM job_equipment WHERE job_id = ? AND equipment_id = ?').get(job.id, item.id);
        if (!has) {
          db.prepare(`
            INSERT INTO job_equipment (id, job_id, equipment_id, assigned_to, notes, pad_before, pad_after)
            VALUES (?, ?, ?, ?, ?, 0, 0)
          `).run(uuidv4(), job.id, item.id, member.id,
            label.kit_id ? `checked out in box: ${label.name}` : 'checked out by QR scan');
          created = 1;
        }
        for (const d of dateRange(today, to)) ensureBookingDay(db, job.id, item.id, d);
        const r = bookingRange(db, job.id, item.id);
        for (const c of findConflicts(db, item.id, r.from_date, r.to_date, job.id)) {
          conflicts.push({ equipment_id: item.id, equipment_name: item.name, ...c });
        }
      }
      insItem.run(id, item.id, item.name, created);
    }
    recordPosition(db, { checkoutId: id, side: 'out', pos, itemIds: items.map((i) => i.id) });
  });
  tx();

  res.status(201).json({
    checkout: withJob(db, db.prepare('SELECT * FROM kit_checkouts WHERE id = ?').get(id)),
    matched_job: !!job,
    booked,
    conflicts,
    left_out: leftOut,
    unserviceable: items.filter((i) => i.serviceable !== 1).map((i) => i.name),
  });
});

// ── Return ──
// Body: { note?, position?: { lat, lng, accuracy }, location_note? }
router.post('/:id/return', noViewers, (req, res) => {
  const db = req.db;
  const co = db.prepare('SELECT * FROM kit_checkouts WHERE id = ?').get(req.params.id);
  if (!co) return res.status(404).json({ error: 'Check-out not found' });
  if (co.returned_at) return res.status(409).json({ error: 'Already returned' });

  const today = aestToday();
  const pos = parsePosition(req.body?.position);
  let released = 0;
  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE kit_checkouts
      SET returned_at = datetime('now', '+10 hours'), returned_by_id = ?, returned_by_name = ?, return_note = ?,
          return_lat = ?, return_lng = ?, return_accuracy = ?, return_location_note = ?
      WHERE id = ?
    `).run(req.user.memberId, req.user.name || '', String(req.body?.note || '').trim(),
      pos?.lat ?? null, pos?.lng ?? null, pos?.accuracy ?? null,
      pos ? '' : locationNote(req.body?.location_note) || 'not shared', co.id);
    const itemIds = db.prepare('SELECT equipment_id FROM kit_checkout_items WHERE checkout_id = ?').all(co.id)
      .map((r) => r.equipment_id);
    recordPosition(db, { checkoutId: co.id, side: 'return', pos, itemIds });

    // Free the days ahead that this check-out booked, so the gear shows as
    // available again. Today stays: it was out today.
    if (co.job_id) {
      const mine = db.prepare(
        'SELECT equipment_id FROM kit_checkout_items WHERE checkout_id = ? AND created_assignment = 1'
      ).all(co.id);
      const del = db.prepare('DELETE FROM schedule_entries WHERE job_id = ? AND team_member_id = ? AND date > ?');
      for (const m of mine) released += del.run(co.job_id, m.equipment_id, today).changes;
    }
  });
  tx();

  res.json({
    checkout: withJob(db, db.prepare('SELECT * FROM kit_checkouts WHERE id = ?').get(co.id)),
    released_days: released,
  });
});

// ── Change the estimated return date ──
// Body: { due_date }. The booking follows: days up to the new date are added,
// and days after it that the check-out itself booked are dropped. A new date
// from today on clears the overdue alert so a later miss alerts again.
router.patch('/:id/due', noViewers, (req, res) => {
  const db = req.db;
  const co = db.prepare('SELECT * FROM kit_checkouts WHERE id = ?').get(req.params.id);
  if (!co) return res.status(404).json({ error: 'Check-out not found' });
  if (co.returned_at) return res.status(409).json({ error: 'Already returned' });
  const today = aestToday();
  const due = String(req.body?.due_date || '').trim();
  const dueError = checkDueDate(due, today);
  if (dueError) return res.status(400).json({ error: dueError });

  const tx = db.transaction(() => {
    db.prepare(`UPDATE kit_checkouts SET due_date = ?, overdue_notified_at = '' WHERE id = ?`).run(due, co.id);
    if (!co.job_id) return;
    const rows = db.prepare('SELECT equipment_id, created_assignment FROM kit_checkout_items WHERE checkout_id = ?').all(co.id);
    const trim = db.prepare('DELETE FROM schedule_entries WHERE job_id = ? AND team_member_id = ? AND date > ?');
    for (const r of rows) {
      for (const d of dateRange(today, due)) ensureBookingDay(db, co.job_id, r.equipment_id, d);
      if (r.created_assignment) trim.run(co.job_id, r.equipment_id, due);
    }
  });
  tx();
  res.json({ checkout: withJob(db, db.prepare('SELECT * FROM kit_checkouts WHERE id = ?').get(co.id)) });
});

// ── Printed box labels (PDF) ──

async function sendLabels(req, res, kitIds) {
  const db = req.db;
  const rows = kitIds
    ? kitIds.map((id) => db.prepare('SELECT id, name FROM equipment_kits WHERE id = ?').get(id)).filter(Boolean)
    : db.prepare('SELECT id, name FROM equipment_kits ORDER BY name').all();
  if (kitIds && !rows.length) return res.status(404).json({ error: 'Box not found' });
  const kits = rows.map((k) => ({ ...k, items: kitItems(db, k.id) }));
  const pdf = await buildKitLabelsPdf({ kits, baseUrl: baseUrl(req) });
  const name = kits.length === 1 ? `label-${kits[0].name}` : 'box-labels';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${name.replace(/[^\w.-]+/g, '_')}.pdf"`);
  res.send(pdf);
}

const listParam = (q) => (q ? (Array.isArray(q) ? q : [q]) : []);

// All boxes, or ?kit=<id>&kit=<id> for a chosen few.
router.get('/labels.pdf', requireAdmin, (req, res, next) => {
  const ids = listParam(req.query.kit);
  sendLabels(req, res, ids.length ? ids : null).catch(next);
});

// The address a box's QR code opens — shown beside the label for testing.
router.get('/kits/:kitId/scan-url', requireAdmin, (req, res) => {
  res.json({ url: scanUrl(baseUrl(req), req.params.kitId) });
});

// ── Engraved labels (SVG) ──
// ?item=<id>… and/or ?kit=<id>…, plus &invert=1 for plastic whose engraved
// layer comes out light (see services/engraveLabels.js).

function engraveLabels(req, { kits, items }) {
  const db = req.db;
  const base = baseUrl(req);
  const out = [];
  for (const id of kits) {
    const k = db.prepare('SELECT id, name FROM equipment_kits WHERE id = ?').get(id);
    if (!k) continue;
    const n = kitItems(db, k.id).length;
    out.push({ url: scanUrl(base, k.id), title: k.name, lines: [`Box · ${n} item${n === 1 ? '' : 's'}`], fileBase: `box ${k.name}` });
  }
  for (const id of items) {
    const e = db.prepare(
      'SELECT id, name, serial_number, equipment_category FROM team_members WHERE id = ? AND is_equipment = 1'
    ).get(id);
    if (!e) continue;
    out.push({
      url: itemUrl(base, e.id),
      title: e.name,
      lines: [e.serial_number ? `S/N ${e.serial_number}` : '', e.equipment_category],
      fileBase: [e.name, e.serial_number].filter(Boolean).join(' '),
    });
  }
  return out;
}

const truthy = (v) => v === '1' || v === 'true';

// One label, for previewing on screen.
const fromQuery = (req) => ({ kits: listParam(req.query.kit), items: listParam(req.query.item) });
const fromBody = (req) => ({
  kits: (Array.isArray(req.body?.kits) ? req.body.kits : []).filter((x) => typeof x === 'string'),
  items: (Array.isArray(req.body?.items) ? req.body.items : []).filter((x) => typeof x === 'string'),
});

router.get('/engrave.svg', requireAdmin, (req, res) => {
  const [label] = engraveLabels(req, fromQuery(req));
  if (!label) return res.status(404).json({ error: 'Nothing to label' });
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(labelSvg(label, { invert: truthy(req.query.invert) }));
});

// A zip of one SVG per label. GET with ?item=&kit= for a link; POST
// { items, kits, invert } when a long selection would overflow the URL.
function sendZip(req, res, sel, invert) {
  const labels = engraveLabels(req, sel);
  if (!labels.length) return res.status(404).json({ error: 'Nothing to label' });
  const zip = labelsZip(labels, { invert });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="engraving-labels-${aestToday()}.zip"`);
  res.send(zip);
}
router.get('/engrave.zip', requireAdmin, (req, res) => sendZip(req, res, fromQuery(req), truthy(req.query.invert)));
router.post('/engrave.zip', requireAdmin, (req, res) => sendZip(req, res, fromBody(req), req.body?.invert === true));

export default router;
