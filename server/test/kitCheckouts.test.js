import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { initDb } from '../src/db.js';
import checkoutRoutes from '../src/routes/checkouts.js';
import { aestToday, addDays } from '../src/services/bookings.js';

// Box check-out by QR scan: who has it, for which job, and the timeline
// booking that follows from it.

let db, server, baseUrl, dbPath;
let currentUser;
const ADMIN = { memberId: 'm1', name: 'Alex', isAdmin: true, isViewer: false };
const today = aestToday();

before(async () => {
  dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ops-test-')), 'test.db');
  process.env.DATABASE_PATH = dbPath;
  db = initDb();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.db = db; req.user = currentUser; next(); });
  app.use('/api/checkouts', checkoutRoutes);
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
  fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
});

beforeEach(() => {
  currentUser = ADMIN;
  db.exec(`DELETE FROM kit_checkout_items; DELETE FROM kit_checkouts; DELETE FROM equipment_locations; DELETE FROM equipment_kit_items;
           DELETE FROM equipment_kits; DELETE FROM schedule_entries; DELETE FROM job_equipment; DELETE FROM jobs;`);
  db.exec("DELETE FROM team_members WHERE id IN ('m1','m2','e1','e2')");
  db.prepare("INSERT INTO team_members (id, name) VALUES ('m1', 'Alex')").run();
  db.prepare("INSERT INTO team_members (id, name) VALUES ('m2', 'Sam')").run();
  db.prepare("INSERT INTO team_members (id, name, is_equipment, serviceable) VALUES ('e1', 'Scout drone', 1, 1)").run();
  db.prepare("INSERT INTO team_members (id, name, is_equipment, serviceable) VALUES ('e2', 'Batteries', 1, 1)").run();
  db.prepare("INSERT INTO equipment_kits (id, name) VALUES ('k1', 'Scout case 1')").run();
  db.prepare("INSERT INTO equipment_kit_items (id, kit_id, equipment_id) VALUES ('ki1', 'k1', 'e1'), ('ki2', 'k1', 'e2')").run();
  // Live job running from yesterday to three days out.
  db.prepare(`INSERT INTO jobs (id, code, job_number, name, planned_start, planned_end)
              VALUES ('j1', 'T1', 'J1234', 'Live job', ?, ?)`).run(addDays(today, -1), addDays(today, 3));
  db.prepare("INSERT INTO jobs (id, code, name, archived) VALUES ('j2', 'T2', 'Archived job', 1)").run();
  db.prepare("INSERT INTO jobs (id, code, name, status) VALUES ('j3', 'T3', 'Cancelled job', 'cancelled')").run();
});

