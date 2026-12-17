// Rovo action handlers for the Prairie Site agent (Stage 4).
// Reads run as the app (installed on Jira and Confluence of the same site). The report draft writes to Confluence
// as the signed-in user when possible, falling back to the app, same as the Jira "Draft today's report" button.
import api, { getAppContext, route } from '@forge/api';
import { CONFLUENCE_UNREACHABLE, FriendlyError, draftReportPage } from './draftReport.js';
import { draftAnswer, normalizeInputs, normalizeShiftDays, readinessAnswer, safetyAnswer, shiftPreviewAnswer } from './rovoCore.js';

const FIELDS = 'summary,status,labels,duedate,issuelinks,project,subtasks,issuetype';

// Same paged project search as the Jira panel and Confluence macro resolvers.
async function searchProject(projectKey) {
  const issues = [];
  let nextPageToken;
  do {
    const body = { jql: `project = "${projectKey}" ORDER BY key ASC`, fields: FIELDS.split(','), maxResults: 100 };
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

async function loadProject(projectKey) {
  const issues = await searchProject(projectKey);
  if (!issues.length) throw new FriendlyError(`No issues found in Jira project ${projectKey}. Check the project key.`);
  return issues;
}

const fail = (name, err, projectKey) => {
  console.error(`Rovo ${name} failed:`, err);
  if (err instanceof FriendlyError) return { error: err.message, projectKey };
  return { error: `Prairie Site could not read Jira project ${projectKey}. Make sure the app is installed on Jira for this site.`, projectKey };
};

function inputDays(payload) {
  const v = payload?.days ?? payload?.inputs?.days;
  return normalizeShiftDays(v);
}

export async function getSiteReadiness(payload) {
  const inputs = normalizeInputs(payload);
  try {
    return readinessAnswer(await loadProject(inputs.projectKey), inputs);
  } catch (err) {
    return fail('get-site-readiness', err, inputs.projectKey);
  }
}

export async function listSafetyIncidents(payload) {
  const inputs = normalizeInputs(payload);
  try {
    return safetyAnswer(await loadProject(inputs.projectKey), inputs.projectKey);
  } catch (err) {
    return fail('list-safety-incidents', err, inputs.projectKey);
  }
}

export async function previewScheduleShift(payload) {
  const inputs = normalizeInputs(payload);
  const shift = inputDays(payload);
  try {
    return shiftPreviewAnswer(await loadProject(inputs.projectKey), inputs, shift);
  } catch (err) {
    return fail('preview-schedule-shift', err, inputs.projectKey);
  }
}

async function requestAs(method, path, body) {
  const call = (actor) =>
    actor.requestConfluence(path, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  let res;
  try {
    res = await call(api.asUser());
    if (res.ok || ![401, 403].includes(res.status)) return { res, as: 'user' };
    console.warn(`asUser confluence ${method} failed (${res.status}); retrying as app`);
  } catch (err) {
    console.warn(`asUser confluence ${method} threw; retrying as app: ${err.message}`);
  }
  res = await call(api.asApp());
  return { res, as: 'app' };
}

async function confluenceJson(method, path, body) {
  let out;
  try {
    out = await requestAs(method, path, body);
  } catch (err) {
    console.error(err);
    throw new FriendlyError(CONFLUENCE_UNREACHABLE);
  }
  if (!out.res.ok) {
    const detail = (await out.res.text().catch(() => '')).slice(0, 200);
    console.error(`Confluence ${method} failed: ${out.res.status} ${detail}`);
    if ([401, 403].includes(out.res.status)) throw new FriendlyError(CONFLUENCE_UNREACHABLE);
    throw new FriendlyError(`Confluence rejected the request (${out.res.status}). Try again in a moment.`);
  }
  return { data: await out.res.json(), as: out.as };
}

// Environment of this deployment, so the drafted page keeps the live Daily site report macro.
function appEnvironment() {
  try {
    const c = getAppContext();
    return { environmentId: c?.environmentId, environmentType: c?.environmentType };
  } catch {
    return {};
  }
}

export async function draftDailySiteReport(payload) {
  const { projectKey } = normalizeInputs(payload);
  try {
    const issues = await loadProject(projectKey);
    const env = appEnvironment();
    const result = await draftReportPage({ projectKey, issues, environmentId: env.environmentId, environmentType: env.environmentType, confluenceJson });
    return draftAnswer(result, projectKey);
  } catch (err) {
    return fail('draft-daily-site-report', err, projectKey);
  }
}
