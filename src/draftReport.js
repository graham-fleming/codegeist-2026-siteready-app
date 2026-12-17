// Shared "Draft today's report" logic for Prairie Site (Scene 3).
// Used by the Jira panel button (resolvers/index.js) and the Rovo draft-daily-site-report action (rovo.js),
// so both create or refresh the same dated Confluence page. IO is injected, so it is unit-testable.
import { route } from '@forge/api';
import { buildReport, macroExtension, reportAdf } from './report.js';

export class FriendlyError extends Error {}

export const CONFLUENCE_UNREACHABLE =
  'Confluence isn’t reachable for Prairie Site yet. Install the app on Confluence for this site, then try again.';

export const safeSiteUrl = (u) => (typeof u === 'string' && /^https:\/\/[a-z0-9-]+\.atlassian\.net\/?$/i.test(u) ? u.replace(/\/$/, '') : null);

// issues: raw Jira issues of the project. confluenceJson(method, path, body) -> { data, as } (throws FriendlyError).
// Returns the same draftResult shape the Jira panel shows, or { error }.
export async function draftReportPage({ projectKey, issues, siteUrl, environmentId, environmentType, confluenceJson, now = new Date() }) {
  try {
    const report = buildReport(issues, { projectKey, now });
    siteUrl = safeSiteUrl(siteUrl);

    const spaces = await confluenceJson('GET', route`/wiki/api/v2/spaces?keys=${projectKey}&limit=1`);
    const space = (spaces.data.results || [])[0];
    if (!space) {
      return { error: `No Confluence space with key ${projectKey} yet. Create a ${projectKey} space in Confluence, then try again.` };
    }
    const macro = environmentId ? macroExtension({ environmentId, environmentType: environmentType || 'DEVELOPMENT', projectKey }) : null;
    if (!macro) console.warn('No environmentId in context; drafting the snapshot without the live macro');
    const body = { representation: 'atlas_doc_format', value: JSON.stringify(reportAdf(report, { siteUrl, macro })) };

    const found = await confluenceJson(
      'GET',
      route`/wiki/api/v2/pages?space-id=${space.id}&title=${report.title}&status=current&limit=1`,
    );
    const existing = (found.data.results || [])[0];
    let page;
    if (existing) {
      page = await confluenceJson('PUT', route`/wiki/api/v2/pages/${existing.id}`, {
        id: existing.id,
        status: 'current',
        title: report.title,
        spaceId: space.id,
        body,
        version: { number: (existing.version?.number || 1) + 1, message: 'Refreshed by Prairie Site' },
      });
    } else {
      page = await confluenceJson('POST', route`/wiki/api/v2/pages`, {
        spaceId: space.id,
        status: 'current',
        title: report.title,
        ...(space.homepageId ? { parentId: space.homepageId } : {}),
        body,
      });
    }
    const links = page.data._links || {};
    const wikiBase = links.base || (siteUrl ? `${siteUrl}/wiki` : '');
    return {
      created: !existing,
      title: report.title,
      url: links.webui ? `${wikiBase}${links.webui}` : null,
      version: page.data.version?.number || null,
      counts: report.counts,
      withMacro: Boolean(macro),
      wroteAs: page.as,
    };
  } catch (err) {
    console.error(err);
    return { error: err instanceof FriendlyError ? err.message : 'Prairie Site could not draft today’s report. Try again.' };
  }
}
