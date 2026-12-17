import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, buildBlocksGraph, downstreamOf, normalizeDays, planShift, shiftCommentText, textToAdf } from './schedule.js';
import { normalizeIssue } from './readiness.js';

// Raw Jira-shaped issue. blocks = keys this issue blocks (outward), blockedBy = keys that block it (inward).
function raw(key, summary, { due = null, blocks = [], blockedBy = [], labels = [] } = {}) {
  return {
    key,
    fields: {
      summary,
      labels,
      duedate: due,
      status: { name: 'To Do', statusCategory: { key: 'new' } },
      issuelinks: [
        ...blocks.map((k) => ({ type: { name: 'Blocks' }, outwardIssue: { key: k, fields: { summary: k } } })),
        ...blockedBy.map((k) => ({ type: { name: 'Blocks' }, inwardIssue: { key: k, fields: { summary: k } } })),
      ],
    },
  };
}

const project = () => [
  raw('PBC-10', 'Concrete pour', { due: '2026-12-15', blocks: ['PBC-3'], labels: ['pour'] }),
  raw('PBC-3', 'Framing', { due: '2026-12-18', blockedBy: ['PBC-10', 'PBC-7'], blocks: ['PBC-5'] }),
  raw('PBC-5', 'Roofing', { due: '2026-12-24', blockedBy: ['PBC-3'] }),
  raw('PBC-7', 'Electrical permit', { due: '2026-12-14', blocks: ['PBC-3'] }),
  raw('PBC-2', 'Foundation', { due: '2026-12-12' }),
];

test('addDays does calendar math across month and year ends', () => {
  assert.equal(addDays('2026-12-18', 2), '2026-12-20');
  assert.equal(addDays('2026-12-31', 3), '2027-01-03');
  assert.equal(addDays('2027-02-27', 2), '2027-03-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays(null, 2), null);
  assert.equal(addDays('not a date', 2), null);
});

test('normalizeDays only allows the picker options', () => {
  assert.equal(normalizeDays(5), 5);
  assert.equal(normalizeDays('3'), 3);
  assert.equal(normalizeDays(4), 2);
  assert.equal(normalizeDays(undefined), 2);
  assert.equal(normalizeDays(-1), 2);
});

test('Concrete pour -> Framing -> Roofing multi-hop, breadth-first with depth', () => {
  const plan = planShift(project()[0], project(), 2);
  assert.deepEqual(
    plan.items.map((i) => [i.key, i.summary, i.depth, i.currentDueDate, i.proposedDueDate]),
    [
      ['PBC-3', 'Framing', 1, '2026-12-18', '2026-12-20'],
      ['PBC-5', 'Roofing', 2, '2026-12-24', '2026-12-26'],
    ]
  );
  assert.equal(plan.shiftable, 2);
  assert.equal(plan.days, 2);
});

test('upstream issues are not shifted (Framing does not pull in Concrete pour)', () => {
  const plan = planShift(project()[1], project(), 1);
  assert.deepEqual(plan.items.map((i) => i.key), ['PBC-5']);
  assert.equal(plan.items[0].proposedDueDate, '2026-12-25');
});

test('issue with no downstream returns empty plan', () => {
  const plan = planShift(project()[2], project(), 2);
  assert.deepEqual(plan.items, []);
  assert.equal(plan.shiftable, 0);
});

test('cycles terminate and never include the start issue', () => {
  const p = [
    raw('A-1', 'A', { due: '2026-12-01', blocks: ['A-2'] }),
    raw('A-2', 'B', { due: '2026-12-02', blocks: ['A-3'] }),
    raw('A-3', 'C', { due: '2026-12-03', blocks: ['A-1', 'A-2'] }),
  ];
  const issues = p.map(normalizeIssue);
  const down = downstreamOf('A-1', issues);
  assert.deepEqual(down.map((d) => d.key), ['A-2', 'A-3']);
  const selfLoop = [raw('B-1', 'B', { due: '2026-12-01', blocks: ['B-1'] })].map(normalizeIssue);
  assert.deepEqual(downstreamOf('B-1', selfLoop), []);
});

test('diamond dependencies list each issue once', () => {
  const p = [
    raw('D-1', 'Start', { blocks: ['D-2', 'D-3'] }),
    raw('D-2', 'Left', { due: '2026-12-05', blocks: ['D-4'] }),
    raw('D-3', 'Right', { due: '2026-12-06', blocks: ['D-4'] }),
    raw('D-4', 'Join', { due: '2026-12-07' }),
  ].map(normalizeIssue);
  assert.deepEqual(downstreamOf('D-1', p).map((d) => d.key), ['D-2', 'D-3', 'D-4']);
});

test('links recorded only on the blocked side are still followed', () => {
  const p = [
    raw('E-1', 'Pour', { due: '2026-12-01' }), // no outward link stored here
    raw('E-2', 'Framing', { due: '2026-12-03', blockedBy: ['E-1'] }),
  ].map(normalizeIssue);
  const g = buildBlocksGraph(p);
  assert.deepEqual([...(g.get('E-1') || [])], ['E-2']);
  assert.deepEqual(downstreamOf('E-1', p).map((d) => d.key), ['E-2']);
});

test('missing due dates are noted and skipped, not crashed', () => {
  const p = [
    raw('F-1', 'Pour', { blocks: ['F-2'] }),
    raw('F-2', 'Framing', { due: null, blocks: ['F-3'] }),
    raw('F-3', 'Roofing', { due: '2026-12-24' }),
  ];
  const plan = planShift(p[0], p, 3);
  assert.equal(plan.items[0].note, 'no due date');
  assert.equal(plan.items[0].proposedDueDate, null);
  assert.equal(plan.items[1].proposedDueDate, '2026-12-27');
  assert.equal(plan.shiftable, 1);
});

test('downstream key missing from the project list is handled', () => {
  const p = [raw('G-1', 'Pour', { blocks: ['G-9'] })];
  const plan = planShift(p[0], p, 2);
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].missing, true);
  assert.equal(plan.items[0].proposedDueDate, null);
});

test('slip day options change the proposed dates', () => {
  for (const [d, framing, roofing] of [[1, '2026-12-19', '2026-12-25'], [2, '2026-12-20', '2026-12-26'], [3, '2026-12-21', '2026-12-27'], [5, '2026-12-23', '2026-12-29']]) {
    const plan = planShift(project()[0], project(), d);
    assert.deepEqual(plan.items.map((i) => i.proposedDueDate), [framing, roofing]);
  }
});

test('comment text logs old -> new dates and ADF has one paragraph per line', () => {
  const plan = planShift(project()[0], project(), 2);
  const text = shiftCommentText('Concrete pour', 2, plan.items);
  assert.match(text, /\+2 days/);
  assert.match(text, /Framing \(PBC-3\): 2026-12-18 → 2026-12-20/);
  assert.match(text, /Roofing \(PBC-5\): 2026-12-24 → 2026-12-26/);
  const adf = textToAdf(text);
  assert.equal(adf.type, 'doc');
  assert.equal(adf.content.length, 3);
});
