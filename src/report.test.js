import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, daysBetween, macroExtension, normalizeProjectKey, reportAdf, reportTitle, siteDate } from './report.js';

const st = (name, cat) => ({ name, statusCategory: { key: cat } });
const TODO = st('To Do', 'new');
const PROG = st('In Progress', 'indeterminate');
const DONE = st('Done', 'done');
const blockedBy = (key, summary, status) => ({ type: { name: 'Blocks' }, inwardIssue: { key, fields: { summary, status, labels: [] } } });
const issue = (key, summary, labels, status, duedate = null, extra = {}) => ({
  key,
  fields: { summary, labels, status, duedate, issuelinks: [], subtasks: [], issuetype: { subtask: false }, project: { key: 'PBC', name: 'Prairie Build Co.' }, ...extra },
});

// Mirrors the PBC seed: pour slipped, electrical permit missing, framing blocked.
const SEED = [
  issue('PBC-1', 'Riverbend Clinic Addition', ['job'], PROG),
  issue('PBC-2', 'Foundation', ['work-package'], DONE, '2026-12-12'),
  issue('PBC-3', 'Framing', ['work-package'], TODO, '2026-12-18', {
    issuelinks: [blockedBy('PBC-7', 'Electrical permit', TODO), blockedBy('PBC-10', 'Concrete pour', PROG)],
  }),
  issue('PBC-4', 'Electrical rough-in', ['work-package'], TODO, '2026-12-21'),
  issue('PBC-5', 'Roofing', ['work-package'], TODO, '2026-12-24'),
  issue('PBC-6', 'Building permit', ['permit'], DONE),
  issue('PBC-7', 'Electrical permit', ['permit'], TODO, '2026-12-14'),
  issue('PBC-8', 'Foundation inspection', ['inspection'], DONE),
  issue('PBC-9', 'Framing inspection', ['inspection'], TODO),
  issue('PBC-10', 'Concrete pour', ['pour'], PROG, '2026-12-15'),
  issue('PBC-11', 'Loose guardrail on west stairwell', ['incident'], TODO, null, {
    subtasks: [{ key: 'PBC-12', fields: { summary: 'Make the area safe', status: DONE } }, { key: 'PBC-13', fields: { summary: 'Notify site lead', status: TODO } }],
  }),
  issue('PBC-12', 'Make the area safe', [], DONE, null, { issuetype: { subtask: true } }),
  issue('PBC-13', 'Notify site lead', [], TODO, null, { issuetype: { subtask: true } }),
];
// 20:45 Mountain on 16 Dec is already 17 Dec in UTC.
const NOW = new Date('2026-12-17T03:45:00Z');

test('site date uses Mountain Time, not UTC', () => {
  assert.equal(siteDate(NOW), '2026-12-16');
  assert.equal(siteDate(new Date('2026-07-01T12:00:00Z')), '2026-07-01');
  assert.equal(daysBetween('2026-12-16', '2026-12-18'), 2);
  assert.equal(daysBetween('2026-12-16', '2026-12-14'), -2);
});

test('title and project key normalization', () => {
  assert.equal(reportTitle('2026-12-16', 'PBC'), 'Daily Site Report — 2026-12-16 (PBC)');
  assert.equal(normalizeProjectKey(' pbc '), 'PBC');
  assert.equal(normalizeProjectKey(''), 'PBC');
  assert.equal(normalizeProjectKey('bad key; drop'), 'PBC');
});

test('counts exclude subtasks', () => {
  const r = buildReport(SEED, { now: NOW });
  assert.deepEqual(r.counts, { total: 11, completed: 3, inProgress: 2, blocked: 3, openIncidents: 1 });
  assert.equal(r.projectName, 'Prairie Build Co.');
  assert.equal(r.jobName, 'Riverbend Clinic Addition');
  assert.equal(r.date, '2026-12-16');
});

test('framing is blocked by the missing permit and the slipped pour', () => {
  const r = buildReport(SEED, { now: NOW });
  assert.deepEqual(r.blocked.map((b) => b.key), ['PBC-3', 'PBC-4', 'PBC-5']);
  const f = r.blocked[0];
  assert.equal(f.key, 'PBC-3');
  const why = Object.fromEntries(f.blockers.map((b) => [b.key, b.why]));
  assert.equal(why['PBC-7'], 'Permit missing, overdue');
  assert.equal(why['PBC-10'], 'Pour slipped');
  // Later stages inherit open earlier-stage checks, same rule as the readiness panel.
  assert.deepEqual(r.blocked[2].blockers.map((b) => b.why), ['Permit missing, overdue', 'Inspection not passed']);
});

test('active and due soon: pour slipped first, framing flagged blocked, roofing outside window excluded', () => {
  const r = buildReport(SEED, { now: NOW });
  assert.deepEqual(r.active.map((a) => a.key), ['PBC-10', 'PBC-3', 'PBC-4']);
  assert.equal(r.active[0].note.text, 'Slipped · overdue 1 day');
  assert.equal(r.active[1].blocked, true);
  assert.equal(r.active[1].note.text, 'Due in 2 days');
});

test('incidents carry checklist progress; open checks list permit and inspection', () => {
  const r = buildReport(SEED, { now: NOW });
  assert.deepEqual(r.incidents.map((i) => [i.key, i.checklist]), [['PBC-11', { done: 1, total: 2 }]]);
  assert.deepEqual(r.openChecks.map((o) => o.key), ['PBC-7', 'PBC-9']);
});

test('all clear project yields empty sections', () => {
  const r = buildReport([issue('X-1', 'Foundation', ['work-package'], DONE, '2026-12-01')], { projectKey: 'X', now: NOW });
  assert.deepEqual(r.counts, { total: 1, completed: 1, inProgress: 0, blocked: 0, openIncidents: 0 });
  assert.equal(r.blocked.length + r.active.length + r.incidents.length + r.openChecks.length, 0);
  const doc = reportAdf(r);
  assert.ok(JSON.stringify(doc).includes('Nothing blocked'));
});

test('ADF body: valid shape, issue links, no empty text nodes, macro appended', () => {
  const r = buildReport(SEED, { now: NOW });
  const macro = macroExtension({ environmentId: 'env-1', projectKey: 'PBC' });
  const doc = reportAdf(r, { siteUrl: 'https://one-atlas-eblw.atlassian.net/', macro });
  assert.equal(doc.type, 'doc');
  assert.equal(doc.version, 1);
  const json = JSON.stringify(doc);
  assert.ok(json.includes('https://one-atlas-eblw.atlassian.net/browse/PBC-7'));
  const walk = (n) => {
    if (n.type === 'text') assert.ok(n.text.length > 0, 'empty text node');
    (n.content || []).forEach(walk);
  };
  walk(doc);
  const last = doc.content[doc.content.length - 1];
  assert.equal(last.type, 'extension');
  assert.equal(last.attrs.extensionKey, 'd550fd92-b05b-4c72-8c0d-1adad58c2f27/env-1/static/prairie-site-daily-report');
  assert.equal(last.attrs.parameters.extensionId, 'ari:cloud:ecosystem::extension/' + last.attrs.extensionKey);
  assert.deepEqual(last.attrs.parameters.guestParams, { projectKey: 'PBC' });
  assert.equal(reportAdf(r).content.some((n) => n.type === 'extension'), false);
});
