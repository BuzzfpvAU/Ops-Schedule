import { v4 as uuidv4 } from 'uuid';

// Booking helpers shared by the job card (routes/jobs.js) and the box
// check-out flow (routes/checkouts.js). A booking is one schedule_entries
// row per day for a member or piece of equipment on a job.

export function aestToday() {
  return new Date(Date.now() + 10 * 3600 * 1000).toISOString().slice(0, 10);
}

export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function jobRange(db, jobId) {
  return db.prepare(`
    SELECT MIN(date) AS from_date, MAX(date) AS to_date
    FROM schedule_entries WHERE job_id = ?
  `).get(jobId);
}

// The window kit is booked around: the planned dates when set, else the
// crew's rostered span. Deliberately not jobRange, which includes kit days
// — adding a second item would then inherit the first item's pads and the
// buffers would compound with every item added.
export function kitWindow(db, jobId) {
  const job = db.prepare('SELECT planned_start, planned_end FROM jobs WHERE id = ?').get(jobId);
  if (job?.planned_start && job?.planned_end && job.planned_end >= job.planned_start) {
    return { from_date: job.planned_start, to_date: job.planned_end };
  }
  const crew = db.prepare(`
    SELECT MIN(e.date) AS from_date, MAX(e.date) AS to_date
    FROM schedule_entries e JOIN team_members tm ON tm.id = e.team_member_id
    WHERE e.job_id = ? AND tm.is_equipment = 0
  `).get(jobId);
  if (crew?.from_date) return crew;
  const any = jobRange(db, jobId);
  return any?.from_date ? any : null;
}

export function bookingRange(db, jobId, equipmentId) {
  return db.prepare(`
    SELECT MIN(date) AS from_date, MAX(date) AS to_date,
           COUNT(DISTINCT date) AS days
    FROM schedule_entries WHERE job_id = ? AND team_member_id = ?
  `).get(jobId, equipmentId);
}

export function ensureBookingDay(db, jobId, equipmentId, date) {
  const exists = db.prepare(
    'SELECT id FROM schedule_entries WHERE job_id = ? AND team_member_id = ? AND date = ? LIMIT 1'
  ).get(jobId, equipmentId, date);
  if (exists) return false;
  db.prepare(`
    INSERT INTO schedule_entries (id, team_member_id, job_id, date, status)
    VALUES (?, ?, ?, ?, 'tentative')
  `).run(uuidv4(), equipmentId, jobId, date);
  return true;
}
