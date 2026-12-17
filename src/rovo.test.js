import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  draftAnswer,
  findIssue,
  normalizeInputs,
  normalizeShiftDays,
  readinessAnswer,
  safetyAnswer,
  shiftPreviewAnswer,
} from './rovoCore.js';

function raw(key, summary, { due = null, blocks = [], blockedBy = [], labels = [], status = 'To Do', cat = 'new', subtasks = [], subtask = false } = {}) {
  return {
    key,
    fields: {
      summary,
      labels,
      duedate: due,
      status: { name: status, statusCategory: { key: cat } },
      issuetype: { subtask },
      subtasks,
      project: { key: 'PBC', name: 'Prairie Build Co.' },
      issuelinks: [
        ...blocks.map((k) => ({ type: { name: 'Blocks' }, outwardIssue: { key: k, fields: { summary: k } } })),
        ...blockedBy.map((k) => ({ type: { name: 'Blocks' }, inwardIssue: { key: k, fields: { summary: k } } })),
      ],
    },
  };
}

const project = () => [
  raw('PBC-10', 'Concrete pour', { due: '2026-12-15', blocks: ['PBC-3'], labels: ['pour'], status: 'In Progress', cat: 'indeterminate' }),
  raw('PBC-3', 'Framing', { due: '2026-12-18', blockedBy: ['PBC-10', 'PBC-7'], blocks: ['PBC-5'], labels: ['work-package'] }),
  raw('PBC-5', 'Roofing', { due: '2026-12-24', blockedBy: ['PBC-3'], labels: ['work-package'] }),
  raw('PBC-7', 'Electrical permit', { due: '2026-12-14', blocks: ['PBC-3'], labels: ['permit'] }),
  raw('PBC-11', 'Loose guardrail on west stairwell', {
    labels: ['incident'],
    subtasks: [
      { key: 'PBC-12', fields: { summary: 'Make the area safe', status: { name: 'Done', statusCategory: { key: 'done' } } } },
      { key: 'PBC-13', fields: { summary: 'Notify site lead', status: { name: 'To Do', statusCategory: { key: 'new' } } } },
    ],
  }),
  raw('PBC-12', 'Make the area safe', { subtask: true }),
];
const now = new Date('2026-12-17T18:00:00Z');

test('normalizeInputs defaults to PBC and accepts keys, names, and context fallbacks', () => {
  assert.deepEqual(normalizeInputs({}), { projectKey: 'PBC', issueKey: null, issueQuery: null });
  assert.deepEqual(normalizeInputs(undefined), { projectKey: 'PBC', issueKey: null, issueQuery: null });
  assert.deepEqual(normalizeInputs({ issueKey: ' pbc-3 ' }), { projectKey: 'PBC', issueKey: 'PBC-3', issueQuery: null });
  assert.deepEqual(normalizeInputs({ issueKey: 'Framing' }), { projectKey: 'PBC', issueKey: null, issueQuery: 'Framing' });
  assert.deepEqual(normalizeInputs({ projectKey: 'abc' }), { projectKey: 'ABC', issueKey: null, issueQuery: null });
  // A project passed as an issue key is reduced to the project.
  assert.equal(normalizeInputs({ projectKey: 'XYZ-4' }).projectKey, 'XYZ');
  // Garbage project falls back to the issue's project, then PBC.
  assert.equal(normalizeInputs({ projectKey: 'not a key!', issueKey: 'QQ-2' }).projectKey, 'QQ');
  assert.equal(normalizeInputs({ projectKey: '???' }).projectKey, 'PBC');
  // Nested inputs and Jira view context.
  assert.equal(normalizeInputs({ inputs: { issueKey: 'PBC-5' } }).issueKey, 'PBC-5');
  assert.deepEqual(normalizeInputs({ context: { jira: { issueKey: 'PBC-10', projectKey: 'PBC' } } }), { projectKey: 'PBC', issueKey: 'PBC-10', issueQuery: null });
  // An explicit issue key wins over context; an issue in another project moves the project.
  assert.equal(normalizeInputs({ issueKey: 'ZZ-1', context: { jira: { issueKey: 'PBC-10' } } }).projectKey, 'ZZ');
});

