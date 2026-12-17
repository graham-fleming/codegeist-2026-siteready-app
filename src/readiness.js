// Pure readiness evaluation for Prairie Site (Scene 1). No Forge imports, so it is unit-testable with node --test.

const KIND_LABELS = [
  ['work-package', 'work-package'],
  ['permit', 'permit'],
  ['inspection', 'inspection'],
  ['pour', 'pour'],
  ['job', 'job'],
  ['incident', 'incident'],
];

const STOP_WORDS = new Set(['rough', 'roughin', 'in', 'the', 'and', 'of', 'a']);

export function kindOf(issue) {
  const labels = (issue.labels || []).map((l) => String(l).toLowerCase());
  for (const [label, kind] of KIND_LABELS) {
    if (labels.includes(label)) return kind;
  }
  return 'other';
}

export function isDone(issue) {
  if (issue.statusCategory) return issue.statusCategory === 'done';
  return String(issue.status || '').toLowerCase() === 'done';
}

function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/rough-in/g, 'roughin')
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOP_WORDS.has(t));
}

function todayIso(now) {
  return (now instanceof Date ? now : new Date()).toISOString().slice(0, 10);
}

// Normalize a Jira REST issue (with fields) into the flat shape the evaluator uses.
export function normalizeIssue(raw) {
  const f = raw.fields || {};
  const links = (f.issuelinks || []).map((l) => {
    const other = l.inwardIssue || l.outwardIssue;
    const of = (other && other.fields) || {};
    return {
      type: l.type && l.type.name,
      // inwardIssue present => the other issue "blocks" / points inward at this one
      direction: l.inwardIssue ? 'inward' : 'outward',
      key: other && other.key,
      summary: of.summary,
      status: of.status && of.status.name,
      statusCategory: of.status && of.status.statusCategory && of.status.statusCategory.key,
      labels: of.labels || [],
    };
  });
  return {
    key: raw.key,
    summary: f.summary || '',
    status: (f.status && f.status.name) || '',
    statusCategory: (f.status && f.status.statusCategory && f.status.statusCategory.key) || '',
    labels: f.labels || [],
    dueDate: f.duedate || null,
    links,
  };
}

function blockedByKeys(issue) {
  return (issue.links || [])
    .filter((l) => l.type === 'Blocks' && l.direction === 'inward')
    .map((l) => l.key);
}

function blocksKeys(issue) {
  return (issue.links || [])
    .filter((l) => l.type === 'Blocks' && l.direction === 'outward')
    .map((l) => l.key);
}

function orderPackages(packages) {
  return [...packages].sort((a, b) => {
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    if (a.dueDate && !b.dueDate) return -1;
    if (!a.dueDate && b.dueDate) return 1;
    return String(a.key).localeCompare(String(b.key), undefined, { numeric: true });
  });
}

// Which work package a permit/inspection belongs to, by name ("Foundation inspection" -> Foundation,
// "Electrical permit" -> Electrical rough-in). null = site-wide (e.g. "Building permit").
function ownerPackage(item, packages) {
  const it = tokens(item.summary);
  return packages.find((p) => tokens(p.summary).some((t) => it.includes(t))) || null;
}

function badgeFor(item, today) {
  const kind = kindOf(item);
  const done = isDone(item);
  const overdue = !done && item.dueDate && item.dueDate < today;
  if (done) {
    if (kind === 'permit') return { text: 'Approved', tone: 'success' };
    if (kind === 'inspection') return { text: 'Passed', tone: 'success' };
    return { text: 'Done', tone: 'success' };
  }
  if (kind === 'permit') return { text: overdue ? 'Missing · overdue' : 'Missing', tone: 'danger' };
  if (kind === 'inspection') return { text: 'Not passed', tone: 'danger' };
  if (kind === 'pour' && overdue) return { text: 'Slipped', tone: 'warning' };
  return { text: item.status || 'Open', tone: 'warning' };
}

function toItem(item, today, reason) {
  const done = isDone(item);
  return {
    key: item.key,
    summary: item.summary,
    kind: kindOf(item),
    status: item.status,
    dueDate: item.dueDate || null,
    done,
    blocking: !done,
    badge: badgeFor(item, today),
    reason,
  };
}

