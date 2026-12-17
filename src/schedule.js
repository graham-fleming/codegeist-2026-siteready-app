// Pure schedule-shift helpers for Prairie Site (Scene 2: Shift downstream dates). No Forge imports.

import { normalizeIssue } from './readiness.js';

export const SLIP_OPTIONS = [1, 2, 3, 5];
export const DEFAULT_SLIP_DAYS = 2;

export function normalizeDays(days) {
  const n = Number(days);
  return SLIP_OPTIONS.includes(n) ? n : DEFAULT_SLIP_DAYS;
}

// Add whole days to a YYYY-MM-DD date (calendar math in UTC, no time-zone drift).
export function addDays(iso, days) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(iso + 'T12:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const byKeyOrder = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

// Build "X blocks Y" adjacency from every issue's Blocks links, reading both directions so a link
// stored on only one side is still followed.
export function buildBlocksGraph(issues) {
  const graph = new Map();
  const add = (from, to) => {
    if (!from || !to || from === to) return;
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(to);
  };
  for (const issue of issues) {
    for (const l of issue.links || []) {
      if (l.type !== 'Blocks') continue;
      if (l.direction === 'outward') add(issue.key, l.key);
      else if (l.direction === 'inward') add(l.key, issue.key);
    }
  }
  return graph;
}

// Transitive downstream issues reachable via Blocks links, breadth-first, cycle-safe.
// Returns [{ key, depth }] excluding the start issue.
export function downstreamOf(startKey, issues) {
  const graph = buildBlocksGraph(issues);
  const visited = new Set([startKey]);
  const out = [];
  let frontier = [startKey];
  let depth = 0;
  while (frontier.length) {
    depth += 1;
    const next = [];
    for (const k of frontier) {
      for (const n of [...(graph.get(k) || [])].sort(byKeyOrder)) {
        if (visited.has(n)) continue;
        visited.add(n);
        out.push({ key: n, depth });
        next.push(n);
      }
    }
    frontier = next;
  }
  return out;
}

function normalizeAll(currentRaw, projectRaw) {
  const current = currentRaw.fields ? normalizeIssue(currentRaw) : currentRaw;
  const issues = projectRaw.map((i) => (i.fields ? normalizeIssue(i) : i));
  if (!issues.some((i) => i.key === current.key)) issues.push(current);
  return { current, issues };
}

// Proposed downstream due dates if the current issue slips by `days`.
export function planShift(currentRaw, projectRaw, days = DEFAULT_SLIP_DAYS) {
  const { current, issues } = normalizeAll(currentRaw, projectRaw);
  const byKey = new Map(issues.map((i) => [i.key, i]));
  const n = normalizeDays(days);
  const items = downstreamOf(current.key, issues).map(({ key, depth }) => {
    const t = byKey.get(key);
    const currentDueDate = t && t.dueDate ? t.dueDate : null;
    return {
      key,
      summary: t ? t.summary : key,
      status: t ? t.status : '',
      depth,
      currentDueDate,
      proposedDueDate: currentDueDate ? addDays(currentDueDate, n) : null,
      note: currentDueDate ? null : 'no due date',
      missing: !t,
    };
  });
  return {
    sourceKey: current.key,
    sourceSummary: current.summary,
    days: n,
    items,
    shiftable: items.filter((i) => i.proposedDueDate).length,
  };
}

// Plain-text comment logged on the source issue after a confirmed shift.
export function shiftCommentText(sourceSummary, days, changes) {
  const lines = changes.map((c) =>
    c.proposedDueDate
      ? `- ${c.summary} (${c.key}): ${c.currentDueDate} → ${c.proposedDueDate}`
      : `- ${c.summary} (${c.key}): no due date, left unchanged`
  );
  return [
    `Prairie Site: downstream dates shifted +${days} day${days === 1 ? '' : 's'} because "${sourceSummary}" slipped (confirmed in the panel).`,
    ...lines,
  ].join('\n');
}

export function textToAdf(text) {
  return {
    type: 'doc',
    version: 1,
    content: String(text)
      .split('\n')
      .map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
  };
}
