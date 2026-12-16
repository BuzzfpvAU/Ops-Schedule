import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchJobs, exactJob, jobRef, fmtWhen } from '../src/lib/checkout.js';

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