export function evaluateWorkPackage(current, projectIssues, now = new Date()) {
  const today = todayIso(now);
  const packages = orderPackages(projectIssues.filter((i) => kindOf(i) === 'work-package'));
  const idx = packages.findIndex((p) => p.key === current.key);
  const byKey = new Map(projectIssues.map((i) => [i.key, i]));
  const checks = projectIssues.filter((i) => ['permit', 'inspection'].includes(kindOf(i)));

  const items = [];
  const seen = new Set([current.key]);

  for (const c of checks) {
    const owner = ownerPackage(c, packages);
    const ownerIdx = owner ? packages.findIndex((p) => p.key === owner.key) : -1;
    let include = false;
    let reason = '';
    if (!owner) {
      include = true;
      reason = 'Site-wide';
    } else if (idx >= 0 && ownerIdx < idx) {
      include = true;
      reason = `Earlier stage: ${owner.summary}`;
    } else if (idx >= 0 && ownerIdx === idx && kindOf(c) === 'permit') {
      include = true;
      reason = `Required for ${current.summary}`;
    }
    if (include && !seen.has(c.key)) {
      seen.add(c.key);
      items.push(toItem(c, today, reason));
    }
  }

  for (const k of blockedByKeys(current)) {
    if (seen.has(k)) {
      const existing = items.find((i) => i.key === k);
      if (existing) existing.reason = 'Linked blocker';
      continue;
    }
    const linked = byKey.get(k) || (current.links || []).find((l) => l.key === k);
    if (!linked) continue;
    seen.add(k);
    items.push(toItem(linked, today, 'Linked blocker'));
  }

  // Done prerequisites first, then open ones, so the missing item stands out at the bottom.
  items.sort((a, b) => Number(b.done) - Number(a.done));
  const open = items.filter((i) => !i.done);
  const readiness = open.length ? 'blocked' : 'ready';
  const completed = isDone(current);

  return {
    view: 'work-package',
    key: current.key,
    summary: current.summary,
    status: current.status,
    dueDate: current.dueDate,
    completed,
    readiness,
    headline: completed ? 'Completed' : readiness === 'blocked' ? 'Blocked' : 'Ready',
    openCount: open.length,
    items,
    blocks: blocksKeys(current).map((k) => {
      const t = byKey.get(k);
      return { key: k, summary: t ? t.summary : k, status: t ? t.status : '' };
    }),
  };
}

function evaluateRelated(current, projectIssues, now = new Date()) {
  const today = todayIso(now);
  const packages = projectIssues.filter((i) => kindOf(i) === 'work-package');
  const affected = new Map();
  for (const k of blocksKeys(current)) {
    const t = packages.find((p) => p.key === k) || projectIssues.find((p) => p.key === k);
    affected.set(k, { key: k, summary: t ? t.summary : k, status: t ? t.status : '', relation: 'Blocks' });
  }
  // Work packages whose readiness checklist includes this item.
  for (const p of packages) {
    const r = evaluateWorkPackage(p, projectIssues, now);
    if (r.items.some((i) => i.key === current.key) && !affected.has(p.key)) {
      affected.set(p.key, { key: p.key, summary: p.summary, status: p.status, relation: 'Prerequisite for' });
    }
  }
  const kind = kindOf(current);
  return {
    view: 'related',
    key: current.key,
    summary: current.summary,
    kind,
    status: current.status,
    dueDate: current.dueDate,
    done: isDone(current),
    badge: badgeFor(current, today),
    headline: isDone(current) ? 'Cleared' : kind === 'permit' ? 'Open permit' : kind === 'pour' ? 'Open pour' : 'Open',
    affects: [...affected.values()],
  };
}

function evaluateJob(projectIssues, now = new Date()) {
  const packages = orderPackages(projectIssues.filter((i) => kindOf(i) === 'work-package'));
  const rows = packages.map((p) => {
    const r = evaluateWorkPackage(p, projectIssues, now);
    return { key: p.key, summary: p.summary, status: p.status, headline: r.headline, readiness: r.readiness, openCount: r.openCount };
  });
  const openChecks = projectIssues
    .filter((i) => ['permit', 'inspection'].includes(kindOf(i)) && !isDone(i))
    .map((i) => toItem(i, todayIso(now), ''));
  return { view: 'job', rows, openChecks };
}

export function evaluateReadiness(currentRaw, projectRaw, now = new Date()) {
  const current = currentRaw.fields ? normalizeIssue(currentRaw) : currentRaw;
  const projectIssues = projectRaw.map((i) => (i.fields ? normalizeIssue(i) : i));
  if (!projectIssues.some((i) => i.key === current.key)) projectIssues.push(current);
  const kind = kindOf(current);
  if (kind === 'work-package') return evaluateWorkPackage(current, projectIssues, now);
  if (kind === 'job') return { ...evaluateJob(projectIssues, now), key: current.key, summary: current.summary };
  if (['permit', 'inspection', 'pour'].includes(kind)) return evaluateRelated(current, projectIssues, now);
  return { view: 'other', key: current.key, summary: current.summary, kind };
}
