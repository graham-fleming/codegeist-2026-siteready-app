// Pure helpers for the Prairie Site Rovo agent (Stage 4): input normalization and response shaping.
// No Forge imports, so it is unit-testable. Business rules stay in readiness.js, schedule.js, safety.js, report.js.
import { evaluateReadiness, isDone, kindOf, normalizeIssue } from './readiness.js';
import { DEFAULT_SLIP_DAYS, SLIP_OPTIONS, planShift } from './schedule.js';
import { SAFETY_CHECKLIST, checklistState, isIncident } from './safety.js';
import { buildReport, normalizeProjectKey } from './report.js';

export const DEFAULT_PROJECT = 'PBC';

const ISSUE_KEY = /^([A-Z][A-Z0-9_]{0,9})-(\d+)$/;

// Rovo passes the inputs the model extracted, plus (sometimes) the Atlassian context of the page being viewed.
// Accept a few spellings and fall back to the context, as the Forge action docs suggest.
function pick(payload, names) {
  const sources = [payload, payload?.inputs].filter((o) => o && typeof o === 'object');
  for (const src of sources) {
    for (const n of names) {
      const v = src[n];
      if (v !== undefined && v !== null && String(v).trim() !== '') return v;
    }
  }
  return undefined;
}

const ctxOf = (payload) => (payload && typeof payload.context === 'object' && payload.context) || {};

export function normalizeIssueKey(value) {
  const m = String(value || '').trim().toUpperCase().match(ISSUE_KEY);
  return m ? m[0] : null;
}

export function projectOfIssueKey(issueKey) {
  const m = String(issueKey || '').match(ISSUE_KEY);
  return m ? m[1] : null;
}

// -> { projectKey, issueKey, issueQuery } where issueQuery is a non-key name such as "Framing".
export function normalizeInputs(payload = {}) {
  payload = payload && typeof payload === 'object' ? payload : {};
  const ctx = ctxOf(payload);
  const rawIssue = pick(payload, ['issueKey', 'issue', 'issuekey', 'key']);
  let issueKey = normalizeIssueKey(rawIssue);
  const issueQuery = !issueKey && rawIssue !== undefined ? String(rawIssue).trim() : null;
  if (!issueKey && !issueQuery) issueKey = normalizeIssueKey(ctx.jira?.issueKey);

  const rawProject = pick(payload, ['projectKey', 'project', 'projectkey']);
  let project = rawProject !== undefined ? String(rawProject).trim() : '';
  // The model may pass "PBC-3" or a project name where a project key belongs.
  const asIssue = normalizeIssueKey(project);
  if (asIssue) project = projectOfIssueKey(asIssue);
  let projectKey = normalizeProjectKey(project, null);
  if (!projectKey && !rawProject) projectKey = normalizeProjectKey(ctx.jira?.projectKey || ctx.confluence?.spaceKey, null);
  if (!projectKey) projectKey = projectOfIssueKey(issueKey) || DEFAULT_PROJECT;
  if (issueKey && projectOfIssueKey(issueKey) !== projectKey && rawProject === undefined) projectKey = projectOfIssueKey(issueKey);
  return { projectKey, issueKey, issueQuery };
}

// days: 1, 2, 3 or 5. Accepts "+2", "2 days". Anything else -> default 2 (with adjusted=true so the answer can say so).
export function normalizeShiftDays(value) {
  if (value === undefined || value === null || String(value).trim() === '') return { days: DEFAULT_SLIP_DAYS, adjusted: false };
  const m = String(value).trim().match(/^\+?\s*(\d+)/);
  const n = m ? Number(m[1]) : NaN;
  if (SLIP_OPTIONS.includes(n)) return { days: n, adjusted: false };
  return { days: DEFAULT_SLIP_DAYS, adjusted: true, requested: String(value) };
}

const isSubtask = (i) => Boolean(i.fields?.issuetype?.subtask);
const topLevel = (issues) => issues.filter((i) => !isSubtask(i));

// Find an issue by key, or by name ("Framing", case-insensitive; exact match first, then contains).
export function findIssue(issues, { issueKey, issueQuery }) {
  const list = topLevel(issues);
  if (issueKey) return list.find((i) => i.key === issueKey) || issues.find((i) => i.key === issueKey) || null;
  if (!issueQuery) return null;
  const q = issueQuery.toLowerCase();
  return (
    list.find((i) => String(i.fields?.summary || '').toLowerCase() === q) ||
    list.find((i) => String(i.fields?.summary || '').toLowerCase().includes(q)) ||
    null
  );
}

const brief = (i) => ({ key: i.key, summary: i.summary, status: i.status || null, dueDate: i.dueDate || null });

