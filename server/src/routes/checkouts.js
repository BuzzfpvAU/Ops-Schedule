import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { requireAdmin } from '../middleware/auth.js';
import { findConflicts } from '../services/conflicts.js';
import {
  aestToday, dateRange, kitWindow, bookingRange, ensureBookingDay,
} from '../services/bookings.js';
import { buildKitLabelsPdf, scanUrl } from '../services/kitLabelPdf.js';

// ── Box check-out / return ────────────────────────────────────────────
//
// A box is an equipment kit with a QR label (see services/kitLabelPdf.js).
// Scanning it opens /v2/?scan=<kitId>, which asks who is taking it and for
// which job. Checking out books every item in the box on that job from
// today to the end of the job's window, so the Equipment timeline and clash
// detection see it; returning ends the check-out and drops any days after
// today that the check-out itself had booked.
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

function openCheckout(db, kitId) {
  return db.prepare(`
    SELECT * FROM kit_checkouts WHERE kit_id = ? AND returned_at = '' ORDER BY out_at DESC LIMIT 1
  `).get(kitId) || null;
}

function withJob(db, co) {
  if (!co) return co;
  const job = co.job_id
    ? db.prepare('SELECT id, code, job_number, name FROM jobs WHERE id = ?').get(co.job_id)
    : null;
  const items = db.prepare(
    'SELECT equipment_id, equipment_name FROM kit_checkout_items WHERE checkout_id = ? ORDER BY equipment_name'
  ).all(co.id);
  return { ...co, job: job || null, items };
}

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

// Jobs a box can be checked out to: active, not archived, not cancelled.
router.get('/jobs', (req, res) => {
  res.json(req.db.prepare(`${OPEN_JOBS} ORDER BY code`).all());
});

// Every box with its contents and current check-out (the admin overview).
router.get('/kits', (req, res) => {
  const db = req.db;
  const kits = db.prepare('SELECT id, name, notes FROM equipment_kits ORDER BY name').all();
  res.json(kits.map((k) => ({ ...k, items: kitItems(db, k.id), open: withJob(db, openCheckout(db, k.id)) })));
});

// One box: what the scan page shows.
router.get('/kits/:kitId', (req, res) => {
  const db = req.db;
  const kit = db.prepare('SELECT id, name, notes FROM equipment_kits WHERE id = ?').get(req.params.kitId);
  if (!kit) return res.status(404).json({ error: 'This box is not in the register (it may have been deleted)' });
  const history = db.prepare(`
    SELECT * FROM kit_checkouts WHERE kit_id = ? ORDER BY out_at DESC LIMIT 10
  `).all(kit.id);
  res.json({
    kit,
    items: kitItems(db, kit.id),
    open: withJob(db, openCheckout(db, kit.id)),
    history,
  });
});

// ── Check out ──
// Body: { kit_id, member_id, job_id?, job_text?, notes? }
router.post('/', noViewers, (req, res) => {
  const db = req.db;
  const b = req.body || {};
  const kit = db.prepare('SELECT id, name FROM equipment_kits WHERE id = ?').get(b.kit_id);
  if (!kit) return res.status(404).json({ error: 'Box not found' });

  const memberId = b.member_id || req.user.memberId;
  const member = db.prepare(
    'SELECT id, name FROM team_members WHERE id = ? AND is_equipment = 0 AND active = 1'
  ).get(memberId);
  if (!member) return res.status(400).json({ error: 'Choose who is taking the box' });

  const resolved = resolveJob(db, b);
  if (resolved.error) return res.status(400).json({ error: resolved.error });
  const { job, ref } = resolved;

  if (openCheckout(db, kit.id)) {
    return res.status(409).json({ error: 'This box is already checked out — return it first' });
  }

  const items = kitItems(db, kit.id);
  const id = uuidv4();
  const today = aestToday();
  const conflicts = [];
  let booked = null;

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO kit_checkouts (id, kit_id, kit_name, job_id, job_ref, member_id, member_name, notes, out_by_id, out_by_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, kit.id, kit.name, job?.id || '', ref, member.id, member.name,
      String(b.notes || '').trim(), req.user.memberId, req.user.name || '');

    // Book from today to the end of the job's window (or just today when the
    // job has no dates yet, or has already finished).
    const win = job ? kitWindow(db, job.id) : null;
    const to = win?.to_date && win.to_date > today ? win.to_date : today;
    if (job) booked = { from: today, to };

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
          `).run(uuidv4(), job.id, item.id, member.id, `checked out in box: ${kit.name}`);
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
  });
  tx();

  res.status(201).json({
    checkout: withJob(db, db.prepare('SELECT * FROM kit_checkouts WHERE id = ?').get(id)),
    matched_job: !!job,
    booked,
    conflicts,
    unserviceable: items.filter((i) => i.serviceable !== 1).map((i) => i.name),
  });
});

// ── Return ──
// Body: { note? }
router.post('/:id/return', noViewers, (req, res) => {
  const db = req.db;
  const co = db.prepare('SELECT * FROM kit_checkouts WHERE id = ?').get(req.params.id);
  if (!co) return res.status(404).json({ error: 'Check-out not found' });
  if (co.returned_at) return res.status(409).json({ error: 'This box has already been returned' });

  const today = aestToday();
  let released = 0;
  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE kit_checkouts
      SET returned_at = datetime('now', '+10 hours'), returned_by_id = ?, returned_by_name = ?, return_note = ?
      WHERE id = ?
    `).run(req.user.memberId, req.user.name || '', String(req.body?.note || '').trim(), co.id);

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

// ── Labels ──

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

// All boxes, or ?kit=<id>&kit=<id> for a chosen few.
router.get('/labels.pdf', requireAdmin, (req, res, next) => {
  const q = req.query.kit;
  const ids = q ? (Array.isArray(q) ? q : [q]) : null;
  sendLabels(req, res, ids).catch(next);
});

// The address a box's QR code opens — shown beside the label for testing.
router.get('/kits/:kitId/scan-url', requireAdmin, (req, res) => {
  res.json({ url: scanUrl(baseUrl(req), req.params.kitId) });
});

export default router;
