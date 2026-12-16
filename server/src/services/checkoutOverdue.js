import { notifyAdmins, notifyMember } from './notify.js';
import { aestToday } from './bookings.js';

// Gear not back by its estimated return date. The app has no scheduler, so
// this runs opportunistically on requests every signed-in screen makes (the
// notification poll and the check-out lookups), at most every few minutes.
// Each check-out alerts once: admins, and the person holding it.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (iso) => {
  const [, m, d] = String(iso).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
};

export const isOverdue = (co, today = aestToday()) =>
  !!co && !co.returned_at && !!co.due_date && co.due_date < today;

export function sweepOverdue(db, today = aestToday()) {
  const rows = db.prepare(`
    SELECT * FROM kit_checkouts
    WHERE returned_at = '' AND due_date != '' AND due_date < ? AND overdue_notified_at = ''
  `).all(today);
  const mark = db.prepare(`UPDATE kit_checkouts SET overdue_notified_at = datetime('now', '+10 hours') WHERE id = ?`);
  for (const co of rows) {
    const what = co.item_id ? co.kit_name : `box ${co.kit_name}`;
    notifyAdmins(db, {
      message: `Overdue: ${what} with ${co.member_name} (${co.job_ref}) was due back ${fmtDay(co.due_date)}`,
      jobCode: co.job_ref || null,
      excludeMemberId: co.member_id || null,
    });
    if (co.member_id) {
      notifyMember(db, {
        memberId: co.member_id,
        type: 'alert',
        message: `Overdue: ${what} was due back ${fmtDay(co.due_date)} — return it, or change its return date by scanning its label`,
        jobCode: co.job_ref || null,
      });
    }
    mark.run(co.id);
  }
  return rows.length;
}

let lastSweep = 0;
const EVERY_MS = 5 * 60 * 1000;

/** sweepOverdue, but at most every few minutes per process; never throws. */
export function maybeSweepOverdue(db) {
  const now = Date.now();
  if (now - lastSweep < EVERY_MS) return;
  lastSweep = now;
  try { sweepOverdue(db); } catch { /* an alert must never break the request */ }
}
