import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveChoice, pickLayout } from '../src/lib/layout.js';

test('a QR visit opens the phone layout even where the device remembers full', () => {
  assert.equal(pickLayout(resolveChoice('full', 'mobile'), false), 'mobile');
  assert.equal(pickLayout(resolveChoice(null, 'mobile'), false), 'mobile');
});

test('without a QR visit the remembered choice, else detection, applies', () => {
  assert.equal(resolveChoice('full', null), 'full');
  assert.equal(resolveChoice('junk', null), 'auto');
  assert.equal(pickLayout(resolveChoice(null, null), true), 'mobile');
  assert.equal(pickLayout(resolveChoice(null, null), false), 'full');
});
