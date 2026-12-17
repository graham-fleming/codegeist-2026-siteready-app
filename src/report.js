// Pure Daily Site Report builder for Prairie Site (Scene 3). No Forge imports, so it is unit-testable
// and reusable by the Confluence seed script.
import { evaluateWorkPackage, isDone, kindOf, normalizeIssue } from './readiness.js';

export const REPORT_TIME_ZONE = 'America/Edmonton';
export const DUE_SOON_DAYS = 7;
export const MACRO_KEY = 'prairie-site-daily-report';
export const APP_UUID = 'd550fd92-b05b-4c72-8c0d-1adad58c2f27';

// Calendar date (YYYY-MM-DD) on the job site, not UTC: an evening report in Calgary stays on today's date.
export function siteDate(now = new Date(), timeZone = REPORT_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return get('year') + '-' + get('month') + '-' + get('day');
}

export function siteTime(now = new Date(), timeZone = REPORT_TIME_ZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
}

export function daysBetween(fromIso, toIso) {
  const [a, b] = [fromIso, toIso].map((s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86400000);
}

export function normalizeProjectKey(key, fallback = 'PBC') {
  const k = String(key || '').trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]{0,9}$/.test(k) ? k : fallback;
}

export function reportTitle(date, projectKey) {
  return 'Daily Site Report — ' + date + ' (' + projectKey + ')';
}

function flatten(raw) {
  if (!raw.fields) return { subtask: false, subtasks: [], ...raw };
  const f = raw.fields;
  return {
    ...normalizeIssue(raw),
    subtask: Boolean(f.issuetype && f.issuetype.subtask),
    subtasks: (f.subtasks || []).map((s) => ({
      key: s.key,
      summary: s.fields && s.fields.summary,
      done: Boolean(s.fields && s.fields.status && s.fields.status.statusCategory && s.fields.status.statusCategory.key === 'done'),
    })),
    projectName: f.project && f.project.name,
  };
}

const inProgress = (i) => !isDone(i) && (i.statusCategory === 'indeterminate' || /progress/i.test(i.status || ''));

function dueNote(dueDate, today) {
  if (!dueDate) return null;
  const d = daysBetween(today, dueDate);
  if (d < 0) return { text: 'Overdue ' + -d + ' day' + (d === -1 ? '' : 's'), tone: 'danger' };
  if (d === 0) return { text: 'Due today', tone: 'warning' };
  return { text: 'Due in ' + d + ' day' + (d === 1 ? '' : 's'), tone: d <= 2 ? 'warning' : 'neutral' };
}

function blockerFor(b, today) {
  const kind = kindOf(b);
  const overdue = b.dueDate && b.dueDate < today;
  let why = b.status || 'Open';
  if (kind === 'permit') why = overdue ? 'Permit missing, overdue' : 'Permit missing';
  else if (kind === 'inspection') why = 'Inspection not passed';
  else if (kind === 'pour' && overdue) why = 'Pour slipped';
  return { key: b.key, summary: b.summary, kind, status: b.status, dueDate: b.dueDate || null, why };
}

