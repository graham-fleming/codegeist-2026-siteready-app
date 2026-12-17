import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { evaluateReadiness } from '../readiness';
import { DEFAULT_SLIP_DAYS, normalizeDays, planShift, shiftCommentText, textToAdf } from '../schedule';
import { checklistState, isIncident } from '../safety';
import { buildReport, normalizeProjectKey } from '../report';
import { CONFLUENCE_UNREACHABLE, FriendlyError, draftReportPage, safeSiteUrl } from '../draftReport';

const resolver = new Resolver();

const FIELDS = 'summary,status,labels,duedate,issuelinks,project,subtasks,issuetype';

async function getJson(path) {
  const res = await api.asApp().requestJira(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira request failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function searchProject(projectKey) {
  const issues = [];
  let nextPageToken;
  do {
    const body = {
      jql: `project = "${projectKey}" ORDER BY key ASC`,
      fields: FIELDS.split(','),
      maxResults: 100,
    };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Jira search failed (${res.status})`);
    const data = await res.json();
    issues.push(...(data.issues || []));
    nextPageToken = data.isLast === false ? data.nextPageToken : undefined;
  } while (nextPageToken);
  return issues;
}

const isSubtask = (i) => Boolean(i.fields?.issuetype?.subtask);

async function loadContext(req) {
  const issueKey = req.context?.extension?.issue?.key;
  if (!issueKey) throw new Error('No issue in context.');
  const current = await getJson(route`/rest/api/3/issue/${issueKey}?fields=${FIELDS}`);
  const projectKey = current.fields?.project?.key;
  const all = await searchProject(projectKey);
  return { current, projectKey, all };
}

// Everything the panel shows: readiness (Scene 1), downstream shift preview (Scene 2), safety checklist (Scene 4).
function buildPanel({ current, projectKey, all }, days = DEFAULT_SLIP_DAYS) {
  const topLevel = all.filter((i) => !isSubtask(i));
  const result = evaluateReadiness(current, topLevel, new Date());
  const shift = planShift(current, topLevel, days);
  const safety = isIncident(current) && !isSubtask(current) ? checklistState(current.fields?.subtasks || []) : null;
  return {
    projectKey,
    result,
    shift: { ...shift, available: shift.items.length > 0 },
    safety,
  };
}

resolver.define('getReadiness', async (req) => {
  try {
    return buildPanel(await loadContext(req), req.payload?.days);
  } catch (err) {
    console.error(err);
    return { error: 'Prairie Site could not read this project. Try refreshing.' };
  }
});

// Writes run as the signed-in user when possible (their permissions, their name on the change),
// falling back to the app if the user call is rejected for auth reasons. Same rule for Jira and Confluence.
async function requestAs(product, method, path, body) {
  const call = (actor) =>
    (product === 'confluence' ? actor.requestConfluence : actor.requestJira).call(actor, path, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  let res;
  try {
    res = await call(api.asUser());
    if (res.ok) return { res, as: 'user' };
    if (![401, 403].includes(res.status)) return { res, as: 'user' };
    console.warn(`asUser ${product} ${method} failed (${res.status}); retrying as app`);
  } catch (err) {
    console.warn(`asUser ${product} ${method} threw; retrying as app: ${err.message}`);
  }
  res = await call(api.asApp());
  return { res, as: 'app' };
}

const writeJira = (method, path, body) => requestAs('jira', method, path, body);

async function errorText(res) {
  try {
    const t = await res.text();
    return `${res.status} ${t.slice(0, 200)}`;
  } catch {
    return String(res.status);
  }
}

resolver.define('confirmShift', async (req) => {
  try {
    const ctx = await loadContext(req);
    const days = normalizeDays(req.payload?.days);
    const panel = buildPanel(ctx, days);
    const plan = panel.shift;
    const changes = [];
    const failures = [];
    const writers = new Set();
    for (const item of plan.items) {
      if (!item.proposedDueDate || item.missing) {
        changes.push(item);
        continue;
      }
      const { res, as } = await writeJira('PUT', route`/rest/api/3/issue/${item.key}`, {
        fields: { duedate: item.proposedDueDate },
      });
      writers.add(as);
      if (res.ok) changes.push(item);
      else failures.push(`${item.key}: ${await errorText(res)}`);
    }
    const updated = changes.filter((c) => c.proposedDueDate);
    let commentPosted = false;
    if (updated.length) {
      const { res } = await writeJira('POST', route`/rest/api/3/issue/${ctx.current.key}/comment`, {
        body: textToAdf(shiftCommentText(plan.sourceSummary, days, changes)),
      });
      commentPosted = res.ok;
      if (!res.ok) console.warn(`Comment failed: ${await errorText(res)}`);
    }
    const fresh = buildPanel(await loadContext(req), days);
    return {
      ...fresh,
      shiftResult: {
        days,
        updated: updated.map((c) => ({ key: c.key, summary: c.summary, from: c.currentDueDate, to: c.proposedDueDate })),
        failures,
        commentPosted,
        wroteAs: [...writers].join(','),
      },
    };
  } catch (err) {
    console.error(err);
    return { error: 'Prairie Site could not shift the downstream dates. Nothing else was changed; try again.' };
  }
});

async function subtaskTypeId(projectKey) {
  const data = await getJson(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const types = data.issueTypes || data.values || [];
  const t = types.find((x) => x.subtask) || types.find((x) => x.name === 'Subtask');
  if (!t) throw new Error('No subtask issue type in project');
  return t.id;
}

resolver.define('createSafetyChecklist', async (req) => {
  try {
    const ctx = await loadContext(req);
    if (!isIncident(ctx.current)) return { ...(buildPanel(ctx)), checklistResult: { error: 'This issue is not labeled incident.' } };
    const state = checklistState(ctx.current.fields?.subtasks || []);
    const created = [];
    const failures = [];
    if (state.missing.length) {
      const typeId = await subtaskTypeId(ctx.projectKey);
      for (const summary of state.missing) {
        const { res } = await writeJira('POST', route`/rest/api/3/issue`, {
          fields: {
            project: { key: ctx.projectKey },
            parent: { key: ctx.current.key },
            issuetype: { id: typeId },
            summary,
            labels: ['safety-checklist'],
          },
        });
        if (res.ok) created.push(summary);
        else failures.push(`${summary}: ${await errorText(res)}`);
      }
    }
    const fresh = buildPanel(await loadContext(req));
    return { ...fresh, checklistResult: { created, failures, alreadyReady: state.missing.length === 0 } };
  } catch (err) {
    console.error(err);
    return { error: 'Prairie Site could not create the safety checklist. Try again.' };
  }
});

// ---------- Scene 3: daily site report ----------

// Confluence macro: live report for a Jira project (config projectKey, default PBC). Reads Jira as the app,
// which works from Confluence because the app is installed on both products of the same site.
resolver.define('getSiteReport', async (req) => {
  const projectKey = normalizeProjectKey(req.payload?.projectKey || req.context?.extension?.config?.projectKey);
  try {
    const issues = await searchProject(projectKey);
    if (!issues.length) return { projectKey, error: `No issues found in Jira project ${projectKey}. Check the project key in the macro settings.` };
    return { report: buildReport(issues, { projectKey, now: new Date() }) };
  } catch (err) {
    console.error(err);
    return { projectKey, error: `Prairie Site could not read Jira project ${projectKey}. Make sure the app is installed on Jira for this site.` };
  }
});


async function confluenceJson(method, path, body) {
  let out;
  try {
    out = await requestAs('confluence', method, path, body);
  } catch (err) {
    console.error(err);
    throw new FriendlyError(CONFLUENCE_UNREACHABLE);
  }
  if (!out.res.ok) {
    const detail = await errorText(out.res);
    console.error(`Confluence ${method} failed: ${detail}`);
    if ([401, 403].includes(out.res.status)) throw new FriendlyError(CONFLUENCE_UNREACHABLE);
    throw new FriendlyError(`Confluence rejected the request (${out.res.status}). Try again in a moment.`);
  }
  return { data: await out.res.json(), as: out.as };
}

// Jira panel button: create or refresh today's dated report page in the Confluence space whose key matches the project.
resolver.define('draftDailyReport', async (req) => {
  try {
    const ctx = await loadContext(req);
    const draftResult = await draftReportPage({
      projectKey: ctx.projectKey,
      issues: ctx.all,
      siteUrl: safeSiteUrl(req.payload?.siteUrl) || safeSiteUrl(req.context?.siteUrl),
      environmentId: req.context?.environmentId,
      environmentType: req.context?.environmentType,
      confluenceJson,
    });
    return { draftResult };
  } catch (err) {
    console.error(err);
    return { draftResult: { error: 'Prairie Site could not draft today’s report. Try again.' } };
  }
});

export const handler = resolver.getDefinitions();
