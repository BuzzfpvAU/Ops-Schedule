// Box check-out helpers — pure, so they are tested in test/checkout.test.js.

const norm = (s) => String(s || '').trim().toLowerCase();

/** What a job is called on the scan page: its job number, else its code. */
export const jobRef = (job) => (job ? job.job_number || job.code : '');

/**
 * Open jobs that fit what has been typed, best first: an exact job number /
 * code, then ones starting with it, then any that contain it in the number,
 * code, name or client. Empty text lists them all.
 */
export function searchJobs(jobs, text, limit = 8) {
  const q = norm(text);
  if (!q) return jobs.slice(0, limit);
  const scored = [];
  for (const j of jobs) {
    const keys = [j.job_number, j.code].map(norm).filter(Boolean);
    const words = [j.name, j.client].map(norm).filter(Boolean);
    let score = -1;
    if (keys.includes(q)) score = 0;
    else if (keys.some((k) => k.startsWith(q))) score = 1;
    else if (keys.some((k) => k.includes(q))) score = 2;
    else if (words.some((w) => w.includes(q))) score = 3;
    if (score >= 0) scored.push({ j, score });
  }
  scored.sort((a, b) => a.score - b.score || jobRef(a.j).localeCompare(jobRef(b.j)));
  return scored.slice(0, limit).map((s) => s.j);
}

/** The one open job whose number or code is exactly the text typed, if any. */
export function exactJob(jobs, text) {
  const q = norm(text);
  if (!q) return null;
  const hits = jobs.filter((j) => norm(j.job_number) === q || norm(j.code) === q);
  return hits.length === 1 ? hits[0] : null;
}

/** "Tue 16 Dec, 9:14 am" from the server's AEST "YYYY-MM-DD HH:MM:SS". */
export function fmtWhen(stamp) {
  if (!stamp) return '';
  const m = String(stamp).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return stamp;
  const [, y, mo, d, h, mi] = m.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][mo - 1];
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${dow} ${d} ${mon}, ${hh}:${String(mi).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** The estimated return date to offer: the job's planned end, else today. */
export function defaultDueDate(job, today) {
  const end = job?.planned_end;
  return end && end >= today ? end : today;
}

/** A link that opens the position in the phone's maps app. */
export const mapsUrl = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`;

/**
 * How a recorded position reads: the place name when it has been looked up,
 * else the coordinates; with the GPS accuracy, or why there is none.
 */
export function whereText({ lat, lng, accuracy, place, note }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return note ? `No location (${note})` : 'No location';
  const at = place || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  return Number.isFinite(accuracy) ? `${at} (±${Math.round(accuracy)} m)` : at;
}

/** A check-out's out / return position, in whereText's shape. */
export const sideOf = (co, side) => ({
  lat: co?.[`${side}_lat`], lng: co?.[`${side}_lng`], accuracy: co?.[`${side}_accuracy`],
  place: co?.[`${side}_place`], note: co?.[`${side}_location_note`],
});

/**
 * Open check-outs keyed by equipment id. A box check-out covers every item
 * packed in it, so each of its items maps to that check-out.
 */
export function outByItem(open) {
  const map = new Map();
  for (const co of open || []) {
    for (const i of co.items || []) if (!map.has(i.equipment_id)) map.set(i.equipment_id, co);
  }
  return map;
}

/** Who holds it, as a list tag reads: "Out · Grant R" (overdue says so). */
export const outTag = (co) => `${co.overdue ? 'Overdue' : 'Out'} · ${co.member_name || 'unknown'}`;