// rawIssues: Jira search results (with fields) or already-flat issues. Subtasks are excluded from counts.
export function buildReport(rawIssues, { projectKey = 'PBC', projectName, now = new Date() } = {}) {
  const today = siteDate(now);
  const all = rawIssues.map(flatten);
  const issues = all.filter((i) => !i.subtask);
  const byKey = new Map(all.map((i) => [i.key, i]));

  const blocked = [];
  for (const i of issues) {
    if (isDone(i) || kindOf(i) === 'job') continue;
    const blockers = new Map();
    for (const l of i.links || []) {
      if (l.type !== 'Blocks' || l.direction !== 'inward' || !l.key) continue;
      const other = byKey.get(l.key) || l;
      if (!isDone(other)) blockers.set(l.key, blockerFor(other, today));
    }
    if (kindOf(i) === 'work-package') {
      const r = evaluateWorkPackage(i, issues, now);
      for (const item of r.items || []) {
        if (!item.done && !blockers.has(item.key)) blockers.set(item.key, blockerFor(byKey.get(item.key) || item, today));
      }
    }
    if (blockers.size) {
      blocked.push({ key: i.key, summary: i.summary, status: i.status, dueDate: i.dueDate || null, blockers: [...blockers.values()] });
    }
  }
  const blockedKeys = new Set(blocked.map((b) => b.key));

  const byDue = (a, b) => (a.dueDate || '9999') .localeCompare(b.dueDate || '9999') || String(a.key).localeCompare(String(b.key), undefined, { numeric: true });

  const active = issues
    .filter((i) => !isDone(i) && !['job', 'incident', 'permit', 'inspection'].includes(kindOf(i)))
    .filter((i) => inProgress(i) || (i.dueDate && daysBetween(today, i.dueDate) <= DUE_SOON_DAYS))
    .map((i) => {
      const note = dueNote(i.dueDate, today);
      const slipped = kindOf(i) === 'pour' && note && note.tone === 'danger';
      return {
        key: i.key,
        summary: i.summary,
        kind: kindOf(i),
        status: i.status,
        dueDate: i.dueDate || null,
        blocked: blockedKeys.has(i.key),
        note: slipped ? { text: 'Slipped · ' + note.text.toLowerCase(), tone: 'danger' } : note || { text: 'No due date', tone: 'neutral' },
      };
    })
    .sort(byDue);

  const incidents = issues
    .filter((i) => kindOf(i) === 'incident' && !isDone(i))
    .map((i) => ({
      key: i.key,
      summary: i.summary,
      status: i.status,
      checklist: { done: i.subtasks.filter((s) => s.done).length, total: i.subtasks.length },
    }));

  const openChecks = issues
    .filter((i) => ['permit', 'inspection'].includes(kindOf(i)) && !isDone(i))
    .map((i) => ({ ...blockerFor(i, today), note: dueNote(i.dueDate, today) }))
    .sort(byDue);

  const counts = {
    total: issues.length,
    completed: issues.filter(isDone).length,
    inProgress: issues.filter(inProgress).length,
    blocked: blocked.length,
    openIncidents: incidents.length,
  };
  const name = projectName || (issues.find((i) => i.projectName) || {}).projectName || projectKey;
  const job = issues.find((i) => kindOf(i) === 'job');
  return {
    projectKey,
    projectName: name,
    jobName: job ? job.summary : null,
    date: today,
    time: siteTime(now),
    title: reportTitle(today, projectKey),
    counts,
    blocked,
    active,
    incidents,
    openChecks,
  };
}

// ---------- Confluence page body (ADF) ----------

const txt = (text, marks) => (marks && marks.length ? { type: 'text', text: String(text), marks } : { type: 'text', text: String(text) });
const strong = (text) => txt(text, [{ type: 'strong' }]);
const para = (...content) => ({ type: 'paragraph', content: content.filter(Boolean) });
const heading = (level, text) => ({ type: 'heading', attrs: { level }, content: [txt(text)] });
const bullets = (items) => ({ type: 'bulletList', content: items.map((c) => ({ type: 'listItem', content: [para(...c)] })) });
const cell = (type, ...content) => ({ type, attrs: {}, content: [para(...content)] });

export function issueUrl(siteUrl, key) {
  return siteUrl ? siteUrl.replace(/\/$/, '') + '/browse/' + key : null;
}

function keyLink(siteUrl, key) {
  const href = issueUrl(siteUrl, key);
  return href ? txt(key, [{ type: 'link', attrs: { href } }]) : txt(key);
}

