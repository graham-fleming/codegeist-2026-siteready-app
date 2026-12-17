import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReadiness, normalizeIssue } from './readiness.js';

const NOW = new Date('2026-12-16T18:00:00Z');

const link = (type, direction, key, summary, status, statusCategory, labels) => ({
  type: { name: type },
  [direction === 'inward' ? 'inwardIssue' : 'outwardIssue']: {
    key,
    fields: { summary, status: { name: status, statusCategory: { key: statusCategory } }, labels },
  },
});

const issue = (key, summary, labels, status, cat, duedate, issuelinks = []) => ({
  key,
  fields: { summary, labels, status: { name: status, statusCategory: { key: cat } }, duedate, issuelinks },
});

// Mirrors the seeded Riverbend Clinic Addition project (plan.md).
const project = () => [
  issue('PBC-1', 'Riverbend Clinic Addition', ['job'], 'In Progress', 'indeterminate', null),
  issue('PBC-2', 'Foundation', ['work-package'], 'Done', 'done', '2026-12-12'),
  issue('PBC-3', 'Framing', ['work-package'], 'To Do', 'new', '2026-12-18', [
    link('Blocks', 'inward', 'PBC-7', 'Electrical permit', 'To Do', 'new', ['permit']),
    link('Blocks', 'inward', 'PBC-10', 'Concrete pour', 'In Progress', 'indeterminate', ['pour']),
    link('Blocks', 'outward', 'PBC-5', 'Roofing', 'To Do', 'new', ['work-package']),
  ]),
  issue('PBC-4', 'Electrical rough-in', ['work-package'], 'To Do', 'new', '2026-12-21'),
  issue('PBC-5', 'Roofing', ['work-package'], 'To Do', 'new', '2026-12-24', [
    link('Blocks', 'inward', 'PBC-3', 'Framing', 'To Do', 'new', ['work-package']),
  ]),
  issue('PBC-6', 'Building permit', ['permit'], 'Done', 'done', null),
  issue('PBC-7', 'Electrical permit', ['permit'], 'To Do', 'new', '2026-12-14', [
    link('Blocks', 'outward', 'PBC-3', 'Framing', 'To Do', 'new', ['work-package']),
  ]),
  issue('PBC-8', 'Foundation inspection', ['inspection'], 'Done', 'done', null),
  issue('PBC-9', 'Framing inspection', ['inspection'], 'To Do', 'new', null),
  issue('PBC-10', 'Concrete pour', ['pour'], 'In Progress', 'indeterminate', '2026-12-15', [
    link('Blocks', 'outward', 'PBC-3', 'Framing', 'To Do', 'new', ['work-package']),
  ]),
];

const find = (p, key) => p.find((i) => i.key === key);

test('normalizeIssue flattens links and status', () => {
  const n = normalizeIssue(find(project(), 'PBC-3'));
  assert.equal(n.statusCategory, 'new');
  assert.deepEqual(
    n.links.map((l) => [l.direction, l.key]),
    [['inward', 'PBC-7'], ['inward', 'PBC-10'], ['outward', 'PBC-5']]
  );
});

test('Framing is Blocked and lists building permit, foundation inspection, electrical permit, pour', () => {
  const p = project();
  const r = evaluateReadiness(find(p, 'PBC-3'), p, NOW);
  assert.equal(r.view, 'work-package');
  assert.equal(r.headline, 'Blocked');
  assert.equal(r.readiness, 'blocked');
  const byName = Object.fromEntries(r.items.map((i) => [i.summary, i]));
  assert.equal(byName['Building permit'].badge.text, 'Approved');
  assert.equal(byName['Foundation inspection'].badge.text, 'Passed');
  assert.match(byName['Electrical permit'].badge.text, /Missing/);
  assert.equal(byName['Electrical permit'].blocking, true);
  assert.equal(byName['Concrete pour'].badge.text, 'Slipped');
  assert.equal(byName['Framing inspection'], undefined, 'own later inspection is not a prerequisite');
  assert.equal(r.openCount, 2);
  assert.deepEqual(r.blocks.map((b) => b.summary), ['Roofing']);
});

test('Foundation is Completed with prerequisites Ready', () => {
  const p = project();
  const r = evaluateReadiness(find(p, 'PBC-2'), p, NOW);
  assert.equal(r.readiness, 'ready');
  assert.equal(r.completed, true);
  assert.equal(r.headline, 'Completed');
  assert.ok(r.items.every((i) => i.done));
  assert.ok(r.items.some((i) => i.summary === 'Building permit'));
  assert.ok(!r.items.some((i) => i.summary === 'Electrical permit'));
});

test('Foundation not yet done would be Ready', () => {
  const p = project();
  find(p, 'PBC-2').fields.status = { name: 'To Do', statusCategory: { key: 'new' } };
  const r = evaluateReadiness(find(p, 'PBC-2'), p, NOW);
  assert.equal(r.headline, 'Ready');
});

test('Roofing is blocked by Framing; Electrical rough-in by its permit', () => {
  const p = project();
  const roof = evaluateReadiness(find(p, 'PBC-5'), p, NOW);
  assert.equal(roof.headline, 'Blocked');
  assert.ok(roof.items.some((i) => i.summary === 'Framing' && !i.done));
  const elec = evaluateReadiness(find(p, 'PBC-4'), p, NOW);
  assert.equal(elec.headline, 'Blocked');
  assert.ok(elec.items.some((i) => i.summary === 'Electrical permit' && !i.done));
});

test('Electrical permit shows the work package it blocks', () => {
  const p = project();
  const r = evaluateReadiness(find(p, 'PBC-7'), p, NOW);
  assert.equal(r.view, 'related');
  assert.match(r.badge.text, /Missing/);
  assert.ok(r.affects.some((a) => a.summary === 'Framing'));
});

test('Job issue lists each work package headline', () => {
  const p = project();
  const r = evaluateReadiness(find(p, 'PBC-1'), p, NOW);
  assert.equal(r.view, 'job');
  const rows = Object.fromEntries(r.rows.map((x) => [x.summary, x.headline]));
  assert.equal(rows.Foundation, 'Completed');
  assert.equal(rows.Framing, 'Blocked');
});