test('normalizeShiftDays allows 1/2/3/5 and defaults otherwise', () => {
  assert.deepEqual(normalizeShiftDays(undefined), { days: 2, adjusted: false });
  assert.deepEqual(normalizeShiftDays(''), { days: 2, adjusted: false });
  assert.equal(normalizeShiftDays(5).days, 5);
  assert.equal(normalizeShiftDays('+3 days').days, 3);
  assert.deepEqual(normalizeShiftDays(4), { days: 2, adjusted: true, requested: '4' });
  assert.equal(normalizeShiftDays('soon').adjusted, true);
});

test('findIssue matches by key or name and skips subtasks', () => {
  const issues = project();
  assert.equal(findIssue(issues, { issueKey: 'PBC-3' }).key, 'PBC-3');
  assert.equal(findIssue(issues, { issueQuery: 'framing' }).key, 'PBC-3');
  assert.equal(findIssue(issues, { issueQuery: 'guardrail' }).key, 'PBC-11');
  assert.equal(findIssue(issues, { issueKey: 'PBC-99' }), null);
});

test('readinessAnswer for Framing lists its open blockers from live issues', () => {
  const a = readinessAnswer(project(), normalizeInputs({ issueKey: 'Framing' }), now);
  assert.equal(a.scope, 'issue');
  assert.equal(a.issue.key, 'PBC-3');
  assert.equal(a.readiness, 'blocked');
  const keys = a.blockers.map((b) => b.key);
  assert.ok(keys.includes('PBC-7'), JSON.stringify(a));
  assert.ok(keys.includes('PBC-10'), JSON.stringify(a));
  assert.match(a.source, /Live Jira search/);
});

test('readinessAnswer for the whole project lists blocked tasks', () => {
  const a = readinessAnswer(project(), normalizeInputs({}), now);
  assert.equal(a.scope, 'project');
  assert.ok(a.blocked.some((b) => b.key === 'PBC-3'));
  assert.ok(a.openPermitsAndInspections.some((o) => o.key === 'PBC-7'));
});

test('readinessAnswer reports an unknown issue', () => {
  const a = readinessAnswer(project(), normalizeInputs({ issueKey: 'PBC-99' }), now);
  assert.match(a.error, /No issue PBC-99/);
});

test('safetyAnswer returns incident checklist progress and ignores subtasks', () => {
  const a = safetyAnswer(project(), 'PBC', now);
  assert.equal(a.openIncidentCount, 1);
  const i = a.openIncidents[0];
  assert.equal(i.key, 'PBC-11');
  assert.equal(i.stepsTotal, 4);
  assert.equal(i.stepsDone, 1);
  assert.equal(i.checklistComplete, false);
  assert.equal(i.steps.filter((s) => s.status === 'not created').length, 2);
});

test('safetyAnswer with no incidents says so', () => {
  const a = safetyAnswer(project().filter((i) => i.key !== 'PBC-11'), 'PBC', now);
  assert.equal(a.openIncidentCount, 0);
  assert.match(a.note, /No open safety incidents/);
});

test('shiftPreviewAnswer previews downstream dates without claiming changes', () => {
  const a = shiftPreviewAnswer(project(), normalizeInputs({ issueKey: 'PBC-10' }), normalizeShiftDays(undefined));
  assert.equal(a.previewOnly, true);
  assert.equal(a.changed, false);
  assert.equal(a.days, 2);
  const by = Object.fromEntries(a.downstream.map((d) => [d.key, d]));
  assert.equal(by['PBC-3'].currentDueDate, '2026-12-18');
  assert.equal(by['PBC-3'].proposedDueDate, '2026-12-20');
  assert.equal(by['PBC-5'].proposedDueDate, '2026-12-26');
});

test('shiftPreviewAnswer handles missing issue and adjusted days', () => {
  assert.match(shiftPreviewAnswer(project(), normalizeInputs({}), normalizeShiftDays(2)).error, /Give an issue key/);
  const a = shiftPreviewAnswer(project(), normalizeInputs({ issueKey: 'PBC-10' }), normalizeShiftDays(4));
  assert.equal(a.days, 2);
  assert.match(a.daysAdjusted, /not one of/);
});

test('draftAnswer shapes success and error results', () => {
  assert.deepEqual(draftAnswer({ error: 'nope' }, 'PBC'), { error: 'nope', projectKey: 'PBC' });
  const d = draftAnswer({ created: false, title: 'T', url: 'u', version: 3, counts: { blocked: 1 }, withMacro: true }, 'PBC');
  assert.equal(d.action, 'updated');
  assert.equal(d.liveMacroIncluded, true);
});
