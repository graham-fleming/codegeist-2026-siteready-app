# Prairie Site

**A field-ops assistant for commercial construction, built on Atlassian Forge and Rovo.**
It keeps a crew from starting work that isn't ready, shows what a slip does to everything downstream, turns safety incidents into a standard checklist, and drafts the daily site report in Confluence.

Built for [Codegeist 2026](https://codegeist2026.devpost.com/) by Graham Fleming. MIT licensed.

---

## The problem

On a commercial job site, a superintendent has to answer the same questions every morning:

- **Is this stage actually ready to start?** Permits, inspections, and earlier stages are tracked in different places, and crews sometimes start before a permit lands.
- **If something slips, what else moves?** A late concrete pour pushes framing, which pushes roofing.
- **Are safety incidents being handled the same way every time?**
- **What goes in today's site report?** Someone rebuilds it by hand from the board.

Many construction teams already run their jobs in Jira and write reports in Confluence. Prairie Site adds these checks inside those tools, using the issues and links the team already keeps.

## What it does

Prairie Site is one Forge app installed on **Jira and Confluence**, plus a **Rovo agent**. The demo job is the fictional *Riverbend Clinic Addition* for *Prairie Build Co.* (Jira project `PBC`, Confluence space `PBC`).

### 1. Readiness Check (Jira issue panel)

Open any work package, for example **Framing (PBC-3)**, and the **Prairie Site** panel shows whether it is **Ready**, **Blocked**, or **Completed**, with each prerequisite listed:

- Site-wide permits and inspections (for example *Building permit*) apply to every work package.
- Permits and inspections named after a stage belong to that stage. A stage's own inspection comes *after* the work, so it doesn't block the start.
- Any issue linked with **is blocked by** is a prerequisite.

Permit, inspection, and pour issues show which work packages they are holding up. The job issue (**PBC-1**) lists every work package with its status.

Labels used: `job`, `work-package`, `permit`, `inspection`, `pour`, `incident`. No custom fields are needed.

### 2. Cascade Schedule Shift with preview, confirm, and audit comment

On an issue that blocks other work, for example **Concrete pour (PBC-10)**, the **Shift downstream** section:

1. Lets you pick a slip of **+1, +2, +3 or +5 days**.
2. **Preview shift** lists every downstream issue, following `Blocks` links through the whole chain (transitively and safely around cycles), with current and proposed due dates. Issues reached through the chain are marked *via chain*. Nothing changes yet.
3. **Confirm shift** moves the due dates and posts a comment on the source issue recording what moved, from which date to which date.

### 3. One-click, idempotent Safety Checklist

On any issue labeled `incident`, for example **Loose guardrail on west stairwell (PBC-11)**, the **Safety checklist** section creates four standard subtasks:

1. Make the area safe
2. Notify site lead
3. File the safety report
4. Hold affected work

The panel shows progress (for example *0/4 created* or *Checklist ready*). Clicking again creates only missing items, so there are never duplicates.

### 4. Daily Site Report (Confluence macro + Jira button)

- **Draft today's report** in the Jira panel creates or updates `Daily Site Report — YYYY-MM-DD (<PROJECT>)` in the Confluence space with the same key as the Jira project. Clicking again refreshes the same page instead of making a new one.
- The page has a dated snapshot: summary counts, **Blocked** (with why: permit missing or overdue, inspection not passed, pour slipped), **Active and due soon**, **Open safety incidents** with checklist progress, and **Permits and inspections outstanding**.
- A **Live report** section at the bottom is the Confluence **Daily site report** macro, which reads Jira live on every view. The macro can also be inserted on any page; its optional *Project key* setting defaults to `PBC`.

Report dates use the site's Mountain Time calendar day (America/Edmonton).

### 5. Prairie Site Rovo Agent

In Rovo chat, choose the **Prairie Site** agent. It answers from live Jira data through four actions and never changes issues itself:

| Conversation starter | Action | What it returns |
| --- | --- | --- |
| *What's blocking Framing in PBC?* | `get-site-readiness` | Blockers for one issue (by key or task name), or every blocked task and open permit/inspection in the project |
| *What safety incidents are open in PBC?* | `list-safety-incidents` | Open `incident` issues with status and checklist progress |
| *Preview a +2 day slip on PBC-10* | `preview-schedule-shift` | New downstream due dates, **preview only**; it points you to **Confirm shift** in the panel to apply it |
| *Draft today's daily site report for PBC* | `draft-daily-site-report` | Creates or updates today's Confluence report and returns the link and summary counts |

## Architecture

```
Jira issue view ──► jira:issuePanel "Prairie Site"  ─┐
                                                     ├─► resolver (src/resolvers) ──► Jira REST / Confluence REST
Confluence page ──► macro "Daily site report"      ─┘        │
                                                             │  pure logic: readiness.js, schedule.js,
Rovo chat ──► rovo:agent "Prairie Site" ──► 4 actions ────────┘             safety.js, report.js, rovoCore.js
```

| Path | Purpose |
| --- | --- |
| `manifest.yml` | Modules: `jira:issuePanel`, Confluence `macro`, `rovo:agent`, four `action`s; scopes; multi-app compatibility (Jira required, Confluence optional) |
| `src/frontend/index.jsx` | UI Kit 2 issue panel: readiness, shift preview/confirm, safety checklist, draft report |
| `src/frontend/macro.jsx` | UI Kit 2 Confluence macro |
| `src/resolvers/index.js` | Panel and macro resolvers |
| `src/rovo.js`, `src/rovoCore.js` | Rovo action handlers and shared helpers |
| `src/readiness.js`, `src/schedule.js`, `src/safety.js`, `src/report.js`, `src/draftReport.js` | Pure, unit-tested business logic |
| `src/*.test.js` | 44 unit tests (`node --test`) |

**Scopes:** `read:jira-work`, `write:jira-work`, `read:space:confluence`, `read:page:confluence`, `write:page:confluence`.

Writes try `asUser()` first and fall back to `asApp()` only on 401/403, so changes are normally attributed to the person who clicked.

### Runs on Atlassian

- All code runs on **Forge** (Node.js 24 runtime, UI Kit 2). No external hosting, no remotes, no egress.
- Data stays in Jira and Confluence. The app declares no external permissions.
- `forge eligibility` reports the deployed version as **eligible for the Runs on Atlassian program**.

## Install for judges

Use the **installation link** from the Devpost submission. You must be a site admin.

1. Open the installation link, pick your site, and install Prairie Site on **Jira**.
2. Install it again on **Confluence** on the same site (the daily report writes Confluence pages).
3. For the Rovo agent, the site needs Rovo (for example a Forge demo site with Rovo). Open Rovo chat and pick **Prairie Site** under agents.

### Set up the demo data

Prairie Site works on any team-managed Jira project. To reproduce the demo, create a project with key **PBC** and these Tasks:

| Key (demo) | Summary | Labels | Status | Due | Links |
| --- | --- | --- | --- | --- | --- |
| PBC-1 | Riverbend Clinic Addition | `job` | In Progress | — | relates to PBC-2..PBC-5 |
| PBC-2 | Foundation | `work-package` | Done | a few days ago | — |
| PBC-3 | Framing | `work-package` | To Do | in 1–2 days | is blocked by PBC-7, PBC-10; blocks PBC-5 |
| PBC-4 | Electrical rough-in | `work-package` | To Do | in about 4 days | — |
| PBC-5 | Roofing | `work-package` | To Do | in about 10 days | is blocked by PBC-3 |
| PBC-6 | Building permit | `permit` | Done | — | — |
| PBC-7 | Electrical permit | `permit` | To Do | overdue | blocks PBC-3 |
| PBC-8 | Foundation inspection | `inspection` | Done | — | — |
| PBC-9 | Framing inspection | `inspection` | To Do | — | — |
| PBC-10 | Concrete pour | `pour` | In Progress | yesterday | blocks PBC-3 |
| PBC-11 | Loose guardrail on west stairwell | `incident` | To Do | — | — |

Then create a Confluence space with key **PBC**.

### Try it

1. Open **PBC-3 Framing**: the panel shows **Blocked**, with Electrical permit and Concrete pour still open.
2. Open **PBC-2 Foundation**: **Completed**, prerequisites were met.
3. Open **PBC-10 Concrete pour**: choose **+2 days**, **Preview shift** (Framing and Roofing each move 2 days), then **Confirm shift**. Check the comment on PBC-10.
4. Open **PBC-11**: **Create safety checklist**. Click again: no duplicates.
5. On any PBC issue, click **Draft today's report** and open the linked Confluence page. The live macro is at the bottom.
6. In Rovo chat with the **Prairie Site** agent, try the four conversation starters above.

## Local development

Requirements: Node.js 20+, the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/), and an Atlassian site with Jira and Confluence.

```bash
git clone https://github.com/graham-fleming/prairie-site.git
cd prairie-site
npm install
npm test            # 44 unit tests
npm run lint        # ESLint
forge lint

# Register your own copy of the app (creates a new app id), then put that id in manifest.yml
forge register

forge deploy -e development --non-interactive
forge install --site <your-site>.atlassian.net --product jira -e development --non-interactive --confirm-scopes
forge install --site <your-site>.atlassian.net --product confluence -e development --non-interactive --confirm-scopes
```

The `app.id` in `manifest.yml` belongs to the original app; a fork must register its own. Adding scopes later is a major version change: deploy with `--approve MAJOR_VERSION_RULE`, then `forge install --upgrade`.

## Limitations

Prairie Site is a hackathon demo for one job. It is not a safety, permit, or compliance system of record. Readiness rules rely on labels, summaries, and `Blocks` links.

## License

[MIT](LICENSE) © 2026 Graham Fleming