// Site readiness for one issue (e.g. Framing) or, with no issue, the whole project.
export function readinessAnswer(issues, inputs, now = new Date()) {
  const all = topLevel(issues);
  const report = buildReport(issues, { projectKey: inputs.projectKey, now });
  const base = {
    source: 'Live Jira search of project ' + inputs.projectKey,
    projectKey: inputs.projectKey,
    asOf: report.date,
    counts: report.counts,
  };
  if (!inputs.issueKey && !inputs.issueQuery) {
    return {
      ...base,
      scope: 'project',
      blocked: report.blocked.map((b) => ({
        key: b.key,
        summary: b.summary,
        status: b.status,
        dueDate: b.dueDate,
        blockedBy: b.blockers.map((x) => ({ key: x.key, summary: x.summary, status: x.status, dueDate: x.dueDate, why: x.why })),
      })),
      openPermitsAndInspections: report.openChecks.map((o) => ({ key: o.key, summary: o.summary, why: o.why, note: o.note?.text || null })),
    };
  }
  const current = findIssue(issues, inputs);
  if (!current) {
    return { ...base, error: 'No issue ' + (inputs.issueKey || '"' + inputs.issueQuery + '"') + ' in project ' + inputs.projectKey + '.' };
  }
  const r = evaluateReadiness(current, all, now);
  const out = { ...base, scope: 'issue', issue: { key: current.key, summary: current.fields?.summary, kind: kindOf(normalizeIssue(current)) }, view: r.view };
  if (r.view === 'work-package') {
    Object.assign(out, {
      headline: r.headline,
      readiness: r.readiness,
      status: r.status,
      dueDate: r.dueDate || null,
      openBlockerCount: r.openCount,
      blockers: r.items.filter((i) => !i.done).map((i) => ({ ...brief(i), badge: i.badge?.text, reason: i.reason })),
      clearedPrerequisites: r.items.filter((i) => i.done).map((i) => ({ key: i.key, summary: i.summary, badge: i.badge?.text })),
      blocks: r.blocks,
    });
  } else if (r.view === 'job') {
    Object.assign(out, {
      workPackages: r.rows,
      openPermitsAndInspections: r.openChecks.map((i) => ({ ...brief(i), badge: i.badge?.text })),
    });
  } else if (r.view === 'related') {
    Object.assign(out, { headline: r.headline, status: r.status, dueDate: r.dueDate || null, done: r.done, badge: r.badge?.text, affects: r.affects });
  } else {
    const entry = report.blocked.find((b) => b.key === current.key);
    Object.assign(out, {
      status: current.fields?.status?.name || null,
      blockedBy: entry ? entry.blockers.map((x) => ({ key: x.key, summary: x.summary, why: x.why })) : [],
    });
  }
  return out;
}

// Every live incident-labeled issue with its 4-step safety checklist progress.
export function safetyAnswer(issues, projectKey, now = new Date()) {
  const all = topLevel(issues);
  const incidents = all.filter((i) => isIncident(i)).map((i) => {
    const state = checklistState(i.fields?.subtasks || []);
    const done = state.items.filter((s) => s.done).length;
    return {
      key: i.key,
      summary: i.fields?.summary,
      status: i.fields?.status?.name || null,
      open: !isDone(normalizeIssue(i)),
      checklistCreated: state.createdCount > 0,
      checklistComplete: state.ready,
      stepsDone: done,
      stepsTotal: SAFETY_CHECKLIST.length,
      steps: state.items.map((s) => ({ step: s.summary, subtask: s.key, status: s.exists ? s.status : 'not created', done: s.done })),
    };
  });
  const open = incidents.filter((i) => i.open);
  return {
    source: 'Live Jira search of project ' + projectKey + ' (labels = incident)',
    projectKey,
    asOf: buildReport(issues, { projectKey, now }).date,
    openIncidentCount: open.length,
    totalIncidentCount: incidents.length,
    openIncidents: open,
    closedIncidents: incidents.filter((i) => !i.open).map((i) => ({ key: i.key, summary: i.summary, status: i.status })),
    note: open.length ? undefined : 'No open safety incidents in ' + projectKey + '.',
  };
}

// Downstream due-date preview. Read-only: nothing in Jira is changed.
export function shiftPreviewAnswer(issues, inputs, shift) {
  const current = findIssue(issues, inputs);
  if (!current) {
    return { error: 'No issue ' + (inputs.issueKey || (inputs.issueQuery ? '"' + inputs.issueQuery + '"' : '(none given)')) + ' in project ' + inputs.projectKey + '. Give an issue key such as PBC-10.' };
  }
  const plan = planShift(current, topLevel(issues), shift.days);
  return {
    previewOnly: true,
    changed: false,
    note: 'Preview only. No Jira dates were changed. To apply it, open ' + current.key + ' in Jira and use Confirm shift in the Prairie Site panel.',
    sourceKey: plan.sourceKey,
    sourceSummary: plan.sourceSummary,
    days: plan.days,
    daysAdjusted: shift.adjusted ? 'Requested ' + shift.requested + ' days is not one of 1, 2, 3, 5; previewed +' + plan.days + ' days instead.' : undefined,
    downstreamCount: plan.items.length,
    downstream: plan.items.map((i) => ({
      key: i.key,
      summary: i.summary,
      status: i.status || null,
      currentDueDate: i.currentDueDate,
      proposedDueDate: i.proposedDueDate,
      note: i.note || undefined,
    })),
    summary: plan.items.length
      ? 'If ' + plan.sourceSummary + ' (' + plan.sourceKey + ') slips ' + plan.days + ' day' + (plan.days === 1 ? '' : 's') + ', ' + plan.shiftable + ' downstream due date' + (plan.shiftable === 1 ? '' : 's') + ' would move.'
      : plan.sourceSummary + ' (' + plan.sourceKey + ') has no downstream tasks linked with "blocks".',
  };
}

// Shape the shared draft result for Rovo.
export function draftAnswer(result, projectKey) {
  if (result.error) return { error: result.error, projectKey };
  return {
    projectKey,
    action: result.created ? 'created' : 'updated',
    title: result.title,
    url: result.url,
    version: result.version,
    counts: result.counts,
    liveMacroIncluded: result.withMacro,
  };
}