const call = async (method, p, body) => {
  // Check-outs need a return date; default it to the live job's end.
  if (method === 'POST' && p === '/' && body && !('due_date' in body)) body = { ...body, due_date: addDays(today, 3) };
  const r = await fetch(`${baseUrl}/api/checkouts${p}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = r.headers.get('content-type') || '';
  return { status: r.status, type, body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};
const dates = (jobId, memberId) => db.prepare(
  'SELECT date FROM schedule_entries WHERE job_id = ? AND team_member_id = ? ORDER BY date'
).all(jobId, memberId).map(r => r.date);

test('the job list holds only active, unarchived, uncancelled jobs', async () => {
  const r = await call('GET', '/jobs');
  assert.deepEqual(r.body.map(j => j.code), ['T1']);
});

test('checking out to a job books every item from today to the end of the job', async () => {
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  assert.equal(r.status, 201);
  assert.equal(r.body.matched_job, true);
  assert.equal(r.body.checkout.member_name, 'Sam');
  assert.equal(r.body.checkout.out_by_name, 'Alex');
  const expected = [0, 1, 2, 3].map(n => addDays(today, n));
  assert.deepEqual(dates('j1', 'e1'), expected);
  assert.deepEqual(dates('j1', 'e2'), expected);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM job_equipment WHERE job_id = 'j1'").get().n, 2);
});

test('typed job number matches an open job, ignoring case', async () => {
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_text: ' j1234 ' });
  assert.equal(r.status, 201);
  assert.equal(r.body.checkout.job_id, 'j1');
  assert.equal(r.body.checkout.job_ref, 'j1234');
});

test('typed text that is not an open job is logged but books nothing', async () => {
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_text: 'T2' });
  assert.equal(r.status, 201);
  assert.equal(r.body.matched_job, false);
  assert.equal(r.body.checkout.job_id, '');
  assert.equal(r.body.checkout.job_ref, 'T2');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM schedule_entries').get().n, 0);
});

test('picking an archived job by id is refused', async () => {
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j2' });
  assert.equal(r.status, 400);
});

test('a box that is out cannot be checked out again until returned', async () => {
  await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm1', job_id: 'j1' });
  assert.equal(r.status, 409);
  const scan = await call('GET', '/kits/k1');
  assert.equal(scan.body.open.member_name, 'Sam');
  assert.equal(scan.body.open.job.code, 'T1');
  assert.equal(scan.body.items.length, 2);
});

test('returning frees the days ahead it booked, but keeps today', async () => {
  const out = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  const r = await call('POST', `/${out.body.checkout.id}/return`, { note: 'all good' });
  assert.equal(r.status, 200);
  assert.equal(r.body.checkout.return_note, 'all good');
  assert.ok(r.body.checkout.returned_at);
  assert.deepEqual(dates('j1', 'e1'), [today]);
  const scan = await call('GET', '/kits/k1');
  assert.equal(scan.body.open, null);
  assert.equal(scan.body.history.length, 1);
  assert.equal((await call('POST', `/${out.body.checkout.id}/return`, {})).status, 409);
});

test("returning leaves a planner's own booking alone", async () => {
  const window = [-1, 0, 1, 2, 3].map(n => addDays(today, n));
  db.prepare("INSERT INTO job_equipment (id, job_id, equipment_id) VALUES ('a1', 'j1', 'e1')").run();
  const ins = db.prepare("INSERT INTO schedule_entries (id, team_member_id, job_id, date) VALUES (?, 'e1', 'j1', ?)");
  window.forEach((d, i) => ins.run(`p${i}`, d));
  const out = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  await call('POST', `/${out.body.checkout.id}/return`, {});
  assert.deepEqual(dates('j1', 'e1'), window);
  assert.deepEqual(dates('j1', 'e2'), [today]);
});

test('a clash with another job is reported, not refused', async () => {
  db.prepare("INSERT INTO jobs (id, code, name) VALUES ('j4', 'T4', 'Other')").run();
  db.prepare("INSERT INTO schedule_entries (id, team_member_id, job_id, date) VALUES ('c1', 'e1', 'j4', ?)").run(addDays(today, 2));
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  assert.equal(r.status, 201);
  assert.equal(r.body.conflicts.length, 1);
  assert.equal(r.body.conflicts[0].code, 'T4');
});

test('viewer accounts cannot check out', async () => {
  currentUser = { memberId: 'm1', isAdmin: false, isViewer: true };
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  assert.equal(r.status, 403);
});

test('labels come back as a PDF whose QR opens the scan page', async () => {
  const r = await call('GET', '/labels.pdf?kit=k1');
  assert.equal(r.status, 200);
  assert.match(r.type, /application\/pdf/);
  assert.equal(r.body.subarray(0, 4).toString(), '%PDF');
  const u = await call('GET', '/kits/k1/scan-url');
  assert.match(u.body.url, /\/v2\/\?scan=k1$/);
});

// ── Single items ──

test('an item can be checked out on its own and shows its details', async () => {
  const r = await call('POST', '/', { item_id: 'e1', member_id: 'm2', job_id: 'j1' });
  assert.equal(r.status, 201);
  assert.equal(r.body.checkout.kind, 'item');
  assert.equal(r.body.checkout.kit_name, 'Scout drone');
  assert.deepEqual(dates('j1', 'e1'), [0, 1, 2, 3].map(n => addDays(today, n)));
  assert.deepEqual(dates('j1', 'e2'), []);
  const scan = await call('GET', '/items/e1');
  assert.equal(scan.body.item.name, 'Scout drone');
  assert.equal(scan.body.open.member_name, 'Sam');
  assert.deepEqual(scan.body.boxes.map(b => b.name), ['Scout case 1']);
});

test('an item out in a box cannot be checked out on its own', async () => {
  await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  const r = await call('POST', '/', { item_id: 'e1', member_id: 'm1', job_id: 'j1' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /in box Scout case 1 with Sam/);
  assert.equal((await call('GET', '/items/e1')).body.open.kind, 'box');
});

test('a box goes out without an item that is already out on its own', async () => {
  await call('POST', '/', { item_id: 'e1', member_id: 'm1', job_text: 'somewhere else' });
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.left_out.map(i => i.id), ['e1']);
  assert.deepEqual(r.body.checkout.items.map(i => i.equipment_id), ['e2']);
  assert.deepEqual(dates('j1', 'e1'), []);
});

test('returning an item frees it for the box again', async () => {
  const out = await call('POST', '/', { item_id: 'e1', member_id: 'm2', job_id: 'j1' });
  await call('POST', `/${out.body.checkout.id}/return`, {});
  assert.equal((await call('GET', '/items/e1')).body.open, null);
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1' });
  assert.deepEqual(r.body.left_out, []);
});

test('giving both a box and an item is refused', async () => {
  assert.equal((await call('POST', '/', { kit_id: 'k1', item_id: 'e1', member_id: 'm2', job_id: 'j1' })).status, 400);
});

// ── Engraving SVGs ──

test('an engraving label is an SVG in millimetres with no live text', async () => {
  db.prepare("UPDATE team_members SET serial_number = 'SC-0042' WHERE id = 'e1'").run();
  const r = await call('GET', '/engrave.svg?item=e1');
  assert.equal(r.status, 200);
  const svg = r.body.toString();
  assert.match(svg, /width="50mm" height="25mm" viewBox="0 0 50 25"/);
  assert.match(svg, /\/v2\/\?item=e1</);
  assert.doesNotMatch(svg, /<text/);
  assert.match(svg, /id="cut"[^>]*stroke="#ff0000"/);
  const inv = (await call('GET', '/engrave.svg?item=e1&invert=1')).body.toString();
  assert.match(inv, /fill-rule="evenodd"/);
});

test('the engraving zip holds one SVG per label, named after it', async () => {
  const { unzipSync } = await import('fflate');
  db.prepare("UPDATE team_members SET serial_number = 'SC-0042' WHERE id = 'e1'").run();
  const r = await call('POST', '/engrave.zip', { items: ['e1', 'e2', 'nope'], kits: ['k1'] });
  assert.equal(r.status, 200);
  const names = Object.keys(unzipSync(new Uint8Array(r.body))).sort();
  assert.deepEqual(names, ['Batteries.svg', 'README.txt', 'Scout-drone-SC-0042.svg', 'box-Scout-case-1.svg']);
});

// ── GPS and return dates ──

test('the GPS position is kept on the check-out and put on the map with its place name', async () => {
  const { setReverseGeocoder } = await import('../src/services/geocodeSite.js');
  setReverseGeocoder(async () => 'Karratha, Western Australia');
  try {
    const r = await call('POST', '/', {
      kit_id: 'k1', member_id: 'm2', job_id: 'j1', position: { lat: -20.73, lng: 116.85, accuracy: 12.4 },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.checkout.out_lat, -20.73);
    assert.equal(r.body.checkout.out_accuracy, 12);
    await new Promise(resolve => setTimeout(resolve, 20));
    const co = db.prepare('SELECT out_place FROM kit_checkouts WHERE id = ?').get(r.body.checkout.id);
    assert.equal(co.out_place, 'Karratha, Western Australia');
    const pings = db.prepare("SELECT team_member_id, source, place FROM equipment_locations ORDER BY team_member_id").all();
    assert.deepEqual(pings.map(p => [p.team_member_id, p.source, p.place]),
      [['e1', 'scan', 'Karratha, Western Australia'], ['e2', 'scan', 'Karratha, Western Australia']]);

    const back = await call('POST', `/${r.body.checkout.id}/return`, { position: { lat: -31.95, lng: 115.86 } });
    assert.equal(back.body.checkout.return_lat, -31.95);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM equipment_locations').get().n, 4);
  } finally {
    setReverseGeocoder(null);
    db.exec('DELETE FROM equipment_locations');
  }
});

test('without a position the check-out still goes through and says why', async () => {
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', location_note: 'permission denied' });
  assert.equal(r.status, 201);
  assert.equal(r.body.checkout.out_lat, null);
  assert.equal(r.body.checkout.out_location_note, 'permission denied');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM equipment_locations').get().n, 0);
});

test('a return date is required and cannot be in the past', async () => {
  assert.equal((await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', due_date: '' })).status, 400);
  assert.equal((await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', due_date: addDays(today, -1) })).status, 400);
  assert.equal((await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', due_date: 'soon' })).status, 400);
});

test('the booking runs from today to the return date, not the job end', async () => {
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', due_date: addDays(today, 6) });
  assert.equal(r.body.booked.to, addDays(today, 6));
  assert.deepEqual(dates('j1', 'e1'), [0, 1, 2, 3, 4, 5, 6].map(n => addDays(today, n)));
});

test('overdue gear is flagged and alerts admins and the holder once', async () => {
  const { sweepOverdue } = await import('../src/services/checkoutOverdue.js');
  db.exec('DELETE FROM notifications');
  db.prepare("UPDATE team_members SET is_admin = 1, active = 1 WHERE id = 'm1'").run();
  const r = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', due_date: today });
  // Tomorrow it is a day late.
  assert.equal(sweepOverdue(db, addDays(today, 1)), 1);
  assert.equal(sweepOverdue(db, addDays(today, 2)), 0);
  const notes = db.prepare('SELECT team_member_id, message FROM notifications ORDER BY team_member_id').all();
  assert.deepEqual(notes.map(n => n.team_member_id), ['m1', 'm2']);
  assert.match(notes[0].message, /^Overdue: box Scout case 1 with Sam \(J1234\)/);
  db.prepare('UPDATE kit_checkouts SET due_date = ? WHERE id = ?').run(addDays(today, -1), r.body.checkout.id);
  assert.equal((await call('GET', '/kits/k1')).body.open.overdue, true);
});

test('changing the return date moves the booking and re-arms the alert', async () => {
  const out = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', due_date: addDays(today, 3) });
  db.prepare("UPDATE kit_checkouts SET overdue_notified_at = 'x' WHERE id = ?").run(out.body.checkout.id);
  const later = await call('PATCH', `/${out.body.checkout.id}/due`, { due_date: addDays(today, 5) });
  assert.equal(later.status, 200);
  assert.equal(later.body.checkout.due_date, addDays(today, 5));
  assert.equal(later.body.checkout.overdue_notified_at, '');
  assert.equal(dates('j1', 'e1').at(-1), addDays(today, 5));
  await call('PATCH', `/${out.body.checkout.id}/due`, { due_date: addDays(today, 1) });
  assert.deepEqual(dates('j1', 'e1'), [today, addDays(today, 1)]);
});

test('the open list holds boxes and items, overdue first', async () => {
  const box = await call('POST', '/', { kit_id: 'k1', member_id: 'm2', job_id: 'j1', due_date: addDays(today, 2) });
  db.prepare("INSERT INTO team_members (id, name, is_equipment, serviceable) VALUES ('e9', 'Spare tablet', 1, 1)").run();
  const item = await call('POST', '/', { item_id: 'e9', member_id: 'm1', job_text: 'office', due_date: today });
  db.prepare('UPDATE kit_checkouts SET due_date = ? WHERE id = ?').run(addDays(today, -1), item.body.checkout.id);
  const r = await call('GET', '/open');
  assert.deepEqual(r.body.map(c => [c.kit_name, c.kind, c.overdue]), [['Spare tablet', 'item', true], ['Scout case 1', 'box', false]]);
  assert.equal(box.status, 201);
  db.exec("DELETE FROM team_members WHERE id = 'e9'");
});
