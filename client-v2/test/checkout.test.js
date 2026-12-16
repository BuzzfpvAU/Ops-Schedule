import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchJobs, exactJob, jobRef, fmtWhen, outByItem, outTag } from '../src/lib/checkout.js';

const jobs = [
  { id: 'a', code: 'T1', job_number: 'J1234', name: 'Woodside tank', client: 'Woodside' },
  { id: 'b', code: 'T2', job_number: 'J1300', name: 'Bridge survey', client: 'Main Roads' },
  { id: 'c', code: 'X12', job_number: '', name: 'Stockpile', client: 'J12 Mining' },
];

test('an exact job number comes first, then numbers starting with the text', () => {
  assert.deepEqual(searchJobs(jobs, 'j1').map((j) => j.id), ['a', 'b', 'c']);
  assert.deepEqual(searchJobs(jobs, 'J1234').map((j) => j.id), ['a']);
});

test('name and client are searched after numbers', () => {
  assert.deepEqual(searchJobs(jobs, 'j12').map((j) => j.id), ['a', 'c']);
  assert.deepEqual(searchJobs(jobs, 'bridge').map((j) => j.id), ['b']);
});

test('empty text lists jobs, up to the limit', () => {
  assert.equal(searchJobs(jobs, '', 2).length, 2);
});

test('exactJob matches number or code ignoring case and spaces', () => {
  assert.equal(exactJob(jobs, ' j1300 ').id, 'b');
  assert.equal(exactJob(jobs, 'x12').id, 'c');
  assert.equal(exactJob(jobs, 'J13'), null);
});

test('jobRef prefers the job number', () => {
  assert.equal(jobRef(jobs[0]), 'J1234');
  assert.equal(jobRef(jobs[2]), 'X12');
});

test('fmtWhen reads the server timestamp as written', () => {
  assert.equal(fmtWhen('2026-12-16 09:04:00'), 'Wed 16 Dec, 9:04 am');
  assert.equal(fmtWhen('2026-12-16 12:30:00'), 'Wed 16 Dec, 12:30 pm');
});

import { defaultDueDate, whereText, sideOf } from '../src/lib/checkout.js';

test('the return date defaults to the job end, or today if that has passed', () => {
  assert.equal(defaultDueDate({ planned_end: '2026-12-19' }, '2026-12-16'), '2026-12-19');
  assert.equal(defaultDueDate({ planned_end: '2026-12-10' }, '2026-12-16'), '2026-12-16');
  assert.equal(defaultDueDate(null, '2026-12-16'), '2026-12-16');
});

test('a position reads as its place, else coordinates, with accuracy', () => {
  assert.equal(whereText({ lat: -20.7311, lng: 116.8456, accuracy: 12.4, place: 'Karratha, WA' }), 'Karratha, WA (±12 m)');
  assert.equal(whereText({ lat: -20.73114, lng: 116.84567 }), '-20.7311, 116.8457');
  assert.equal(whereText({ lat: null, lng: null, note: 'permission denied' }), 'No location (permission denied)');
  assert.equal(whereText(sideOf({ return_lat: 1, return_lng: 2, return_place: 'Perth' }, 'return')), 'Perth');
});

test('outByItem maps every item in a check-out to it, and outTag names the holder', () => {
  const box = { id: 'c1', member_name: 'Grant R', overdue: false, items: [{ equipment_id: 'e1' }, { equipment_id: 'e2' }] };
  const one = { id: 'c2', member_name: 'Sam', overdue: true, items: [{ equipment_id: 'e3' }] };
  const m = outByItem([box, one]);
  assert.equal(m.get('e1'), box);
  assert.equal(m.get('e2'), box);
  assert.equal(m.get('e3'), one);
  assert.equal(m.get('e4'), undefined);
  assert.equal(outTag(box), 'Out · Grant R');
  assert.equal(outTag(one), 'Overdue · Sam');
  assert.equal(outByItem(null).size, 0);
});