export function macroExtension({ environmentId, environmentType = 'DEVELOPMENT', projectKey, appUuid = APP_UUID, macroKey = MACRO_KEY }) {
  const path = appUuid + '/' + environmentId + '/static/' + macroKey;
  return {
    type: 'extension',
    attrs: {
      layout: 'default',
      extensionType: 'com.atlassian.ecosystem',
      extensionKey: path,
      text: 'Daily site report',
      parameters: {
        extensionId: 'ari:cloud:ecosystem::extension/' + path,
        extensionTitle: 'Daily site report',
        forgeEnvironment: environmentType,
        render: 'native',
        guestParams: { projectKey },
      },
    },
  };
}

// Full page: a dated snapshot (readable in any viewer, history and exports) plus the live macro at the bottom.
export function reportAdf(report, { siteUrl, macro } = {}) {
  const c = report.counts;
  const content = [
    {
      type: 'panel',
      attrs: { panelType: 'info' },
      content: [
        para(
          txt('Snapshot of Jira project ' + report.projectKey + (report.jobName ? ' (' + report.jobName + ')' : '') + ' taken ' + report.date + ' at ' + report.time + ' Mountain Time by Prairie Site. '),
          txt(macro ? 'The Live report section at the bottom refreshes on every view.' : 'Click Draft today’s report in Jira again to refresh it.'),
        ),
      ],
    },
    heading(2, 'Summary'),
    {
      type: 'table',
      attrs: { isNumberColumnEnabled: false, layout: 'default' },
      content: [
        { type: 'tableRow', content: ['Completed', 'In progress', 'Blocked', 'Open incidents'].map((h) => cell('tableHeader', strong(h))) },
        { type: 'tableRow', content: [c.completed, c.inProgress, c.blocked, c.openIncidents].map((n) => cell('tableCell', txt(n))) },
      ],
    },
    heading(2, 'Blocked'),
    report.blocked.length
      ? bullets(
          report.blocked.map((b) => [
            strong(b.summary),
            txt(' ('),
            keyLink(siteUrl, b.key),
            txt(') blocked by '),
            ...b.blockers.flatMap((x, idx) => [
              ...(idx ? [txt('; ')] : []),
              txt(x.summary + ' ('),
              keyLink(siteUrl, x.key),
              txt(') — ' + x.why),
            ]),
          ]),
        )
      : para(txt('Nothing blocked. Crew is clear to start.')),
    heading(2, 'Active and due soon'),
    report.active.length
      ? {
          type: 'table',
          attrs: { isNumberColumnEnabled: false, layout: 'default' },
          content: [
            { type: 'tableRow', content: ['Issue', 'Task', 'Status', 'Due', 'Note'].map((h) => cell('tableHeader', strong(h))) },
            ...report.active.map((a) => ({
              type: 'tableRow',
              content: [
                cell('tableCell', keyLink(siteUrl, a.key)),
                cell('tableCell', txt(a.summary)),
                cell('tableCell', txt(a.status || 'Open')),
                cell('tableCell', txt(a.dueDate || '—')),
                cell('tableCell', txt(a.note.text + (a.blocked ? ' · blocked' : ''))),
              ],
            })),
          ],
        }
      : para(txt('No work in progress or due in the next ' + DUE_SOON_DAYS + ' days.')),
    heading(2, 'Open safety incidents'),
    report.incidents.length
      ? bullets(
          report.incidents.map((i) => [
            strong(i.summary),
            txt(' ('),
            keyLink(siteUrl, i.key),
            txt(') — ' + (i.status || 'Open') + ' · safety checklist ' + (i.checklist.total ? i.checklist.done + '/' + i.checklist.total + ' done' : 'not created yet')),
          ]),
        )
      : para(txt('No open safety incidents.')),
    heading(2, 'Permits and inspections outstanding'),
    report.openChecks.length
      ? bullets(report.openChecks.map((o) => [txt(o.summary + ' ('), keyLink(siteUrl, o.key), txt(') — ' + o.why + (o.note ? ' · ' + o.note.text : ''))]))
      : para(txt('All permits approved and inspections passed.')),
  ];
  if (macro) content.push(heading(2, 'Live report'), macro);
  return { type: 'doc', version: 1, content };
}
