import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAFETY_CHECKLIST, checklistState, isIncident } from './safety.js';

const sub = (key, summary, status = 'To Do', cat = 'new') => ({
  key,
  fields: { summary, status: { name: status, statusCategory: { key: cat } } },
});

test('template has the four safety steps in order', () => {
  assert.deepEqual(SAFETY_CHECKLIST, ['Make the area safe', 'Notify site lead', 'File the safety report', 'Hold affected work']);
});

test('incident detection by label, case-insensitive, raw or flat', () => {
  assert.equal(isIncident({ fields: { labels: ['Incident'] } }), true);
  assert.equal(isIncident({ labels: ['incident'] }), true);
  assert.equal(isIncident({ fields: { labels: ['pour'] } }), false);
  assert.equal(isIncident({}), false);
});

test('no subtasks: all four missing, not ready', () => {
  const s = checklistState([]);
  assert.equal(s.ready, false);
  assert.deepEqual(s.missing, SAFETY_CHECKLIST);
  assert.equal(s.createdCount, 0);
});

test('partial checklist: only missing items would be created', () => {
  const s = checklistState([sub('PBC-12', 'Make the area safe', 'Done', 'done'), sub('PBC-13', 'notify  site lead ')]);
  assert.deepEqual(s.missing, ['File the safety report', 'Hold affected work']);
  assert.equal(s.items[0].done, true);
  assert.equal(s.items[0].key, 'PBC-12');
  assert.equal(s.items[1].status, 'To Do');
  assert.equal(s.ready, false);
});

test('all four present: ready, nothing to create (idempotent re-click)', () => {
  const s = checklistState(SAFETY_CHECKLIST.map((t, i) => sub('PBC-' + (20 + i), t)));
  assert.equal(s.ready, true);
  assert.deepEqual(s.missing, []);
  assert.equal(s.createdCount, 4);
});

test('unrelated subtasks are listed separately and do not count', () => {
  const s = checklistState([sub('PBC-30', 'Call the insurer')]);
  assert.equal(s.others.length, 1);
  assert.equal(s.missing.length, 4);
});
